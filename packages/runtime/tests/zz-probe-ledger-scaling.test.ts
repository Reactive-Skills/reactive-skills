import { afterEach, describe, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventStore, createSortableId } from '../src/core/event-store.js';
import { FSMEngine } from '../src/core/fsm-engine.js';

// Throwaway probe: never merged. Prints where ledger-append-scaling time goes as runs accumulate.
const skillDir = path.resolve(process.cwd(), 'skills', '_test_fsm_skill');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const q = (s: number[], p: number) => { const a = [...s].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil(a.length * p) - 1)]; };
const size = (f: string) => (fs.existsSync(f) ? fs.statSync(f).size : 0);

describe('PROBE ledger scaling', () => {
  for (const runs of [200, 600]) {
    it(`probe ${runs} runs`, async () => {
      const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-scaling-'));
      dirs.push(ws);
      const store = path.join(ws, '.reactive', 'skills', 'test-fsm');
      const rows: any[] = [];
      for (let run = 0; run < runs; run++) {
        const t0 = performance.now();
        const eventStore = new EventStore({ workspaceDir: ws, skillId: 'test-fsm', runId: createSortableId(), enableSqlite: true });
        const engine = new FSMEngine({ skillDir, eventStore, workspaceDir: ws });
        const openMs = performance.now() - t0;
        try {
          let i = 0;
          for (const [signal, payload] of [['RUNTIME_READY', {}], ['TEST_RAN', { exit_code: 1 }], ['TEST_RAN', { exit_code: 0 }]] as const) {
            const walBefore = size(path.join(store, 'events.db-wal'));
            const s = performance.now();
            const r = await engine.handleSignal(signal, payload);
            const ms = performance.now() - s;
            rows.push({ run, i: i++, ms, openMs, dur: r.metrics?.transition_duration_ms, total: r.metrics?.transition_total_ms, walBefore, walAfter: size(path.join(store, 'events.db-wal')), jsonl: fs.readdirSync(store).filter(n => n.endsWith('.jsonl')).length });
          }
        } finally { engine.close(); }
      }
      const win = 20;
      const lines = [`PROBE runs=${runs}`];
      for (let w = 0; w < runs; w += win) {
        const r = rows.filter(x => x.run >= w && x.run < w + win);
        const ms = r.map(x => x.ms), op = r.filter(x => x.i === 0).map(x => x.openMs);
        lines.push(`  runs ${w}-${w + win - 1}: p50 ${q(ms, .5).toFixed(1)} p95 ${q(ms, .95).toFixed(1)} max ${Math.max(...ms).toFixed(1)} | open p50 ${q(op, .5).toFixed(1)} max ${Math.max(...op).toFixed(1)}`);
      }
      const slow = [...rows].sort((a, b) => b.ms - a.ms).slice(0, 12);
      lines.push('  slowest: ' + slow.map(x => `r${x.run}/s${x.i} ${x.ms.toFixed(0)}ms (dur ${x.dur?.toFixed?.(1)} total ${x.total?.toFixed?.(1)} wal ${x.walBefore}->${x.walAfter} jsonl ${x.jsonl})`).join('; '));
      lines.push(`  db ${size(path.join(store, 'events.db'))}B wal ${size(path.join(store, 'events.db-wal'))}B files ${fs.readdirSync(store).join(',')}`);
      console.log(lines.join('\n'));
    }, 900_000);
  }
});
