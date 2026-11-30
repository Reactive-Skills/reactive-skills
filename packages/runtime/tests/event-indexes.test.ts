import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventStore, createSortableId } from '../src/core/event-store.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function openStore(): { store: EventStore; dbPath: string; workspaceDir: string } {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-indexes-'));
  dirs.push(workspaceDir);
  const store = new EventStore({ workspaceDir, skillId: 'idx', runId: createSortableId(), enableSqlite: true });
  return { store, workspaceDir, dbPath: path.join(workspaceDir, '.reactive', 'skills', 'idx', 'events.db') };
}

function eventIndexes(dbPath: string): string[] {
  const db = new DatabaseSync(dbPath, { readOnly: true } as any);
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name);
  } finally {
    db.close();
  }
}

describe('events table indexes', () => {
  it('keeps no index that duplicates another, and the run and type lookups still use an index', () => {
    const { store, dbPath } = openStore();
    store.append('ONE', {});
    expect(eventIndexes(dbPath)).not.toContain('idx_events_run_seq');
    expect(eventIndexes(dbPath)).not.toContain('idx_events_type');
    const plan = (sql: string) => (store.getSqliteDriver()!.querySql(`EXPLAIN QUERY PLAN ${sql}`) as Array<{ detail: string }>).map(row => row.detail).join(' ');
    expect(plan("SELECT seq FROM events WHERE run_id = 'r' ORDER BY seq DESC LIMIT 1")).toMatch(/USING (COVERING )?INDEX/);
    expect(plan("SELECT * FROM events WHERE run_id = 'r' AND type = 'T'")).toMatch(/USING INDEX idx_events_type_seq/);
    store.close();
  });

  it('drops the duplicate indexes from a ledger created before they were removed', () => {
    const { store, dbPath, workspaceDir } = openStore();
    store.close();
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE INDEX idx_events_run_seq ON events(run_id, seq); CREATE INDEX idx_events_type ON events(run_id, type);');
    db.close();
    expect(eventIndexes(dbPath)).toEqual(expect.arrayContaining(['idx_events_run_seq', 'idx_events_type']));

    const reopened = new EventStore({ workspaceDir, skillId: 'idx', runId: createSortableId(), enableSqlite: true });
    reopened.close();
    expect(eventIndexes(dbPath)).not.toContain('idx_events_run_seq');
    expect(eventIndexes(dbPath)).not.toContain('idx_events_type');
  });
});
