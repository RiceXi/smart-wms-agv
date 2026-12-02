import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { DomainError } from './common.js';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

export function sendJson(response, status, body, requestId) {
  const encoded = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': requestId
  });
  response.end(encoded);
}

export function sendText(response, status, body, contentType, requestId) {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': requestId
  });
  response.end(body);
}

export async function readJsonBody(request, maxBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new DomainError('body_too_large', '请求不能超过 1 MB', 413);
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    return input;
  } catch {
    throw new DomainError('invalid_json', '请求必须为 JSON 对象');
  }
}

export async function serveStatic(response, pathname, publicRoot, requestId) {
  const decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  const filename = resolve(publicRoot, `.${decoded}`);
  if (!filename.startsWith(publicRoot + sep)) throw new DomainError('forbidden', '路径不可访问', 403);
  const content = await readFile(filename).catch(() => { throw new DomainError('not_found', '文件或接口不存在', 404); });
  response.writeHead(200, {
    'Content-Type': MIME[extname(filename)] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': requestId
  });
  response.end(content);
}
