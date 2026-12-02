import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

function eventIndexFields(event) {
  const payload = event.payload ?? {};
  const agvId = payload.agv_id ?? payload.agvId ?? (event.type.startsWith('agv.') ? event.aggregateId : null);
  const taskId = payload.task_id ?? payload.taskId ?? (event.type.startsWith('task.') ? event.aggregateId : null);
  return {
    aggregateId: event.aggregateId ?? null,
    occurredAt: event.occurredAt ?? null,
    agvId,
    taskId
  };
}

export class Store {
  constructor(filename = ':memory:') {
    this.filename = filename;
    this.isMemory = filename === ':memory:';
    if (filename !== ':memory:') {
      mkdirSync(dirname(filename), { recursive: true });
      this.lockPath = `${filename}.lock`;
      try { this.lockHandle = openSync(this.lockPath, 'wx'); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(readFileSync(this.lockPath, 'utf8'));
        let active = true;
        try { process.kill(pid, 0); } catch (failure) { active = failure.code !== 'ESRCH'; }
        if (active) throw Object.assign(new Error(`数据库已被进程 ${pid} 使用，请关闭原服务后重试`), { code: 'WMS_DB_BUSY', ownerPid: pid });
        unlinkSync(this.lockPath);
        this.lockHandle = openSync(this.lockPath, 'wx');
      }
      writeFileSync(this.lockHandle, String(process.pid));
    }
    this.database = new DatabaseSync(filename);
    const eventTable = this.isMemory
      ? `CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, tick INTEGER NOT NULL, type TEXT NOT NULL, document TEXT NOT NULL);`
      : `CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          tick INTEGER NOT NULL,
          type TEXT NOT NULL,
          aggregate_id TEXT,
          occurred_at TEXT,
          agv_id TEXT,
          task_id TEXT,
          document TEXT NOT NULL
        );`;
    this.database.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY CHECK (id = 1), document TEXT NOT NULL);
      ${eventTable}
      CREATE TABLE IF NOT EXISTS replay (sequence INTEGER PRIMARY KEY AUTOINCREMENT, tick INTEGER NOT NULL, document TEXT NOT NULL);
    `);
    if (!this.isMemory) {
      this.#migrateEvents();
      this.database.exec(`
        DROP INDEX IF EXISTS events_tick;
        DROP INDEX IF EXISTS events_aggregate;
        DROP INDEX IF EXISTS events_occurred;
        CREATE INDEX IF NOT EXISTS events_tick_type ON events(tick, type);
        CREATE INDEX IF NOT EXISTS events_agv ON events(agv_id);
        CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
        CREATE INDEX IF NOT EXISTS replay_tick ON replay(tick);
      `);
    }
  }
  #migrateEvents() {
    const columns = new Set(this.database.prepare('PRAGMA table_info(events)').all().map(row => row.name));
    const additions = {
      aggregate_id: 'TEXT', occurred_at: 'TEXT', agv_id: 'TEXT', task_id: 'TEXT'
    };
    for (const [name, type] of Object.entries(additions)) {
      if (!columns.has(name)) this.database.exec(`ALTER TABLE events ADD COLUMN ${name} ${type}`);
    }
    const missing = this.database.prepare(`
      SELECT rowid, document FROM events
      WHERE aggregate_id IS NULL OR occurred_at IS NULL
    `).all();
    const update = this.database.prepare(`
      UPDATE events SET aggregate_id = ?, occurred_at = ?, agv_id = ?, task_id = ?
      WHERE rowid = ?
    `);
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of missing) {
        const event = JSON.parse(row.document);
        const fields = eventIndexFields(event);
        update.run(fields.aggregateId, fields.occurredAt, fields.agvId, fields.taskId, row.rowid);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  load() { const row = this.database.prepare('SELECT document FROM snapshots WHERE id = 1').get(); return row ? JSON.parse(row.document) : null; }
  save(state, events = [], frame = null) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database.prepare('INSERT INTO snapshots VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document').run(JSON.stringify(state));
      if (this.isMemory) {
        const insert = this.database.prepare('INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)');
        for (const event of events) insert.run(event.id, event.tick, event.type, JSON.stringify(event));
      } else {
        const insert = this.database.prepare(`
          INSERT OR IGNORE INTO events(id, tick, type, aggregate_id, occurred_at, agv_id, task_id, document)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const event of events) {
          const fields = eventIndexFields(event);
          insert.run(event.id, event.tick, event.type, fields.aggregateId, fields.occurredAt, fields.agvId, fields.taskId, JSON.stringify(event));
        }
      }
      if (frame) this.database.prepare('INSERT INTO replay(tick, document) VALUES (?, ?)').run(frame.tick, JSON.stringify(frame));
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }
  #eventWhere(filters = {}) {
    const clauses = [];
    const params = [];
    const add = (clause, ...values) => { clauses.push(clause); params.push(...values); };
    const eventField = this.isMemory ? "json_extract(document, '$.tick')" : 'tick';
    const typeField = this.isMemory ? "json_extract(document, '$.type')" : 'type';
    const occurredField = this.isMemory ? "json_extract(document, '$.occurredAt')" : 'occurred_at';
    if (filters.from_tick !== undefined) add(`${eventField} >= ?`, Number(filters.from_tick));
    if (filters.to_tick !== undefined) add(`${eventField} <= ?`, Number(filters.to_tick));
    if (filters.from_date) add(`${occurredField} >= ?`, String(filters.from_date));
    if (filters.to_date) add(`${occurredField} <= ?`, String(filters.to_date));
    if (filters.type) add(`${typeField} = ?`, String(filters.type));
    const agvId = filters.agv_id ?? filters.agv;
    if (agvId) {
      if (this.isMemory) add("(json_extract(document, '$.payload.agv_id') = ? OR (json_extract(document, '$.type') LIKE 'agv.%' AND json_extract(document, '$.aggregateId') = ?))", String(agvId), String(agvId));
      else add('agv_id = ?', String(agvId));
    }
    if (filters.task_id) {
      if (this.isMemory) add("(json_extract(document, '$.payload.task_id') = ? OR (json_extract(document, '$.type') LIKE 'task.%' AND json_extract(document, '$.aggregateId') = ?) OR json_extract(document, '$.aggregateId') = ?)", String(filters.task_id), String(filters.task_id), String(filters.task_id));
      else add('(task_id = ? OR aggregate_id = ?)', String(filters.task_id), String(filters.task_id));
    }
    if (filters.search) add('lower(document) LIKE ?', `%${String(filters.search).toLowerCase()}%`);
    if (filters.status) add("json_extract(document, '$.status') = ?", String(filters.status));
    if (filters.priority !== undefined && filters.priority !== '') add("CAST(json_extract(document, '$.priority') AS INTEGER) = ?", Number(filters.priority));
    if (filters.code) add("json_extract(document, '$.code') LIKE ?", `%${String(filters.code)}%`);
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }
  events(filters = {}) {
    const where = this.#eventWhere(filters);
    return this.database.prepare(`SELECT document FROM events ${where.sql} ORDER BY rowid`).all(...where.params).map(row => JSON.parse(row.document));
  }
  eventPage(filters = {}, offset = 0, limit = 40) {
    const where = this.#eventWhere(filters);
    const total = this.database.prepare(`SELECT COUNT(*) count FROM events ${where.sql}`).get(...where.params).count;
    const items = this.database.prepare(`
      SELECT document FROM events ${where.sql} ORDER BY rowid DESC LIMIT ? OFFSET ?
    `).all(...where.params, limit, offset).map(row => JSON.parse(row.document));
    const types = this.database.prepare('SELECT DISTINCT type FROM events ORDER BY type').all().map(row => row.type);
    return { items, total, types };
  }
  frames() { return this.database.prepare('SELECT document FROM replay ORDER BY sequence').all().map(row => JSON.parse(row.document)); }
  maintenance({ minTick, maxReplayFrames } = {}) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      if (minTick !== undefined) this.database.prepare('DELETE FROM events WHERE tick < ?').run(minTick);
      if (maxReplayFrames !== undefined && maxReplayFrames >= 0) {
        this.database.prepare(`
          DELETE FROM replay WHERE sequence NOT IN (
            SELECT sequence FROM replay ORDER BY sequence DESC LIMIT ?
          )
        `).run(maxReplayFrames);
      }
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }
  stats() {
    const events = this.database.prepare('SELECT COUNT(*) count FROM events').get().count;
    const replayFrames = this.database.prepare('SELECT COUNT(*) count FROM replay').get().count;
    let fileBytes = 0;
    if (this.filename !== ':memory:') {
      try { fileBytes = statSync(this.filename).size; } catch {}
    }
    return { events, replayFrames, fileBytes };
  }
  reset() { this.database.exec('DELETE FROM snapshots; DELETE FROM events; DELETE FROM replay;'); }
  close() {
    this.database.close();
    if (this.lockHandle !== undefined) { closeSync(this.lockHandle); unlinkSync(this.lockPath); this.lockHandle = undefined; }
  }
}
