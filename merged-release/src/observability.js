const routes = [
  [/^\/api\/skus\/[^/]+$/, '/api/skus/{id}'],
  [/^\/api\/locations\/[^/]+$/, '/api/locations/{id}'],
  [/^\/api\/orders\/[^/]+(?:\/(?:allocate|release|cancel))?$/, '/api/orders/{id}'],
  [/^\/api\/tasks\/[^/]+(?:\/(?:priority|cancel))?$/, '/api/tasks/{id}'],
  [/^\/api\/[^/]+\/[^/]+$/, '/api/{collection}/{id}']
];

export function normalizeRoute(pathname) {
  if (pathname === '/api/events/page') return '/api/events/page';
  for (const [pattern, route] of routes) if (pattern.test(pathname)) return route;
  if (pathname.startsWith('/api/')) return pathname;
  if (pathname === '/' || pathname === '/index.html' || pathname.startsWith('/app.') || pathname.startsWith('/styles.')) return '/static';
  return pathname;
}

export class HttpMetrics {
  constructor() {
    this.startedAt = Date.now();
    this.requests = new Map();
    this.errors = new Map();
    this.durations = new Map();
  }
  #key(method, route, status) {
    return `${method}\u0000${route}\u0000${status}`;
  }
  record(method, route, status, durationMs) {
    const key = this.#key(method, route, status);
    this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
    if (status >= 500) {
      const errorKey = `${method}\u0000${route}`;
      this.errors.set(errorKey, (this.errors.get(errorKey) ?? 0) + 1);
    }
    const durationKey = `${method}\u0000${route}`;
    const current = this.durations.get(durationKey) ?? { count: 0, sum: 0 };
    current.count += 1;
    current.sum += durationMs;
    this.durations.set(durationKey, current);
  }
  prometheus(engine) {
    const stats = engine.stats();
    const snapshot = engine.snapshot();
    const observability = engine.observability();
    const tasks = snapshot.tasks ?? [];
    const agvs = snapshot.agvs ?? [];
    const gauges = {
      up: 1,
      process_uptime_seconds: (Date.now() - this.startedAt) / 1000,
      tick: snapshot.tick,
      agvs: stats.agvs,
      tasks_active: tasks.filter(task => ['pending', 'assigned', 'running'].includes(task.status)).length,
      tasks_completed: stats.completed,
      agvs_idle: agvs.filter(agv => agv.status === 'idle').length,
      agvs_charging: agvs.filter(agv => agv.status === 'charging').length,
      agvs_fault: agvs.filter(agv => ['fault', 'offline'].includes(agv.status)).length,
      conflicts: stats.conflicts,
      deadlocks: stats.deadlocks,
      recoveries: stats.recoveries,
      events_stored: observability.storage.events,
      replay_frames_stored: observability.storage.replayFrames,
      database_size_bytes: observability.storage.fileBytes,
      persistence_duration_ms: observability.lastPersistMs,
      event_retention_ticks: observability.eventRetentionTicks,
      replay_retention_frames: observability.replayRetentionFrames
    };
    const lines = [];
    for (const [name, value] of Object.entries(gauges)) lines.push(`wms_${name} ${Number(value)}`);
    lines.push('# TYPE wms_http_requests_total counter');
    for (const [key, value] of this.requests) {
      const [method, route, status] = key.split('\u0000');
      lines.push(`wms_http_requests_total{method="${method}",route="${escapeLabel(route)}",status="${status}"} ${value}`);
    }
    lines.push('# TYPE wms_http_request_duration_ms_count counter');
    lines.push('# TYPE wms_http_request_duration_ms_sum counter');
    for (const [key, value] of this.durations) {
      const [method, route] = key.split('\u0000');
      lines.push(`wms_http_request_duration_ms_count{method="${method}",route="${escapeLabel(route)}"} ${value.count}`);
      lines.push(`wms_http_request_duration_ms_sum{method="${method}",route="${escapeLabel(route)}"} ${value.sum}`);
    }
    lines.push('# TYPE wms_http_errors_total counter');
    for (const [key, value] of this.errors) {
      const [method, route] = key.split('\u0000');
      lines.push(`wms_http_errors_total{method="${method}",route="${escapeLabel(route)}"} ${value}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

function escapeLabel(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
}
