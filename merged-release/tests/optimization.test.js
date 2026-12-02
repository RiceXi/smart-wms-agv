import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../src/db.js';

test('旧版事件表自动迁移并支持SQL筛选和保留策略', context => {
  mkdirSync('runtime', { recursive: true });
  const directory = mkdtempSync(resolve('runtime', 'migration-test-'));
  const filename = resolve(directory, 'legacy.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const legacy = new DatabaseSync(filename);
  legacy.exec(`
    CREATE TABLE snapshots (id INTEGER PRIMARY KEY, document TEXT NOT NULL);
    CREATE TABLE events (id TEXT PRIMARY KEY, tick INTEGER NOT NULL, type TEXT NOT NULL, document TEXT NOT NULL);
    CREATE TABLE replay (sequence INTEGER PRIMARY KEY AUTOINCREMENT, tick INTEGER NOT NULL, document TEXT NOT NULL);
  `);
  const insert = legacy.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
  insert.run('event-1', 10, 'task.assigned', JSON.stringify({
    id: 'event-1', tick: 10, type: 'task.assigned', occurredAt: '2026-12-02T00:00:10.000Z',
    aggregateId: 'task-1', payload: { agv_id: 'agv-1', task_id: 'task-1' }
  }));
  insert.run('event-2', 11, 'agv.charging', JSON.stringify({
    id: 'event-2', tick: 11, type: 'agv.charging', occurredAt: '2026-12-02T00:00:11.000Z',
    aggregateId: 'agv-2', payload: { battery: 20 }
  }));
  legacy.prepare('INSERT INTO replay(tick, document) VALUES (?, ?)').run(10, '{}');
  legacy.prepare('INSERT INTO replay(tick, document) VALUES (?, ?)').run(11, '{}');
  legacy.close();

  const store = new Store(filename);
  try {
    const byAgv = store.eventPage({ agv_id: 'agv-1', type: 'task.assigned' });
    assert.equal(byAgv.total, 1);
    assert.equal(byAgv.items[0].aggregateId, 'task-1');
    const byTask = store.events({ task_id: 'task-1' });
    assert.equal(byTask.length, 1);

    store.maintenance({ minTick: 11, maxReplayFrames: 1 });
    assert.equal(store.stats().events, 1);
    assert.equal(store.stats().replayFrames, 1);
  } finally {
    store.close();
  }
});
