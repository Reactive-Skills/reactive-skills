import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { EventContext, SignalEvent } from './types.js';
import { LocalEvidenceStore, type EvidenceStore, type EvidenceBundle, type EvidenceReceipt } from './evidence-store.js';
import { EvidenceResolver, type EvidenceDeclarations } from './evidence-resolver.js';
import { JsonlCheckpoint, LedgerBoundary, loadCheckpoint, publishCheckpoint, verifyCheckpoint } from './jsonl-checkpoint.js';

export const EVENT_STORE_SCHEMA_VERSION = 3;

export type EventListener = (event: SignalEvent) => void;

export function createSortableId(): string {
  const bytes = crypto.randomBytes(16);
  const timestamp = BigInt(Date.now());
  for (let index = 0; index < 6; index++) {
    bytes[index] = Number((timestamp >> BigInt((5 - index) * 8)) & 0xffn);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface EventStoreOptions {
  evidenceStore?: EvidenceStore;
  storagePath?: string;
  sqlitePath?: string;
  workspaceDir?: string;
  skillId?: string;
  jobId?: string;
  runId?: string;
  run_id?: string;
  runName?: string;
  run_name?: string;
  idempotencyKey?: string;
  idempotency_key?: string;
  correlationId?: string;
  correlation_id?: string;
  requestId?: string;
  request_id?: string;
  traceParent?: string;
  trace_parent?: string;
  parentRunId?: string;
  parent_run_id?: string;
  schemaVersion?: string;
  schema_version?: string;
  inMemory?: boolean;
  enableSqlite?: boolean;
  maxInMemoryEvents?: number;
  maxJsonlBytes?: number;
  acquireLock?: boolean;
  readOnly?: boolean;
}

export interface EventQueryOptions {
  type?: string;
  state?: string;
  sinceSeq?: number;
  /** Only events after this ledger position, across runs when allRuns is set. */
  sinceLedgerSeq?: number;
  /** Bound a mirror query to the canonical boundary captured under the projection lock. */
  untilLedgerSeq?: number;
  limit?: number;
  runId?: string;
  allRuns?: boolean;
  /** Only events caused by this event id, such as the guard and transition events of one signal. */
  causationId?: string;
}

type RunMetadata = {
  name?: string;
  skillId?: string;
  status?: string;
  currentState?: string;
  parentRunId?: string;
};

function isBusyError(error: any): boolean {
  return error?.code === 'SQLITE_BUSY' || /SQLITE_BUSY|database is locked/i.test(String(error?.message || error));
}

function pauseSync(milliseconds: number): void {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, milliseconds);
}

/** SQLite storage for one skill ledger. */
export class SQLiteStorageDriver {
  private db: DatabaseSync;
  private isClosed = false;
  private readonly readOnly: boolean;
  private readonly defaultRunId: string;
  private readonly defaultSkillId?: string;

  constructor(dbPath: string, options: { readOnly?: boolean; runId?: string; skillId?: string } = {}) {
    this.readOnly = options.readOnly === true;
    this.defaultRunId = options.runId || 'default';
    this.defaultSkillId = options.skillId;
    if (dbPath !== ':memory:' && !this.readOnly) fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = this.readOnly
      ? new DatabaseSync(dbPath, { readOnly: true } as any)
      : new DatabaseSync(dbPath);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.exec('PRAGMA foreign_keys = ON');
      if (!this.readOnly) {
        this.db.exec('PRAGMA journal_mode = WAL');
        this.initTables();
      }
    } catch (error) {
      // The constructor never returns, so nothing else can close this connection.
      try { this.db.close(); } catch { /* already closed */ }
      throw error;
    }
  }

  private withBusyRetry<T>(operation: () => T): T {
    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return operation();
      } catch (error) {
        lastError = error;
        if (!isBusyError(error) || attempt === 7) throw error;
        pauseSync(Math.min(25 * (attempt + 1), 200));
      }
    }
    throw lastError;
  }

  private tableExists(table: string): boolean {
    const row = this.db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as any;
    return Boolean(row);
  }

  private tableColumns(table: string): Set<string> {
    if (!this.tableExists(table)) return new Set();
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return new Set(rows.map(row => row.name));
  }

  /**
   * Create additive ledger tables and persistent identity.
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms existing schema); P3 first index installation
   * - Complexity: O(1) existing schema; O(N log N) first installation of the run/type/sequence index
   * - Cyclomatic Complexity (CC): target <= 2
   * - Branch Coverage: target >= 70%
   * - CRAP Score: target <= 25.0
   */
  private createCurrentTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        skill_id TEXT NOT NULL,
        name TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        current_state TEXT,
        parent_run_id TEXT,
        version INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL UNIQUE,
        ledger_seq INTEGER,
        seq INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        occurred_at TEXT,
        type TEXT NOT NULL,
        event_type TEXT,
        state TEXT,
        source TEXT,
        causation_id TEXT,
        correlation_id TEXT,
        request_id TEXT,
        idempotency_key TEXT,
        trace_parent TEXT,
        skill_id TEXT,
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        parent_run_id TEXT,
        schema_version TEXT,
        payload TEXT NOT NULL,
        UNIQUE(run_id, seq)
      );
      -- UNIQUE(run_id, seq) already indexes (run_id, seq), and idx_events_type_seq covers (run_id, type):
      -- the duplicates only added write amplification to every append, so older ledgers drop them.
      DROP INDEX IF EXISTS idx_events_run_seq;
      CREATE INDEX IF NOT EXISTS idx_events_ledger_seq ON events(ledger_seq);
      DROP INDEX IF EXISTS idx_events_type;
      CREATE INDEX IF NOT EXISTS idx_events_state ON events(run_id, state);
      CREATE INDEX IF NOT EXISTS idx_events_causation ON events(run_id, causation_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_run_idempotency
        ON events(run_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_events_type_seq ON events(run_id, type, seq);
      CREATE TABLE IF NOT EXISTS recovered_deliveries (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        view_seq INTEGER NOT NULL,
        delivery_key TEXT NOT NULL,
        absorbed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(run_id, view_seq)
      );
      CREATE TABLE IF NOT EXISTS run_counters (
        run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
        last_seq INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS ledger_counter (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_seq INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO ledger_counter (id, last_seq) VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS ledger_identity (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation TEXT NOT NULL
      );
      INSERT OR IGNORE INTO ledger_identity (id, generation) VALUES (1, lower(hex(randomblob(16))));
      CREATE TABLE IF NOT EXISTS projections (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(run_id, name)
      );
      CREATE TABLE IF NOT EXISTS state_snapshots (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        state TEXT NOT NULL,
        context TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(run_id, seq)
      );
      CREATE TABLE IF NOT EXISTS projection_watermarks (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        event_seq INTEGER NOT NULL,
        projection_version TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(run_id, name)
      );
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
  }

  private initTables(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const eventColumns = this.tableColumns('events');
    const snapshotColumns = this.tableColumns('state_snapshots');
    const projectionColumns = this.tableColumns('projections');
    const watermarkColumns = this.tableColumns('projection_watermarks');
    const versionRow = this.db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
    const currentVersion = Number(versionRow?.v || 0);
    const isCurrent = eventColumns.has('ledger_seq')
      && eventColumns.has('idempotency_key')
      && eventColumns.has('run_id')
      && (!this.tableExists('state_snapshots') || snapshotColumns.has('run_id'))
      && (!this.tableExists('projections') || projectionColumns.has('run_id'))
      && (!this.tableExists('projection_watermarks') || watermarkColumns.has('run_id'));

    if (this.tableExists('events') && (!isCurrent || currentVersion < EVENT_STORE_SCHEMA_VERSION)) {
      this.migrateLegacySchema();
    } else {
      this.createCurrentTables();
      if (currentVersion < EVENT_STORE_SCHEMA_VERSION) {
        this.db.prepare('INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (?, ?)')
          .run(EVENT_STORE_SCHEMA_VERSION, new Date().toISOString());
      }
    }
    this.ensureRun(this.defaultRunId, { skillId: this.defaultSkillId });
  }

  /**
   * Migrate legacy rows and invalidate certificates from the prior generation.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N log N) legacy event migration
   * - Cyclomatic Complexity (CC): target <= 20
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private migrateLegacySchema(): void {
    const legacyEventColumns = this.tableColumns('events');
    const legacyOrder = legacyEventColumns.has('ledger_seq') ? 'COALESCE(ledger_seq, rowid), seq, rowid' : 'seq, rowid';
    const legacyEvents = this.tableExists('events')
      ? this.db.prepare(`SELECT * FROM events ORDER BY ${legacyOrder}`).all() as any[]
      : [];
    const legacyProjections = this.tableExists('projections') ? this.db.prepare('SELECT * FROM projections').all() as any[] : [];
    const legacySnapshots = this.tableExists('state_snapshots') ? this.db.prepare('SELECT * FROM state_snapshots ORDER BY seq').all() as any[] : [];
    const legacyWatermarks = this.tableExists('projection_watermarks') ? this.db.prepare('SELECT * FROM projection_watermarks').all() as any[] : [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of ['events', 'projections', 'state_snapshots', 'projection_watermarks']) {
        if (this.tableExists(table)) this.db.exec(`ALTER TABLE ${table} RENAME TO ${table}_legacy_v2`);
      }
      this.createCurrentTables();

      const perRunSeq = new Map<string, number>();
      this.db.exec('UPDATE ledger_identity SET generation = lower(hex(randomblob(16))) WHERE id = 1');
      const insert = this.db.prepare(`
        INSERT INTO events (
          id, event_id, ledger_seq, seq, timestamp, occurred_at, type, event_type,
          state, source, causation_id, correlation_id, request_id, idempotency_key,
          trace_parent, skill_id, run_id, parent_run_id, schema_version, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      let ledgerSeq = 0;
      for (const row of legacyEvents) {
        const runId = row.run_id || this.defaultRunId;
        this.ensureRun(runId, { skillId: row.skill_id || this.defaultSkillId, parentRunId: row.parent_run_id });
        const seq = (perRunSeq.get(runId) || 0) + 1;
        perRunSeq.set(runId, seq);
        ledgerSeq += 1;
        insert.run(
          row.id || createSortableId(), row.event_id || row.id || createSortableId(), ledgerSeq, seq,
          row.timestamp || new Date().toISOString(), row.occurred_at || row.timestamp || new Date().toISOString(),
          row.type, row.event_type || row.type, row.state || null, row.source || null,
          row.causation_id || null, row.correlation_id || null, row.request_id || null, row.idempotency_key || null,
          row.trace_parent || null, row.skill_id || this.defaultSkillId || null, runId,
          row.parent_run_id || null, row.schema_version || null, row.payload || '{}',
        );
      }
      for (const [runId, seq] of perRunSeq) {
        this.db.prepare('INSERT OR REPLACE INTO run_counters (run_id, last_seq) VALUES (?, ?)').run(runId, seq);
        this.db.prepare('UPDATE runs SET version = ?, updated_at = ? WHERE run_id = ?').run(seq, new Date().toISOString(), runId);
      }
      this.db.prepare('UPDATE ledger_counter SET last_seq = ? WHERE id = 1').run(ledgerSeq);
      // Legacy projections, snapshots and watermarks carry no run_id. They belong to the run that owns the
      // legacy events, never to whichever run happens to be opening the store: a snapshot grafted onto a
      // fresh run makes it rehydrate from foreign state, and a run with no `runs` row fails the foreign key.
      // When the events span several runs the ownership is ambiguous, so the derived caches are dropped
      // and rebuilt from the events instead.
      const derivedOwner = perRunSeq.size === 0
        ? this.defaultRunId
        : perRunSeq.size === 1 ? [...perRunSeq.keys()][0] : null;
      if (derivedOwner) {
        this.ensureRunInternal(derivedOwner, { skillId: this.defaultSkillId });
        for (const row of legacyProjections) {
          this.db.prepare('INSERT OR REPLACE INTO projections (run_id, name, content, updated_at) VALUES (?, ?, ?, ?)')
            .run(derivedOwner, row.name, row.content, row.updated_at || new Date().toISOString());
        }
        for (const row of legacySnapshots) {
          this.db.prepare('INSERT OR REPLACE INTO state_snapshots (run_id, seq, state, context, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(derivedOwner, row.seq, row.state, row.context, row.created_at || new Date().toISOString());
        }
        for (const row of legacyWatermarks) {
          this.db.prepare('INSERT OR REPLACE INTO projection_watermarks (run_id, name, event_seq, projection_version, updated_at) VALUES (?, ?, ?, ?, ?)')
            .run(derivedOwner, row.name, row.event_seq, row.projection_version, row.updated_at || new Date().toISOString());
        }
      }
      for (const table of ['events', 'projections', 'state_snapshots', 'projection_watermarks']) {
        if (this.tableExists(`${table}_legacy_v2`)) this.db.exec(`DROP TABLE ${table}_legacy_v2`);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (?, ?)')
        .run(EVENT_STORE_SCHEMA_VERSION, new Date().toISOString());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private ensureRunInternal(runId: string, metadata: RunMetadata = {}): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT OR IGNORE INTO runs
        (run_id, skill_id, name, status, current_state, parent_run_id, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      runId, metadata.skillId || this.defaultSkillId || 'unknown', metadata.name || null,
      metadata.status || 'active', metadata.currentState || null, metadata.parentRunId || null, now, now,
    );
    this.db.prepare('INSERT OR IGNORE INTO run_counters (run_id, last_seq) VALUES (?, 0)').run(runId);
  }

  public ensureRun(runId: string, metadata: RunMetadata = {}): void {
    if (this.readOnly) return;
    this.withBusyRetry(() => this.ensureRunInternal(runId, metadata));
  }

  public getRunVersion(runId = this.defaultRunId): number {
    const row = this.db.prepare('SELECT version FROM runs WHERE run_id = ?').get(runId) as { version: number } | undefined;
    return row ? Number(row.version) : 0;
  }

  public getRunIds(): string[] {
    const rows = this.db.prepare('SELECT run_id FROM runs WHERE EXISTS (SELECT 1 FROM events WHERE events.run_id = runs.run_id) ORDER BY created_at ASC').all() as Array<{ run_id: string }>;
    return rows.map(row => row.run_id);
  }

  public assertRunVersion(runId: string, expectedVersion: number): void {
    const actual = this.getRunVersion(runId);
    if (actual !== expectedVersion) {
      const error: any = new Error(`RUN_VERSION_CONFLICT: expected ${expectedVersion}, found ${actual}`);
      error.code = 'RUN_VERSION_CONFLICT';
      throw error;
    }
  }

  private nextRunSequence(runId: string): number {
    this.db.prepare('UPDATE run_counters SET last_seq = last_seq + 1 WHERE run_id = ?').run(runId);
    const row = this.db.prepare('SELECT last_seq FROM run_counters WHERE run_id = ?').get(runId) as { last_seq: number };
    return Number(row.last_seq);
  }

  private nextLedgerSequence(): number {
    this.db.prepare('UPDATE ledger_counter SET last_seq = last_seq + 1 WHERE id = 1').run();
    const row = this.db.prepare('SELECT last_seq FROM ledger_counter WHERE id = 1').get() as { last_seq: number };
    return Number(row.last_seq);
  }

  private insertEventInternal(event: SignalEvent, preserveSequence = true): SignalEvent {
    const runId = event.run_id || this.defaultRunId;
    this.ensureRunInternal(runId, { skillId: event.skill_id || this.defaultSkillId, parentRunId: event.parent_run_id });
    const seq = preserveSequence && event.seq > 0 ? event.seq : this.nextRunSequence(runId);
    const ledgerSeq = event.ledger_seq || this.nextLedgerSequence();
    const normalized: SignalEvent = { ...event, seq, ledger_seq: ledgerSeq, run_id: runId, event_id: event.event_id || event.id };
    this.db.prepare(`
      INSERT INTO events (
        id, event_id, ledger_seq, seq, timestamp, occurred_at, type, event_type,
        state, source, causation_id, correlation_id, request_id, idempotency_key,
        trace_parent, skill_id, run_id, parent_run_id, schema_version, payload
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      normalized.id, normalized.event_id || normalized.id, normalized.ledger_seq ?? 0, normalized.seq, normalized.timestamp,
      normalized.occurred_at || normalized.timestamp, normalized.type, normalized.event_type || normalized.type,
      normalized.state || null, normalized.source || null, normalized.causation_id || normalized.causationId || null,
      normalized.correlation_id || null, normalized.request_id || null, normalized.idempotency_key || null,
      normalized.trace_parent || null, normalized.skill_id || this.defaultSkillId || null, normalized.run_id || runId,
      normalized.parent_run_id || null, normalized.schema_version || null, JSON.stringify(normalized.payload),
    );
    this.db.prepare('UPDATE run_counters SET last_seq = MAX(last_seq, ?) WHERE run_id = ?').run(normalized.seq, runId);
    this.db.prepare('UPDATE ledger_counter SET last_seq = MAX(last_seq, ?) WHERE id = 1').run(normalized.ledger_seq ?? 0);
    this.db.prepare('UPDATE runs SET version = version + 1, updated_at = ? WHERE run_id = ?').run(new Date().toISOString(), runId);
    return normalized;
  }

  /**
   * Atomically append execution and absorb only its matching recovered view credit.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log N + log D), indexed event and optional delivery metadata writes
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public appendEvent(event: SignalEvent, deliveryViewSeq?: number): SignalEvent {
    return this.withBusyRetry(() => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const runId = event.run_id || this.defaultRunId;
        if (event.idempotency_key) {
          const existing = this.getEventByIdempotencyKey(event.idempotency_key, runId);
          if (existing) {
            this.db.exec('COMMIT');
            return existing;
          }
        }
        const assigned = this.insertEventInternal({ ...event, seq: 0, run_id: runId }, false);
        if (deliveryViewSeq !== undefined) {
          this.db.prepare('UPDATE recovered_deliveries SET absorbed = 1 WHERE run_id = ? AND view_seq = ? AND delivery_key = ?')
            .run(runId, deliveryViewSeq, event.idempotency_key ?? null);
        }
        this.db.exec('COMMIT');
        return assigned;
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
        throw error;
      }
    });
  }

  /**
   * Insert an explicit historical position and invalidate any prior mirror certificate.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(log N) indexed insert
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  public insertEvent(event: SignalEvent): void {
    this.withBusyRetry(() => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.insertEventInternal(event);
        this.db.exec('UPDATE ledger_identity SET generation = lower(hex(randomblob(16))) WHERE id = 1');
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
        throw error;
      }
    });
  }

  /**
   * Persist a recovered view once without advancing execution sequence or version.
   * A delivery already in the ledger covers this view, including a racing original response.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log D + log N + w), indexed insert and bounded trailing delivery window w
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public recordRecoveredDelivery(viewSeq: number, deliveryKey: string, runId = this.defaultRunId): void {
    this.withBusyRetry(() => this.db.prepare(`
      INSERT OR IGNORE INTO recovered_deliveries (run_id, view_seq, delivery_key)
      SELECT ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM events WHERE run_id = ? AND seq > ?
          AND type IN ('AGENT_TURN_STARTED', 'STATE_VIEW_REFETCHED') LIMIT 1
      )
    `).run(runId, viewSeq, deliveryKey, runId, viewSeq));
  }

  /**
   * Read a recovered view not yet represented by its original keyed ledger delivery.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log D), primary-key lookup
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public getRecoveredDelivery(viewSeq: number, runId = this.defaultRunId): string | undefined {
    if (this.readOnly && !this.tableExists('recovered_deliveries')) return undefined;
    const row = this.db.prepare(`
      SELECT delivery_key FROM recovered_deliveries d
      WHERE run_id = ? AND view_seq = ? AND absorbed = 0
    `).get(runId, viewSeq) as { delivery_key: string } | undefined;
    return row?.delivery_key;
  }

  /**
   * Count supplemental turns since the last signal/transition, capped at the bypass threshold.
   * Original ledger deliveries absorb their recovery credit, never counting it twice.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log N + log D + d), d current-epoch candidates until limit unabsorbed credits
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public countRecoveredDeliveries(limit: number, runId = this.defaultRunId): number {
    if (this.readOnly && !this.tableExists('recovered_deliveries')) return 0;
    const row = this.db.prepare(`
      SELECT COUNT(*) AS count FROM (
        SELECT 1 FROM recovered_deliveries d WHERE d.run_id = ? AND d.view_seq >= MAX(
          COALESCE((SELECT seq FROM events WHERE run_id = ? AND type = 'SIGNAL_EMITTED' ORDER BY seq DESC LIMIT 1), 0),
          COALESCE((SELECT seq FROM events WHERE run_id = ? AND type = 'STATE_TRANSITION' ORDER BY seq DESC LIMIT 1), 0)
        ) AND absorbed = 0 LIMIT ?
      )
    `).get(runId, runId, runId, limit) as { count: number };
    return Number(row.count);
  }

  public beginTransaction(): void { this.db.exec('BEGIN IMMEDIATE'); }
  public commitTransaction(): void { this.db.exec('COMMIT'); }

  /**
   * Read an indexed event range, including a captured global mirror boundary.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms) for bounded ranges; P3 for unbounded repair
   * - Complexity: O(log N + k) indexed range; O(N) unbounded history
   * - Cyclomatic Complexity (CC): target <= 12
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  public queryEvents(options: EventQueryOptions = {}): SignalEvent[] {
    let sql = 'SELECT * FROM events WHERE 1=1';
    const params: any[] = [];
    if (!options.allRuns) { sql += ' AND run_id = ?'; params.push(options.runId || this.defaultRunId); }
    else if (options.runId) { sql += ' AND run_id = ?'; params.push(options.runId); }
    if (options.type) { sql += ' AND type = ?'; params.push(options.type); }
    if (options.state) { sql += ' AND state = ?'; params.push(options.state); }
    if (options.causationId) { sql += ' AND causation_id = ?'; params.push(options.causationId); }
    if (options.sinceSeq !== undefined) { sql += ' AND seq > ?'; params.push(options.sinceSeq); }
    if (options.sinceLedgerSeq !== undefined) { sql += ' AND ledger_seq > ?'; params.push(options.sinceLedgerSeq); }
    if (options.untilLedgerSeq !== undefined) { sql += ' AND ledger_seq <= ?'; params.push(options.untilLedgerSeq); }
    sql += options.allRuns ? ' ORDER BY ledger_seq ASC, rowid ASC' : ' ORDER BY seq ASC';
    if (options.limit) { sql += ' LIMIT ?'; params.push(options.limit); }
    return (this.db.prepare(sql).all(...params) as any[]).map(row => this.rowToEvent(row));
  }

  public getLatestSequence(runId = this.defaultRunId): number {
    const row = this.db.prepare('SELECT seq FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as { seq: number } | undefined;
    return row ? Number(row.seq) : 0;
  }

  public getLatestLedgerSequence(): number {
    const row = this.db.prepare('SELECT ledger_seq FROM events ORDER BY ledger_seq DESC LIMIT 1').get() as { ledger_seq: number } | undefined;
    return row ? Number(row.ledger_seq) : 0;
  }

  /**
   * Capture skill-wide identity and committed boundary in one SQLite read snapshot.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(log N) indexed boundary lookup; no event decoding
   * - Cyclomatic Complexity (CC): 1
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  public getLedgerBoundary(): LedgerBoundary {
    return this.db.prepare(`SELECT generation,
      COALESCE((SELECT ledger_seq FROM events ORDER BY ledger_seq DESC LIMIT 1), 0) AS ledgerSeq,
      (SELECT MAX(version) FROM schema_version) AS schema FROM ledger_identity WHERE id = 1`).get() as LedgerBoundary;
  }

  public getEventCount(runId = this.defaultRunId): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM events WHERE run_id = ?').get(runId) as { count: number } | undefined;
    return row ? Number(row.count) : 0;
  }

  public getLatestEvent(runId = this.defaultRunId): SignalEvent | null {
    const row = this.db.prepare('SELECT * FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as any;
    return row ? this.rowToEvent(row) : null;
  }

  public getEventByIdempotencyKey(key: string, runId = this.defaultRunId): SignalEvent | null {
    const row = this.db.prepare('SELECT * FROM events WHERE run_id = ? AND idempotency_key = ? LIMIT 1').get(runId, key) as any;
    return row ? this.rowToEvent(row) : null;
  }

  public hasEventId(eventId: string): boolean {
    const row = this.db.prepare('SELECT 1 AS present FROM events WHERE id = ? OR event_id = ? LIMIT 1').get(eventId, eventId) as any;
    return Boolean(row);
  }

  /**
   * Import legacy rows, invalidating certification when historical positions may change.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(k log N) for k supplied events
   * - Cyclomatic Complexity (CC): 5
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  public importEvents(events: SignalEvent[]): number {
    if (events.length === 0) return 0;
    return this.withBusyRetry(() => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        let imported = 0;
        for (const event of events) {
          if (this.hasEventId(event.id)) continue;
          this.insertEventInternal(event, true);
          imported += 1;
        }
        if (imported > 0) this.db.exec('UPDATE ledger_identity SET generation = lower(hex(randomblob(16))) WHERE id = 1');
        this.db.exec('COMMIT');
        return imported;
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
        throw error;
      }
    });
  }

  public nextSequence(runId = this.defaultRunId): number {
    return this.withBusyRetry(() => {
      this.ensureRun(runId);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const seq = this.nextRunSequence(runId);
        this.db.exec('COMMIT');
        return seq;
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
        throw error;
      }
    });
  }

  public getRecentEvents(limit: number, runId = this.defaultRunId): SignalEvent[] {
    const boundedLimit = Math.max(1, Math.floor(limit));
    const rows = this.db.prepare('SELECT * FROM events WHERE run_id = ? ORDER BY seq DESC LIMIT ?').all(runId, boundedLimit) as any[];
    return rows.reverse().map(row => this.rowToEvent(row));
  }

  public querySql(sql: string, params: any[] = []): any[] {
    const normalizedSql = sql.replace(/--.*(?:\r?\n|$)/g, '').trim();
    const statements = normalizedSql.split(';').map(statement => statement.trim()).filter(Boolean);
    if (statements.length !== 1 || !/^(SELECT|EXPLAIN|PRAGMA)\b/i.test(statements[0])) {
      throw new Error('Only single-statement SELECT or EXPLAIN queries are allowed.');
    }
    return this.db.prepare(sql).all(...params);
  }

  public saveSnapshot(seq: number, state: string, context: Record<string, any>, runId = this.defaultRunId): void {
    this.ensureRun(runId);
    this.db.prepare('INSERT OR REPLACE INTO state_snapshots (run_id, seq, state, context, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(runId, seq, state, JSON.stringify(context), new Date().toISOString());
  }

  public getLatestSnapshot(runId = this.defaultRunId): { seq: number; state: string; context: Record<string, any> } | null {
    if (!this.tableExists('state_snapshots')) return null;
    const snapshotColumns = this.tableColumns('state_snapshots');
    const row = snapshotColumns.has('run_id')
      ? this.db.prepare('SELECT * FROM state_snapshots WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as any
      : this.db.prepare('SELECT * FROM state_snapshots ORDER BY seq DESC LIMIT 1').get() as any;
    return row ? { seq: Number(row.seq), state: row.state, context: JSON.parse(row.context) } : null;
  }

  public saveProjectionWatermark(name: string, eventSeq: number, projectionVersion: string, runId = this.defaultRunId): void {
    this.ensureRun(runId);
    this.db.prepare('INSERT OR REPLACE INTO projection_watermarks (run_id, name, event_seq, projection_version, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(runId, name, eventSeq, projectionVersion, new Date().toISOString());
  }

  public getProjectionWatermark(name: string, runId = this.defaultRunId): { eventSeq: number; projectionVersion: string } | null {
    const row = this.db.prepare('SELECT event_seq, projection_version FROM projection_watermarks WHERE run_id = ? AND name = ?').get(runId, name) as any;
    return row ? { eventSeq: Number(row.event_seq), projectionVersion: row.projection_version } : null;
  }

  public saveProjection(name: string, content: string, runId = this.defaultRunId): void {
    this.ensureRun(runId);
    this.db.prepare('INSERT OR REPLACE INTO projections (run_id, name, content, updated_at) VALUES (?, ?, ?, ?)')
      .run(runId, name, content, new Date().toISOString());
  }

  public getProjection(name: string, runId = this.defaultRunId): string | null {
    const row = this.db.prepare('SELECT content FROM projections WHERE run_id = ? AND name = ?').get(runId, name) as any;
    return row ? row.content : null;
  }

  public close(): void {
    if (this.isClosed) return;
    try { this.db.close(); } catch { /* already closed */ }
    this.isClosed = true;
  }

  public static getSchemaVersion(dbPath: string): number {
    const db = new DatabaseSync(dbPath);
    try {
      const table = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'").get() as any;
      if (!table) return 0;
      const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
      return row?.v ?? 0;
    } finally { db.close(); }
  }

  private rowToEvent(row: any): SignalEvent {
    return {
      id: row.id,
      seq: Number(row.seq),
      ledger_seq: row.ledger_seq === null || row.ledger_seq === undefined ? undefined : Number(row.ledger_seq),
      timestamp: row.timestamp,
      type: row.type,
      state: row.state || undefined,
      source: row.source || undefined,
      causationId: row.causation_id || undefined,
      event_id: row.event_id || row.id,
      occurred_at: row.occurred_at || row.timestamp,
      event_type: row.event_type || row.type,
      causation_id: row.causation_id || undefined,
      correlation_id: row.correlation_id || undefined,
      request_id: row.request_id || undefined,
      idempotency_key: row.idempotency_key || undefined,
      trace_parent: row.trace_parent || undefined,
      skill_id: row.skill_id || undefined,
      run_id: row.run_id || undefined,
      parent_run_id: row.parent_run_id || undefined,
      schema_version: row.schema_version || undefined,
      payload: JSON.parse(row.payload),
    };
  }

  /**
   * Delete one run and invalidate skill-wide certificates transactionally.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(n) deleted run rows
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  public clear(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM events WHERE run_id = ?').run(this.defaultRunId);
      this.db.prepare('DELETE FROM projections WHERE run_id = ?').run(this.defaultRunId);
      this.db.prepare('DELETE FROM state_snapshots WHERE run_id = ?').run(this.defaultRunId);
      this.db.prepare('DELETE FROM projection_watermarks WHERE run_id = ?').run(this.defaultRunId);
      this.db.prepare('DELETE FROM runs WHERE run_id = ?').run(this.defaultRunId);
      this.db.exec('UPDATE ledger_identity SET generation = lower(hex(randomblob(16))) WHERE id = 1');
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
      throw error;
    }
  }

  /**
   * Clear all canonical rows and invalidate every prior certificate.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N) deleted ledger rows
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  public clearAll(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM events; DELETE FROM projections; DELETE FROM state_snapshots; DELETE FROM projection_watermarks; DELETE FROM run_counters; DELETE FROM runs; UPDATE ledger_counter SET last_seq = 0 WHERE id = 1;');
      this.db.exec('UPDATE ledger_identity SET generation = lower(hex(randomblob(16))) WHERE id = 1');
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
      throw error;
    }
  }

  public rebuildEvents(orderedEvents: SignalEvent[]): void {
    this.clearAll();
    if (orderedEvents.length === 0) return;
    this.withBusyRetry(() => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const ordered = [...orderedEvents].sort((a, b) => (a.ledger_seq || a.seq) - (b.ledger_seq || b.seq));
        for (const event of ordered) this.insertEventInternal(event, true);
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
        throw error;
      }
    });
  }
}

/** Raised when the ledger on disk cannot be opened or migrated, naming the file and how to recover. */
export class EventStoreOpenError extends Error {
  readonly code = 'EVENT_STORE_OPEN_FAILED';
  readonly recovery: string;

  constructor(readonly storePath: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    // A stale -wal or -shm file left beside a fresh database could be replayed onto it, so they move together.
    const moves = [storePath, `${storePath}-wal`, `${storePath}-shm`]
      .filter((file, index) => index === 0 || fs.existsSync(file))
      .map(file => `mv "${file}" "${file}.bak"`);
    const recovery = `Move the store aside and retry; it is rebuilt from events.jsonl next to it: ${moves.join(' && ')}`;
    super(`Cannot open event store at ${storePath}: ${reason}. Recovery: ${recovery}`, { cause });
    this.name = 'EventStoreOpenError';
    this.recovery = recovery;
  }
}

/** Immutable append-only event store. SQLite is canonical when enabled. */
export class EventStore {
  private evidenceStore?: EvidenceStore;
  private readonly evidenceWorkspace: string;
  private events: SignalEvent[] = [];
  private listeners: Set<EventListener> = new Set();
  private storagePath: string | null = null;
  private recoveredDeliveries = new Map<number, { deliveryKey: string; absorbed: boolean }>();
  private sqliteDriver: SQLiteStorageDriver | null = null;
  private sqlitePath: string | null = null;
  private runDir: string | null = null;
  private seqCounter = 0;
  /** Set when another writer appended to this run since this store last synced (ADR 0012). */
  private externalAppendSeen = false;
  private maxInMemoryEvents: number;
  private eventContext: EventContext;
  private projectionWatermarks = new Map<string, { eventSeq: number; projectionVersion: string }>();
  private latestSnapshot: { seq: number; state: string; context: Record<string, any> } | null = null;
  private maxJsonlBytes: number;
  private readonly readOnly: boolean;
  private readonly explicitRunId: boolean;
  private lockFd: number | null = null;
  private lockPath: string | null = null;
  /** Certificate being extended while this instance holds the projection lock. */
  private mirrorCheckpoint: JsonlCheckpoint | undefined;

  /**
   * Opens canonical storage; evidence port construction remains lazy.
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target)
   * - Complexity: O(reconciled ledger bytes); evidence initialization O(1)
   * - Cyclomatic Complexity (CC): target <=15 for initialization changes
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  constructor(options: EventStoreOptions = {}) {
    this.evidenceWorkspace = path.resolve(options.workspaceDir || process.cwd());
    this.evidenceStore = options.evidenceStore;
    this.maxInMemoryEvents = options.maxInMemoryEvents || 1000;
    this.maxJsonlBytes = options.maxJsonlBytes || 10 * 1024 * 1024;
    this.readOnly = options.readOnly === true;
    this.explicitRunId = Boolean(options.jobId || options.runId || options.run_id);
    const runId = options.jobId || options.runId || options.run_id || createSortableId();
    this.eventContext = {
      skill_id: options.skillId,
      run_id: runId,
      runId,
      correlation_id: options.correlationId || options.correlation_id || createSortableId(),
      correlationId: options.correlationId || options.correlation_id,
      request_id: options.requestId || options.request_id,
      requestId: options.requestId || options.request_id,
      trace_parent: options.traceParent || options.trace_parent,
      traceParent: options.traceParent || options.trace_parent,
      parent_run_id: options.parentRunId || options.parent_run_id,
      parentRunId: options.parentRunId || options.parent_run_id,
      schema_version: options.schemaVersion || options.schema_version || '1.0.3',
      schemaVersion: options.schemaVersion || options.schema_version || '1.0.3',
    };

    if (options.inMemory) {
      if (options.enableSqlite) {
        this.sqliteDriver = new SQLiteStorageDriver(':memory:', { runId, skillId: options.skillId });
        this.sqliteDriver.ensureRun(runId, { name: options.runName || options.run_name, skillId: options.skillId });
      }
      return;
    }

    const workspaceDir = options.workspaceDir || process.cwd();
    const scopeDir = options.skillId ? path.join(workspaceDir, '.reactive', 'skills', options.skillId) : path.join(workspaceDir, '.reactive');
    this.runDir = options.skillId ? path.join(scopeDir, 'runs', runId) : path.join(scopeDir, runId);
    const runDirExisted = fs.existsSync(this.runDir);
    this.storagePath = options.storagePath
      || (options.sqlitePath ? `${options.sqlitePath}.jsonl` : path.join(scopeDir, 'events.jsonl'));
    this.sqlitePath = options.enableSqlite || options.sqlitePath
      ? options.sqlitePath || path.join(scopeDir, 'events.db')
      : null;
    try {
      // Open and migrate the ledger before creating the run directory, so a store that cannot be opened
      // leaves no run behind.
      if (this.sqlitePath) {
        try {
          this.sqliteDriver = new SQLiteStorageDriver(this.sqlitePath, {
            runId,
            skillId: options.skillId,
            readOnly: this.readOnly,
          });
        } catch (error) {
          // A busy ledger is another process at work, not damage: moving it aside would split the ledger.
          throw isBusyError(error) ? error : new EventStoreOpenError(this.sqlitePath, error);
        }
        this.sqliteDriver.ensureRun(runId, { name: options.runName || options.run_name, skillId: options.skillId, parentRunId: options.parentRunId || options.parent_run_id });
        if (options.skillId) this.importLegacyRunStores(scopeDir, options.skillId);
      }
      if (!this.readOnly) {
        fs.mkdirSync(path.join(this.runDir, 'artifacts'), { recursive: true });
        fs.mkdirSync(path.join(this.runDir, 'logs'), { recursive: true });
      }
      if (options.acquireLock) this.acquireRunLock(this.runDir);
      this.initializeStorage();
    } catch (error) {
      // Only release a lock this instance took: on contention lockPath names the other holder's file.
      if (this.lockFd !== null) this.releaseRunLock();
      this.sqliteDriver?.close();
      this.sqliteDriver = null;
      if (!runDirExisted) fs.rmSync(this.runDir, { recursive: true, force: true });
      throw error;
    }
  }

  private acquireRunLock(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    this.lockPath = path.join(dir, '.lock');
    try {
      this.lockFd = fs.openSync(this.lockPath, 'wx');
      fs.writeSync(this.lockFd, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    } catch (error: any) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const data = JSON.parse(fs.readFileSync(this.lockPath, 'utf8'));
        if (data.pid) {
          try {
            process.kill(data.pid, 0);
            const lockError: any = new Error(`JOB_LOCKED: Job directory is currently locked by PID ${data.pid}`);
            lockError.code = 'JOB_LOCKED';
            throw lockError;
          } catch (killError: any) {
            if (killError.code !== 'ESRCH') throw killError;
            fs.unlinkSync(this.lockPath);
            this.lockFd = fs.openSync(this.lockPath, 'wx');
            fs.writeSync(this.lockFd, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
          }
        }
      } catch (readError: any) {
        if (readError.code === 'JOB_LOCKED') throw readError;
        const lockError: any = new Error('JOB_LOCKED: Run directory is currently locked');
        lockError.code = 'JOB_LOCKED';
        throw lockError;
      }
    }
  }

  private releaseRunLock(): void {
    if (this.lockFd !== null) {
      try { fs.closeSync(this.lockFd); } catch { /* ignore */ }
      this.lockFd = null;
    }
    if (this.lockPath && fs.existsSync(this.lockPath)) {
      try { fs.unlinkSync(this.lockPath); } catch { /* ignore */ }
    }
    this.lockPath = null;
  }

  /**
   * Load bounded recent state and verify the skill-wide mirror before normal execution.
   * # Performance & Risk Budget
   * - Tier: P2 (< 100ms); uncertain or legacy mirrors use P3 repair
   * - Complexity: O(bytes + c + r) certified open, r = bounded recent events; O(N) legacy repair
   * - Cyclomatic Complexity (CC): target <= 15
   * - Branch Coverage: target >= 70%
   * - CRAP Score: target <= 25.0
   */
  private initializeStorage(): void {
    if (this.sqliteDriver) {
      if (!this.explicitRunId && this.sqliteDriver.getEventCount(this.eventContext.run_id) === 0) {
        const runIds = this.sqliteDriver.getRunIds();
        if (runIds.length === 1) {
          this.eventContext.run_id = runIds[0];
          this.eventContext.runId = runIds[0];
        }
      }
      const latest = this.sqliteDriver.getLatestSequence(this.eventContext.run_id);
      const boundary = this.readOnly ? null : this.sqliteDriver.getLedgerBoundary();
      if (latest > 0 || (boundary && boundary.ledgerSeq > 0)) {
        this.seqCounter = latest;
        this.events = this.sqliteDriver.getRecentEvents(this.maxInMemoryEvents, this.eventContext.run_id);
        if (!this.readOnly) this.verifyJsonlOnOpen();
        return;
      }
      if (this.readOnly) return;
    }
    if (!this.storagePath || !fs.existsSync(this.storagePath)) {
      if (this.sqliteDriver && !this.readOnly) this.verifyJsonlOnOpen();
      return;
    }
    const fileEvents = this.readAllJsonlEvents();
    if (this.sqliteDriver && fileEvents.length > 0) {
      const runIds = [...new Set(fileEvents.map(event => event.run_id).filter((value): value is string => Boolean(value)))];
      if (!this.explicitRunId && runIds.length === 1 && this.sqliteDriver.getEventCount(this.eventContext.run_id) === 0) {
        this.eventContext.run_id = runIds[0];
        this.eventContext.runId = runIds[0];
      }
      const normalized = fileEvents.map(event => event.run_id ? event : { ...event, run_id: this.eventContext.run_id, skill_id: event.skill_id || this.eventContext.skill_id });
      this.sqliteDriver.rebuildEvents(this.deduplicateById(normalized));
      this.seqCounter = this.sqliteDriver.getLatestSequence(this.eventContext.run_id);
      this.events = this.sqliteDriver.getRecentEvents(this.maxInMemoryEvents, this.eventContext.run_id);
      this.syncJsonlFromSqlite();
      return;
    }
    this.events = fileEvents.slice(-this.maxInMemoryEvents);
    this.seqCounter = this.events.reduce((max, event) => Math.max(max, event.seq), 0);
    if (this.sqliteDriver) this.verifyJsonlOnOpen();
  }

  /**
   * Import legacy run stores before initializeStorage verifies the combined canonical mirror.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(legacy bytes + k log N) imported events
   * - Cyclomatic Complexity (CC): target <= 20
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private importLegacyRunStores(scopeDir: string, skillId: string): void {
    if (!this.sqliteDriver || this.readOnly) return;
    const legacyJobsDir = path.join(scopeDir, 'jobs');
    if (!fs.existsSync(legacyJobsDir)) return;
    const mappingPath = path.join(scopeDir, '.legacy-run-migrations.json');
    let mapping: Record<string, string> = {};
    if (fs.existsSync(mappingPath)) {
      try { mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8')); } catch { mapping = {}; }
    }
    let mappingChanged = false;
    for (const entry of fs.readdirSync(legacyJobsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const legacyId = entry.name;
      const legacyDir = path.join(legacyJobsDir, legacyId);
      const runId = mapping[legacyId] || createSortableId();
      if (!mapping[legacyId]) {
        mapping[legacyId] = runId;
        mappingChanged = true;
      }
      this.sqliteDriver.ensureRun(runId, { skillId });
      let events = this.readLegacyJsonl(path.join(legacyDir, 'events.jsonl'), runId, skillId);
      if (events.length === 0 && fs.existsSync(path.join(legacyDir, 'events.db'))) {
        events = this.readLegacyDb(path.join(legacyDir, 'events.db'), runId, skillId);
      }
      if (events.length > 0) this.sqliteDriver.importEvents(events);

      const targetDir = path.join(scopeDir, 'runs', runId);
      fs.mkdirSync(path.join(targetDir, 'artifacts'), { recursive: true });
      fs.mkdirSync(path.join(targetDir, 'logs'), { recursive: true });
      for (const lane of ['artifacts', 'logs']) {
        const sourceLane = path.join(legacyDir, lane);
        const targetLane = path.join(targetDir, lane);
        if (fs.existsSync(sourceLane)) {
          fs.cpSync(sourceLane, targetLane, { recursive: true, force: false, errorOnExist: false });
        }
      }
      const legacyMetadataPath = path.join(legacyDir, 'job.json');
      const targetMetadataPath = path.join(targetDir, 'job.json');
      if (!fs.existsSync(targetMetadataPath)) {
        let metadata: any = {
          id: runId,
          runId,
          name: legacyId,
          skillId,
          status: 'active',
          currentState: 'INIT',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        if (fs.existsSync(legacyMetadataPath)) {
          try { metadata = { ...metadata, ...JSON.parse(fs.readFileSync(legacyMetadataPath, 'utf8')), id: runId, runId }; } catch { /* use fallback */ }
        }
        fs.writeFileSync(targetMetadataPath, JSON.stringify(metadata, null, 2), 'utf8');
      }
    }
    if (mappingChanged) fs.writeFileSync(mappingPath, JSON.stringify(mapping, null, 2), 'utf8');
  }

  private readLegacyJsonl(filePath: string, runId: string, skillId: string): SignalEvent[] {
    if (!fs.existsSync(filePath)) return [];
    const events: SignalEvent[] = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split('\n').filter(line => line.trim())) {
      try {
        const event = JSON.parse(line) as SignalEvent;
        events.push({ ...event, run_id: runId, skill_id: event.skill_id || skillId });
      } catch { /* skip malformed legacy lines */ }
    }
    return this.deduplicateById(events);
  }

  private readLegacyDb(filePath: string, runId: string, skillId: string): SignalEvent[] {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(filePath, { readOnly: true } as any);
      const rows = db.prepare('SELECT * FROM events ORDER BY seq ASC').all() as any[];
      return rows.map(row => ({
        id: row.id,
        seq: Number(row.seq),
        ledger_seq: row.ledger_seq ? Number(row.ledger_seq) : undefined,
        timestamp: row.timestamp,
        type: row.type,
        state: row.state || undefined,
        source: row.source || undefined,
        event_id: row.event_id || row.id,
        occurred_at: row.occurred_at || row.timestamp,
        event_type: row.event_type || row.type,
        causation_id: row.causation_id || undefined,
        correlation_id: row.correlation_id || undefined,
        request_id: row.request_id || undefined,
        trace_parent: row.trace_parent || undefined,
        skill_id: row.skill_id || skillId,
        run_id: runId,
        parent_run_id: row.parent_run_id || undefined,
        schema_version: row.schema_version || undefined,
        payload: JSON.parse(row.payload),
      }));
    } catch {
      return [];
    } finally {
      try { db?.close(); } catch { /* best effort */ }
    }
  }

  private readAllJsonlEvents(): SignalEvent[] {
    if (!this.storagePath) return [];
    const events: SignalEvent[] = [];
    for (const jsonlPath of this.getJsonlPaths()) {
      if (!fs.existsSync(jsonlPath)) continue;
      const lines = fs.readFileSync(jsonlPath, 'utf8').split('\n').filter(line => line.trim());
      for (const line of lines) {
        try { events.push(JSON.parse(line) as SignalEvent); } catch { /* skip incomplete or malformed line */ }
      }
    }
    return events;
  }

  private deduplicateById(events: SignalEvent[]): SignalEvent[] {
    const byId = new Map<string, SignalEvent>();
    for (const event of events) {
      const existing = byId.get(event.id);
      if (!existing || event.seq > existing.seq || (event.seq === existing.seq && (event.ledger_seq || 0) > (existing.ledger_seq || 0))) byId.set(event.id, event);
    }
    return [...byId.values()].sort((a, b) => (a.ledger_seq || a.seq) - (b.ledger_seq || b.seq));
  }

  private getJsonlPaths(): string[] {
    if (!this.storagePath) return [];
    const dir = path.dirname(this.storagePath);
    if (!fs.existsSync(dir)) return [];
    const baseName = path.basename(this.storagePath).replace(/\.jsonl$/, '');
    const archived = fs.readdirSync(dir).filter(name => new RegExp(`^${baseName}-\\d{6}\\.jsonl$`).test(name)).sort().map(name => path.join(dir, name));
    return [...archived, ...(fs.existsSync(this.storagePath) ? [this.storagePath] : [])];
  }

  /**
   * Rotate the active segment and carry its existing chunk certificate to its new name.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(s) segment inventory, no historical byte reads
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  private rotateJsonlIfNeeded(nextLineBytes: number): void {
    if (!this.storagePath || !fs.existsSync(this.storagePath)) return;
    const currentBytes = fs.statSync(this.storagePath).size;
    if (currentBytes === 0 || currentBytes + nextLineBytes <= this.maxJsonlBytes) return;
    const dir = path.dirname(this.storagePath);
    const baseName = path.basename(this.storagePath).replace(/\.jsonl$/, '');
    let segment = 1;
    let archivePath = path.join(dir, `${baseName}-${String(segment).padStart(6, '0')}.jsonl`);
    while (fs.existsSync(archivePath)) {
      segment += 1;
      archivePath = path.join(dir, `${baseName}-${String(segment).padStart(6, '0')}.jsonl`);
    }
    fs.renameSync(this.storagePath, archivePath);
    const segmentCheckpoint = this.mirrorCheckpoint?.segments.find(segment => segment.name === path.basename(this.storagePath!));
    if (segmentCheckpoint) segmentCheckpoint.name = path.basename(archivePath);
  }

  /**
   * Run a mirror operation under the cross-process projection lock; only a dead owner's lock is stolen.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms) uncontended; bounded 40 x 10ms wait under contention
   * - Complexity: O(attempts)
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  private withJsonlProjectionLock<T>(operation: () => T): T {
    if (!this.storagePath) return operation();
    const lockPath = `${this.storagePath}.lock`;
    let fd: number | null = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        fd = fs.openSync(lockPath, 'wx');
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
        break;
      } catch (error: any) {
        if (error.code !== 'EEXIST') throw error;
        try {
          const owner = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          process.kill(owner.pid, 0);
        } catch (ownerError: any) {
          // An unparseable lock is a holder between open and write, not a dead owner; stealing it admits two writers.
          if (ownerError.code === 'ESRCH' || ownerError.code === 'ENOENT') {
            try { fs.unlinkSync(lockPath); } catch { /* another repairer may have removed it */ }
            continue;
          }
        }
        pauseSync(10);
      }
    }
    if (fd === null) throw new Error('JSONL projection lock timeout');
    try {
      return operation();
    } finally {
      try { fs.closeSync(fd); } catch { /* best effort */ }
      try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
    }
  }

  /**
   * Rewrite and certify a mirror under the shared projection lock.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N + bytes) across all runs
   * - Cyclomatic Complexity (CC): target <= 2
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private rewriteJsonlFromSqlite(): number {
    if (!this.sqliteDriver || !this.storagePath) return 0;
    return this.withJsonlProjectionLock(() => {
      const boundary = this.sqliteDriver!.getLedgerBoundary();
      const written = this.rewriteJsonlFromSqliteUnlocked(boundary.ledgerSeq);
      this.certifyJsonlUnlocked(boundary);
      return written;
    });
  }

  /**
   * Rewrite a captured canonical range, removing obsolete rotated segments.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N + bytes) time and memory
   * - Cyclomatic Complexity (CC): target <= 4
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private rewriteJsonlFromSqliteUnlocked(untilLedgerSeq?: number): number {
    const allEvents = this.sqliteDriver!.queryEvents({ allRuns: true, untilLedgerSeq });
    const dir = path.dirname(this.storagePath!);
    fs.mkdirSync(dir, { recursive: true });
    const tempPath = `${this.storagePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, allEvents.map(event => JSON.stringify(event)).join('\n') + (allEvents.length ? '\n' : ''), 'utf8');
    fs.renameSync(tempPath, this.storagePath!);
    for (const archived of this.getJsonlPaths()) {
      if (archived !== this.storagePath) {
        try { fs.unlinkSync(archived); } catch { /* best effort */ }
      }
    }
    return allEvents.length;
  }

  /**
   * Repair the JSONL projection from the canonical SQLite ledger by diffing every event ID.
   *
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms); open and explicit repair paths only, never per append
   * - Complexity: O(N) where N = events across all runs and rotated JSONL segments
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: 100%
   * - CRAP Score: 2.0 (Threshold <= 30.0)
   */
  public syncJsonlFromSqlite(): number {
    if (!this.sqliteDriver || !this.storagePath) return 0;
    try {
      return this.withJsonlProjectionLock(() => this.repairAndCheckpointUnlocked());
    } catch (error) {
      console.warn('EventStore: JSONL projection repair deferred', error);
      return 0;
    }
  }

  /**
   * Full ID diff up to a captured boundary; appends missing rows and rewrites only for a gap below the mirrored max.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N + bytes) time and memory across all runs and segments
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private reconcileJsonlUnlocked(untilLedgerSeq?: number): number {
    const jsonlEvents = this.readAllJsonlEvents();
    const jsonlIds = new Set(jsonlEvents.map(event => event.id));
    const maxMirroredSeq = jsonlEvents.reduce((max, event) => Math.max(max, event.ledger_seq || 0), 0);
    const missing = this.sqliteDriver!.queryEvents({ allRuns: true, untilLedgerSeq }).filter(event => !jsonlIds.has(event.id));
    // Appending a gap row below the mirrored maximum would lower the tail watermark the per-append mirror trusts.
    if (missing.some(event => (event.ledger_seq || 0) < maxMirroredSeq)) { this.rewriteJsonlFromSqliteUnlocked(untilLedgerSeq); return missing.length; }
    return this.appendJsonlLines(missing);
  }

  /**
   * Verify the complete certificate on open before selecting the bounded tail path.
   * # Performance & Risk Budget
   * - Tier: P2 (< 100ms)
   * - Complexity: O(total JSONL bytes + chunk metadata); no historical event decoding on clean opens
   * - Cyclomatic Complexity (CC): 4
   * - Branch Coverage: target >= 70%
   * - CRAP Score: target <= 25.0
   */
  private verifyJsonlOnOpen(): void {
    try {
      this.withJsonlProjectionLock(() => {
        const boundary = this.sqliteDriver!.getLedgerBoundary();
        const checkpoint = loadCheckpoint(`${this.storagePath!}.checkpoint.json`);
        if (!checkpoint || !verifyCheckpoint(checkpoint, this.getJsonlPaths(), boundary)) {
          this.repairAndCheckpointUnlocked(boundary);
        } else if (checkpoint.ledgerSeq < boundary.ledgerSeq) {
          this.extendCheckpointUnlocked(checkpoint, boundary);
        }
      });
    } catch (error) { console.warn('EventStore: JSONL projection repair deferred', error); }
  }

  /**
   * Establish a valid mirror before publishing a fresh skill-wide certificate.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N + bytes) full repair and hashing
   * - Cyclomatic Complexity (CC): 1
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  private repairAndCheckpointUnlocked(boundary = this.sqliteDriver!.getLedgerBoundary()): number {
    const repaired = this.reconcileJsonlUnlocked(boundary.ledgerSeq);
    this.certifyJsonlUnlocked(boundary);
    return repaired;
  }

  /**
   * Publish only the captured generation and boundary; a later committed tail stays uncertified.
   * # Performance & Risk Budget
   * - Tier: P2 (< 100ms); incremental use is P1 (< 25ms)
   * - Complexity: O(new bytes + one chunk + chunk metadata), full repair O(total bytes)
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  private certifyJsonlUnlocked(boundary: LedgerBoundary, previous?: JsonlCheckpoint): void {
    const current = this.sqliteDriver!.getLedgerBoundary();
    if (current.generation !== boundary.generation) throw new Error('Ledger generation changed during repair');
    publishCheckpoint(`${this.storagePath!}.checkpoint.json`, this.getJsonlPaths(), boundary, previous);
  }

  /**
   * Extend a certified mirror with the bounded canonical tail, including rows from other runs.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(k + new bytes + one chunk + chunk metadata), k = new rows
   * - Cyclomatic Complexity (CC): 1
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  private extendCheckpointUnlocked(checkpoint: JsonlCheckpoint, boundary: LedgerBoundary): number {
    this.mirrorCheckpoint = checkpoint;
    try {
      const written = this.appendJsonlLines(this.sqliteDriver!.queryEvents({ allRuns: true, sinceLedgerSeq: checkpoint.ledgerSeq, untilLedgerSeq: boundary.ledgerSeq }));
      this.certifyJsonlUnlocked(boundary, checkpoint);
      return written;
    } finally { this.mirrorCheckpoint = undefined; }
  }

  private appendJsonlLines(events: SignalEvent[]): number {
    if (events.length === 0) return 0;
    fs.mkdirSync(path.dirname(this.storagePath!), { recursive: true });
    // Close an interrupted write's partial line so the first appended event stays parseable.
    if (!this.jsonlEndsWithNewline()) fs.appendFileSync(this.storagePath!, '\n', 'utf8');
    for (const event of events) {
      const line = `${JSON.stringify(event)}\n`;
      this.rotateJsonlIfNeeded(Buffer.byteLength(line, 'utf8'));
      fs.appendFileSync(this.storagePath!, line, 'utf8');
    }
    return events.length;
  }

  /**
   * True when the JSONL mirror is missing, empty or ends in a newline.
   *
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(1); reads only the last byte
   * - Cyclomatic Complexity (CC): 3
   * - Branch Coverage: 100%
   * - CRAP Score: 3.0 (Threshold <= 15.0)
   */
  private jsonlEndsWithNewline(): boolean {
    let fd: number;
    try { fd = fs.openSync(this.storagePath!, 'r'); } catch { return true; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size === 0) return true;
      const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, size - 1);
      return last[0] === 0x0a;
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Mirror rows newer than the shared checkpoint. Inventory changes trigger full repair; unchanged
   * historical digests are retained, and open verifies every byte to catch external edits.
   * A failed mirror leaves the prior checkpoint for recovery by the next open or append.
   *
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(k + new bytes + 64 KiB + c), k = new rows, c = certificate chunk metadata
   * - Cyclomatic Complexity (CC): target <= 12
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <= 15.0
   */
  private mirrorNewEventsToJsonl(): number {
    if (!this.sqliteDriver || !this.storagePath) return 0;
    try {
      return this.withJsonlProjectionLock(() => {
        const boundary = this.sqliteDriver!.getLedgerBoundary();
        const checkpoint = loadCheckpoint(`${this.storagePath!}.checkpoint.json`);
        const paths = this.getJsonlPaths();
        // Stats here only protect incremental certificate extension. Open still hashes every byte.
        const inventoryMatches = checkpoint && paths.length === checkpoint.segments.length && paths.every((file, index) =>
          path.basename(file) === checkpoint.segments[index].name && fs.statSync(file).size === checkpoint.segments[index].length);
        if (!checkpoint || !inventoryMatches || checkpoint.generation !== boundary.generation || checkpoint.schema !== boundary.schema
          || checkpoint.ledgerSeq > boundary.ledgerSeq) {
          return this.repairAndCheckpointUnlocked(boundary);
        }
        return this.extendCheckpointUnlocked(checkpoint, boundary);
      });
    } catch (error) {
      console.warn('EventStore: JSONL projection repair deferred', error);
      return 0;
    }
  }

  /** Compatibility name retained for callers that repair the JSONL mirror. */
  public syncJsonlToSqlite(): number { return this.syncJsonlFromSqlite(); }

  /**
   * Explicit legacy import path. Rebuild invalidates the generation; full repair certifies the new one.
   * # Performance & Risk Budget
   * - Tier: P3 (< 2000ms)
   * - Complexity: O(N log N + bytes) in imported events and mirror bytes
   * - Cyclomatic Complexity (CC): 4
   * - Branch Coverage: target >= 60%
   * - CRAP Score: target <= 30.0
   */
  public rebuildFromJsonl(): number {
    if (!this.sqliteDriver) throw new Error('rebuildFromJsonl requires a SQLite driver to be enabled');
    if (!this.storagePath) throw new Error('rebuildFromJsonl requires a storagePath (JSONL audit log)');
    const normalized = this.readAllJsonlEvents().map(event => event.run_id ? event : { ...event, run_id: this.eventContext.run_id, skill_id: event.skill_id || this.eventContext.skill_id });
    const events = this.deduplicateById(normalized);
    this.sqliteDriver.rebuildEvents(events);
    this.events = this.sqliteDriver.getRecentEvents(this.maxInMemoryEvents, this.eventContext.run_id);
    this.seqCounter = this.sqliteDriver.getLatestSequence(this.eventContext.run_id);
    this.syncJsonlFromSqlite();
    return events.length;
  }

  /**
   * Append one event: SQLite is canonical, then the JSONL mirror is extended incrementally.
   *
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(1) SQLite insert plus O(k + new bytes + 64 KiB + c) mirror; k = new rows, c = chunk metadata
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public append<T = Record<string, any>>(
    type: string,
    payload: T,
    metadata: {
      id?: string;
      source?: string;
      causationId?: string;
      correlationId?: string;
      requestId?: string;
      idempotencyKey?: string;
      /** Storage-only anchor for promoting a recovered delivery in the append transaction. */
      deliveryViewSeq?: number;
      traceParent?: string;
      parentRunId?: string;
      skillId?: string;
      runId?: string;
      state?: string;
    } = {},
  ): SignalEvent<T> {
    const event: SignalEvent<T> = {
      id: metadata.id || createSortableId(), seq: 0, timestamp: new Date().toISOString(), type, payload,
      source: metadata.source, causationId: metadata.causationId, state: metadata.state,
      event_id: '', occurred_at: new Date().toISOString(), event_type: type,
      causation_id: metadata.causationId,
      correlation_id: metadata.correlationId || this.eventContext.correlation_id,
      request_id: metadata.requestId || this.eventContext.request_id,
      idempotency_key: metadata.idempotencyKey,
      trace_parent: metadata.traceParent || this.eventContext.trace_parent,
      skill_id: metadata.skillId || this.eventContext.skill_id,
      run_id: metadata.runId || this.eventContext.run_id,
      parent_run_id: metadata.parentRunId || this.eventContext.parent_run_id,
      schema_version: this.eventContext.schema_version,
    };
    event.event_id = event.id;

    let persisted = event as SignalEvent<T>;
    if (this.sqliteDriver) {
      try { persisted = this.sqliteDriver.appendEvent(event as SignalEvent, metadata.deliveryViewSeq) as SignalEvent<T>; }
      catch (error) { throw new Error('Event persistence failed: SQLite write did not complete.', { cause: error as Error }); }
      // A gap before our own append means another process wrote to this run in between.
      if (persisted.id === event.id && persisted.seq > this.seqCounter + 1) this.externalAppendSeen = true;
      this.seqCounter = Math.max(this.seqCounter, persisted.seq);
      if (persisted.id !== event.id) {
        this.mirrorNewEventsToJsonl();
        return persisted as SignalEvent<T>;
      }
      this.mirrorNewEventsToJsonl();
    } else {
      this.seqCounter += 1;
      persisted.seq = this.seqCounter;
      if (this.storagePath) {
        try {
          const line = `${JSON.stringify(persisted)}\n`;
          fs.mkdirSync(path.dirname(this.storagePath), { recursive: true });
          this.rotateJsonlIfNeeded(Buffer.byteLength(line, 'utf8'));
          fs.appendFileSync(this.storagePath, line, 'utf8');
        } catch (error) { throw new Error('Event persistence failed: JSONL write did not complete.', { cause: error as Error }); }
      }
    }
    if (metadata.deliveryViewSeq !== undefined) {
      const recovered = this.recoveredDeliveries.get(metadata.deliveryViewSeq);
      if (recovered && recovered.deliveryKey === metadata.idempotencyKey) recovered.absorbed = true;
    }
    this.events.push(persisted as SignalEvent);
    if (this.events.length > this.maxInMemoryEvents) this.events.shift();
    for (const listener of this.listeners) {
      try { listener(persisted as SignalEvent); } catch (error) { console.error('Error in event store listener:', error); }
    }
    return persisted as SignalEvent<T>;
  }

  /**
   * Record local delivery metadata independently of the execution stream and run version.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log D + log N + w) SQLite; O(n) retained events without SQLite
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public recordRecoveredDelivery(viewSeq: number, deliveryKey: string): void {
    if (this.readOnly) throw new Error('Cannot record a delivery in a read-only event store.');
    if (this.sqliteDriver) return this.sqliteDriver.recordRecoveredDelivery(viewSeq, deliveryKey, this.eventContext.run_id);
    if (this.recoveredDeliveries.has(viewSeq)) return;
    if (this.events.some(e => e.seq > viewSeq && (e.type === 'AGENT_TURN_STARTED' || e.type === 'STATE_VIEW_REFETCHED'))) return;
    this.recoveredDeliveries.set(viewSeq, { deliveryKey, absorbed: false });
  }

  /**
   * Resolve one supplemental view credit; an original delivery absorbs it by key.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log D) SQLite; O(1) in memory
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public getRecoveredDelivery(viewSeq: number): string | undefined {
    if (this.sqliteDriver) return this.sqliteDriver.getRecoveredDelivery(viewSeq, this.eventContext.run_id);
    const recovered = this.recoveredDeliveries.get(viewSeq);
    return recovered && !recovered.absorbed ? recovered.deliveryKey : undefined;
  }

  /**
   * Include bounded supplemental credits in strict accounting, independently of snapshots.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log N + log D + d) SQLite, d candidates until limit unabsorbed; O(n + D) in memory
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public countRecoveredDeliveries(limit: number): number {
    if (this.sqliteDriver) return this.sqliteDriver.countRecoveredDeliveries(limit, this.eventContext.run_id);
    const boundary = [...this.events].reverse().find(e => e.type === 'SIGNAL_EMITTED' || e.type === 'STATE_TRANSITION')?.seq ?? 0;
    let count = 0;
    for (const [seq] of this.recoveredDeliveries) {
      if (seq >= boundary && this.getRecoveredDelivery(seq)) count++;
      if (count >= limit) break;
    }
    return count;
  }

  public subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getAll(): SignalEvent[] { return this.sqliteDriver ? this.sqliteDriver.queryEvents({ runId: this.eventContext.run_id }) : [...this.events]; }
  public getSince(seq: number): SignalEvent[] { return this.sqliteDriver ? this.sqliteDriver.queryEvents({ sinceSeq: seq, runId: this.eventContext.run_id }) : this.events.filter(event => event.seq > seq); }
  public getLatestSequence(): number { return this.sqliteDriver ? this.sqliteDriver.getLatestSequence(this.eventContext.run_id) : (this.events.at(-1)?.seq || 0); }
  public getEventCount(): number { return this.sqliteDriver ? this.sqliteDriver.getEventCount(this.eventContext.run_id) : this.events.length; }
  public getLatestEvent(): SignalEvent | null { return this.sqliteDriver ? this.sqliteDriver.getLatestEvent(this.eventContext.run_id) : (this.events.at(-1) || null); }
  public getEventContext(): EventContext { return { ...this.eventContext }; }

  /**
   * Selected-run evidence port; lazy construction keeps legacy inline replay registry-free.
   *
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(directory depth)
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public getEvidenceStore(): EvidenceStore {
    const runId = this.eventContext.run_id!;
    if (!this.evidenceStore) {
      if (!this.runDir) throw new Error('In-memory event stores require an injected EvidenceStore to resolve references.');
      this.evidenceStore = new LocalEvidenceStore({
        workspaceDir: this.evidenceWorkspace,
        artifactsDir: path.join(path.dirname(this.runDir), runId, 'artifacts'),
        runId,
        readOnly: this.readOnly,
      });
    }
    if (this.evidenceStore.runId !== runId) throw new Error('EvidenceStore belongs to another run.');
    return this.evidenceStore;
  }

  /**
   * Portable canonical events/snapshot plus the evidence their committed references use; never exports an unchecked reference alone.
   * Damaged registrations no committed event or snapshot references are reported in `evidence.skipped`, not bundled.
   * Without declarations, references cannot be identified, so every registration is bundled and any damage fails the export.
   *
   * # Performance & Risk Budget
   * - Tier: P3 (<2000ms target)
   * - Complexity: O(events + registered evidence bytes)
   * - Cyclomatic Complexity (CC): target <=20
   * - Branch Coverage: target >=60%
   * - CRAP Score: target <=30
   */
  public exportRun(declarations?: EvidenceDeclarations): { events: SignalEvent[]; snapshot: ReturnType<EventStore['getLatestSnapshot']>; evidence: EvidenceBundle; evidence_fields?: EvidenceDeclarations } {
    const version = this.getRunVersion();
    const events = this.getAll();
    const snapshot = this.getLatestSnapshot();
    const referenced: EvidenceReceipt[] = [];
    const resolver = new EvidenceResolver(declarations, () => this.getEvidenceStore(), receipt => referenced.push(receipt));
    resolver.resolveEvents(events);
    if (snapshot) resolver.resolveContext(snapshot.context);
    const evidence = this.runDir || this.evidenceStore ? this.getEvidenceStore().exportBundle(declarations ? referenced : undefined)
      : { version: 'rsa-evidence-bundle/v1' as const, run_id: this.eventContext.run_id!, entries: [] };
    this.assertRunVersion(version);
    return { events, snapshot, evidence, ...(declarations ? { evidence_fields: declarations } : {}) };
  }
  /** True when another process appended to this run after this store loaded or last appended. */
  public hasExternalAppends(): boolean { return this.externalAppendSeen || (this.sqliteDriver !== null && this.getLatestSequence() > this.seqCounter); }
  public getRunVersion(): number { return this.sqliteDriver?.getRunVersion(this.eventContext.run_id || 'default') || this.getLatestSequence(); }
  public assertRunVersion(version: number): void { this.sqliteDriver?.assertRunVersion(this.eventContext.run_id || 'default', version); }
  public getEventByIdempotencyKey(key: string): SignalEvent | null { return this.sqliteDriver?.getEventByIdempotencyKey(key, this.eventContext.run_id) || null; }

  public saveProjectionWatermark(name: string, eventSeq: number, projectionVersion: string): void {
    const watermark = { eventSeq, projectionVersion };
    this.projectionWatermarks.set(name, watermark);
    this.sqliteDriver?.saveProjectionWatermark(name, eventSeq, projectionVersion, this.eventContext.run_id);
  }

  public getProjectionWatermark(name: string): { eventSeq: number; projectionVersion: string } | null {
    return this.sqliteDriver?.getProjectionWatermark(name, this.eventContext.run_id) || this.projectionWatermarks.get(name) || null;
  }

  public saveSnapshot(seq: number, state: string, context: Record<string, any>): void {
    this.latestSnapshot = { seq, state, context: { ...context } };
    this.sqliteDriver?.saveSnapshot(seq, state, context, this.eventContext.run_id);
  }

  public getLatestSnapshot(): { seq: number; state: string; context: Record<string, any> } | null {
    return this.sqliteDriver?.getLatestSnapshot(this.eventContext.run_id) || (this.latestSnapshot ? { ...this.latestSnapshot, context: { ...this.latestSnapshot.context } } : null);
  }

  public query(filter: EventQueryOptions = {}): SignalEvent[] {
    if (this.sqliteDriver) return this.sqliteDriver.queryEvents({ ...filter, runId: filter.runId || this.eventContext.run_id });
    const filtered = this.events.filter(event => {
      if (filter.type && event.type !== filter.type) return false;
      if (filter.state && event.state !== filter.state) return false;
      if (filter.causationId && event.causationId !== filter.causationId) return false;
      if (filter.sinceSeq !== undefined && event.seq <= filter.sinceSeq) return false;
      if (filter.runId && event.run_id !== filter.runId) return false;
      return true;
    });
    return filter.limit ? filtered.slice(0, filter.limit) : filtered;
  }

  public close(): void { this.releaseRunLock(); this.sqliteDriver?.close(); }
  public getSqliteDriver(): SQLiteStorageDriver | null { return this.sqliteDriver; }

  /**
   * Clear selected-run execution and local delivery metadata together.
   * # Performance & Risk Budget
   * - Tier: P3 (<2000ms target)
   * - Complexity: O(n + D) deleted run rows/credits plus existing skill-ledger mirror rewrite
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=60%
   * - CRAP Score: target <=30
   */
  public clear(): void {
    this.events = [];
    this.seqCounter = 0;
    this.projectionWatermarks.clear();
    this.recoveredDeliveries.clear();
    this.latestSnapshot = null;
    if (this.sqliteDriver) {
      this.sqliteDriver.clear();
      this.rewriteJsonlFromSqlite();
    } else if (this.storagePath) {
      for (const jsonlPath of this.getJsonlPaths()) {
        try { fs.unlinkSync(jsonlPath); } catch { /* best effort */ }
      }
    }
  }
}
