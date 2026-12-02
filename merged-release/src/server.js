import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Engine } from './engine.js';
import { DomainError } from './common.js';
import { MIME, readJsonBody, sendJson, sendText, serveStatic } from './http-utils.js';
import { HttpMetrics, normalizeRoute } from './observability.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = resolve(root, 'public');
const serviceName = 'smartwms-integrated';
const serviceVersion = '1.0.1';
const resourceActions = {
  'POST skus': 'sku.create',
  'PUT skus/id': 'sku.update',
  'PATCH skus/id': 'sku.update',
  'DELETE skus/id': 'sku.delete',
  'POST locations': 'location.create',
  'PUT locations/id': 'location.update',
  'PATCH locations/id': 'location.update',
  'POST inventory': 'inventory.add',
  'POST orders': 'order.create',
  'POST orders/id/allocate': 'order.allocate',
  'POST orders/id/release': 'order.release',
  'POST orders/id/cancel': 'order.cancel',
  'POST tasks/id/cancel': 'task.cancel',
  'POST tasks/id/priority': 'task.priority'
};
const requestIdPattern = /^[A-Za-z0-9._-]{8,64}$/;

export function createApplication(options = {}) {
  const engine = options.engine ?? new Engine({ filename: options.filename ?? resolve(root, 'runtime/wms-member3.db') });
  const metrics = options.metrics ?? new HttpMetrics();
  const subscribers = new Set();
  let closed = false;

  const broadcast = () => {
    const message = `event: snapshot\ndata: ${JSON.stringify(engine.snapshot())}\n\n`;
    for (const response of subscribers) {
      if (response.writableLength > 1024 * 1024) {
        response.destroy();
        subscribers.delete(response);
      } else response.write(message);
    }
  };

  const server = createServer(async (request, response) => {
    const startedAt = performance.now();
    const incomingId = request.headers['x-request-id'];
    const requestId = typeof incomingId === 'string' && requestIdPattern.test(incomingId) ? incomingId : randomUUID();
    let route = normalizeRoute(new URL(request.url, 'http://localhost').pathname);
    let status = 500;
    const reply = (code, body) => {
      status = code;
      return sendJson(response, code, body, requestId);
    };

    try {
      const url = new URL(request.url, 'http://localhost');
      route = normalizeRoute(url.pathname);
      if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) {
        throw new DomainError('foreign_origin', '只允许本地同源请求', 403);
      }
      if (request.method === 'GET' && url.pathname === '/openapi.json') {
        const content = await readFile(resolve(root, 'openapi.json'));
        status = 200;
        response.writeHead(200, {
          'Content-Type': MIME['.json'],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Request-ID': requestId
        });
        return response.end(content);
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        return reply(200, { status: 'ok', service: serviceName, pid: process.pid, version: serviceVersion, tick: engine.state.tick });
      }
      if (request.method === 'GET' && url.pathname === '/ready') {
        const snapshot = engine.snapshot();
        return reply(200, { status: 'ready', service: serviceName, version: serviceVersion, pid: process.pid, tick: snapshot.tick, checks: { database: 'ok' } });
      }
      if (request.method === 'GET' && url.pathname === '/metrics') {
        status = 200;
        return sendText(response, 200, metrics.prometheus(engine), 'text/plain; version=0.0.4; charset=utf-8', requestId);
      }
      if (request.method === 'GET' && url.pathname === '/api/snapshot') return reply(200, engine.snapshot());
      if (request.method === 'GET' && url.pathname === '/api/replay') return reply(200, engine.replay());
      if (request.method === 'GET' && url.pathname === '/api/stats') return reply(200, engine.stats());
      if (request.method === 'GET' && url.pathname === '/api/maps') return reply(200, engine.state.maps);
      if (request.method === 'GET' && url.pathname === '/api/events/page') {
        return reply(200, engine.eventPage(Object.fromEntries(url.searchParams)));
      }
      if (request.method === 'GET' && url.pathname === '/api/stream') {
        status = 200;
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'X-Request-ID': requestId
        });
        response.write(`retry: 1000\nevent: snapshot\ndata: ${JSON.stringify(engine.snapshot())}\n\n`);
        subscribers.add(response);
        request.on('close', () => subscribers.delete(response));
        return;
      }
      if (request.method === 'GET' && url.pathname.startsWith('/api/')) {
        const collection = url.pathname.split('/')[2];
        if (url.pathname.split('/').length <= 4 && ['skus', 'locations', 'inventory', 'ledger', 'orders', 'tasks', 'agvs', 'events'].includes(collection)) {
          const id = url.pathname.split('/')[3];
          const rows = engine.query(collection, Object.fromEntries(url.searchParams));
          if (!id) return reply(200, rows);
          const entity = rows.find(item => item.id === id);
          if (!entity) throw new DomainError('not_found', '记录不存在', 404);
          return reply(200, entity);
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/command') {
        const input = await readJsonBody(request);
        const result = engine.command(input);
        broadcast();
        return reply(200, { result, snapshot: engine.snapshot() });
      }
      const resource = url.pathname.match(/^\/api\/(skus|locations|inventory|orders|tasks)(?:\/([^/]+))?(?:\/(allocate|release|cancel|priority))?$/);
      if (resource && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
        const [, collection, id, operation] = resource;
        const resourcePath = [collection, id && 'id', operation].filter(Boolean).join('/');
        const action = resourceActions[`${request.method} ${resourcePath}`];
        if (!action) throw new DomainError('method_not_allowed', '该资源不支持此操作', 405);
        const body = request.method === 'DELETE' ? {} : await readJsonBody(request);
        const result = engine.command({ ...body, ...(id ? { id } : {}), action });
        broadcast();
        return reply(request.method === 'POST' && !id ? 201 : 200, result);
      }
      if (request.method === 'POST' && url.pathname === '/rpc') {
        const body = await readJsonBody(request);
        if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
          return reply(200, { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32600, message: '无效 JSON-RPC 请求' } });
        }
        try {
          const result = body.method === 'snapshot' ? engine.snapshot() : engine.command({ ...body.params, action: body.method });
          broadcast();
          if (body.id === undefined) {
            status = 204;
            response.writeHead(204, { 'X-Request-ID': requestId });
            response.end();
            return;
          }
          return reply(200, { jsonrpc: '2.0', id: body.id, result });
        } catch (error) {
          if (body.id === undefined) {
            status = 204;
            response.writeHead(204, { 'X-Request-ID': requestId });
            response.end();
            return;
          }
          return reply(200, { jsonrpc: '2.0', id: body.id, error: { code: error.code === 'unknown_action' ? -32601 : -32602, message: error.message } });
        }
      }
      if (request.method !== 'GET') throw new DomainError('method_not_allowed', '不支持此请求方法', 405);
      status = 200;
      return await serveStatic(response, url.pathname, publicRoot, requestId);
    } catch (error) {
      status = error.status ?? 500;
      reply(status, { error: { code: error.code ?? 'internal_error', message: error.status ? error.message : '服务内部错误', details: error.details } });
    } finally {
      metrics.record(request.method ?? 'UNKNOWN', route, status, performance.now() - startedAt);
    }
  });

  const timer = setInterval(() => {
    if (!engine.state.running) return;
    try {
      for (let index = 0; index < engine.state.speed; index++) engine.step();
      broadcast();
    } catch (error) {
      engine.state.running = false;
      engine.event('simulation.error', engine.state.map.id, { message: error.message });
      engine.persist();
      broadcast();
    }
  }, 1000);
  timer.unref();
  const heartbeat = setInterval(() => {
    for (const response of subscribers) response.write(': heartbeat\n\n');
  }, 15000);
  heartbeat.unref();

  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const response of subscribers) response.end();
    engine.close();
    if (server.listening) await new Promise(resolveClose => server.close(resolveClose));
  }
  return { server, engine, metrics, broadcast, close };
}

async function ownerIsServing(port, ownerPid) {
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const response = await fetch(`${url}/health`, { redirect: 'error', signal: AbortSignal.timeout(700) });
      if (!response.ok) return false;
      const health = await response.json();
      if (health.status !== 'ok') return false;
      if (health.pid !== undefined) return health.service === serviceName && health.pid === ownerPid;
      if (process.platform !== 'win32' || health.version !== serviceVersion) return false;
      const { stdout } = await promisify(execFile)('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 3000 });
      return stdout.split(/\r?\n/).some(line => {
        const [protocol, local, peer, , pid] = line.trim().split(/\s+/);
        return protocol === 'TCP' && local === `127.0.0.1:${port}` && peer === '0.0.0.0:0' && Number(pid) === ownerPid;
      });
    } catch {
      await new Promise(resolveDelay => setTimeout(resolveDelay, 150));
    }
  }
  return false;
}

async function startLocalServer() {
  const port = Number(process.env.PORT ?? 3033);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1～65535 的整数');
  const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
  const filename = resolve(process.env.WMS_DB || resolve(root, 'runtime/wms-member3.db'));
  const showDashboard = () => {
    if (process.platform === 'win32' && process.argv.includes('--open')) {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, error => {
        if (error) console.log(`请在浏览器打开 ${url}`);
      }).unref();
    }
  };
  let app;
  try {
    app = createApplication({ filename });
  } catch (error) {
    if (error.code !== 'WMS_DB_BUSY' || !(await ownerIsServing(port, error.ownerPid))) throw error;
    console.log(`序仓已在运行，继续使用 ${url}`);
    showDashboard();
    return;
  }
  app.server.on('error', async error => {
    console.error(`启动失败：${error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用` : error.message}`);
    await app.close();
    process.exitCode = 1;
  });
  app.server.listen(port, host, () => {
    console.log(`序仓已启动：${url}\n数据文件：${filename}\n请保留此窗口，按 Ctrl+C 可停止服务。`);
    showDashboard();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close().then(() => process.exit(0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startLocalServer().catch(error => {
    console.error(`启动失败：${error.message}`);
    process.exitCode = 1;
  });
}
