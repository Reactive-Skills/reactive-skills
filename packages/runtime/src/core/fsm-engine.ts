import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import Handlebars from 'handlebars';
import {
  SkillManifest,
  SkillManifestSchema,
  StateDefinition,
  TransitionDefinition,
  SignalEvent,
  PromptSlice,
  ExecutionMetrics,
  EventContext,
  ChildRunSummary,
  DecisionRecord,
  StateVisitRecord,
  ContextDelta,
  StateModelDefinition,
  JudgmentDefinition,
} from './types.js';
import { judgmentInputIdentity } from './judgment-input.js';
import { EventStore, createSortableId } from './event-store.js';
import { evaluatePayloadGuard } from './payload-guard.js';
import { payloadRequirements } from './payload-contract.js';
import { readSelfReportGrant, type SelfReportGrant } from './approval-grants.js';
import { LegacySkillAdapter } from './legacy-adapter.js';
import { ProjectionEngine } from './projection-engine.js';
import { JobManager, isJobTerminal } from './job-manager.js';
import { EvidenceResolver } from './evidence-resolver.js';
import { contextChangesSince, type LedgerContextChanges } from './context-ledger.js';
import {
  decideRuntimeOutcome,
  foldRuntimeActionWindow,
  runtimeActionRecord,
  RUNTIME_ACTION_COMPLETED,
  RUNTIME_ACTION_SOURCE,
  RUNTIME_ACTION_STARTED,
  type RuntimeActionObservation,
  type RuntimeActionSummary,
} from './runtime-actions.js';
import { LocalRuntimeActionExecutor, type RuntimeActionExecutor } from './runtime-action-executor.js';
import {
  contextWriteRefusal,
  hasContextWritePolicy,
  readonlyKeysIn,
  signalWrittenKeys,
  undeclaredWrites,
  withoutReadonlyKeys,
} from './context-write-policy.js';
import { writeDeliveryReceipt } from './delivery-receipt.js';

export interface FSMEngineOptions {
  skillDir: string;
  workspaceDir?: string;
  eventStore?: EventStore;
  eventContext?: EventContext;
  jobId?: string;
  runId?: string;
  jobName?: string;
  setActive?: boolean;
  parentRunId?: string;
  initialContext?: Record<string, any>;
  /** Context handed down by an invoking skill; read-only keys of this skill are dropped from it. */
  parentContext?: Record<string, any>;
  autoRehydrate?: boolean;
  autoRotateTerminal?: boolean;
  perfThresholds?: {
    maxSliceDurationMs?: number;
    maxTransitionDurationMs?: number;
  };
  /** Port that runs `runtime_action` states; defaults to the local, shell-free adapter. */
  runtimeActionExecutor?: RuntimeActionExecutor;
  /** Set by transports that hand views to an agent (AXI, MCP); each slice then leaves a delivery receipt for host guards. */
  deliveryTransport?: 'axi' | 'mcp';
}

/** Maximum lifecycle-signal drain steps per top-level handleSignal call.
 *  Prevents cyclic on_enter/on_exit emissions from overflowing the call stack (REL-02). */
const MAX_QUEUE_DRAIN_DEPTH = 50;
const VIEW_BOOKKEEPING_EVENTS = new Set(['PERF_DEGRADATION', 'PROJECTION_FAILED', 'MCP_CONTINUATION_RECORDED', 'JOB_PARKED', 'ARTIFACTS_SEALED']);
const signalSerialByRun = new Map<string, Promise<void>>();

type SignalHandlingResult = {
  transitioned: boolean;
  previousState: string;
  newState: string;
  event: SignalEvent;
  handledAtDepth?: number;
  deliverablesWritten: string[];
  metrics?: ExecutionMetrics;
  /** Error from the last guard or judgment that refused the signal, when it reported one. */
  refusalReason?: string;
  /** Set when a person (ADR 0012) or the agent's own payload (ADR 0011) decided the judgment. */
  judgmentBasis?: 'self_reported' | 'human';
  /** Shown with every self-reported decision so the operator and the agent can see it (ADR 0012). */
  warning?: string;
  /** Set when an existing keyed submission answered this call instead of a new evaluation. */
  replayed?: true;
  /** Runtime-executed states this call ran (experimental); newState is the first model-visible state after them. */
  runtimeActions?: RuntimeActionSummary[];
};

/** A gate no adapter could judge, waiting for a person to decide it (ADR 0012). */
export interface PendingApproval {
  id: string;
  state: string;
  signal: string;
  target: string;
  criterion: string;
  judgmentType: string;
  payload: Record<string, any>;
  reason?: string;
  requestedAt: string;
  judgmentIdentity?: string;
}

const SELF_REPORT_WARNING = "Decided from the agent's own report because self-reported decisions are enabled for this workspace; reactive-skills-axi approve --revoke-self-reported turns them off.";

/**
 * Recover the last refused signal since the most recent committed-state snapshot.
 * A later signal or transition supersedes an earlier refusal.
 * # Performance & Risk Budget
 * - Tier: P2 (< 100ms for bounded replay deltas)
 * - Complexity: O(r) worst case, already loaded replay events; O(1) extra memory
 * - Cyclomatic Complexity (CC): target <= 8
 * - Branch Coverage: target >= 90%
 * - CRAP Score: target <= 10.0
 */
function lastRefusalInReplay(events: SignalEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === 'SIGNAL_REFUSED') return event.payload.reason;
    if (event.type === 'SIGNAL_EMITTED' || event.type === 'STATE_TRANSITION') return undefined;
  }
  return undefined;
}

export class FSMEngine {
  private skillDir: string;
  private workspaceDir: string;
  /** Constructor options that reopen() can safely reuse for the same run. */
  private readonly reopenOptions: FSMEngineOptions;
  private readonly usesInjectedStore: boolean;
  private manifest: SkillManifest;
  private activeStatePath: string[] = [];
  private context: Record<string, any>;
  private eventStore: EventStore;
  private projectionEngine: ProjectionEngine;
  private evidenceResolver: EvidenceResolver;
  private signalQueue: Array<{ signal: string; payload?: Record<string, any>; metadata?: any }> = [];
  private isProcessingQueue = false;
  private signalQueueDepth = 0;
  private turnsSinceLastSignal: number;
  private inBypassState: boolean;
  private readonly strictExecution: boolean;
  private jobId?: string;
  private jobName?: string;
  private parentRunId?: string;
  private isActiveJob: boolean;
  private jobManager: JobManager;
  private templateCache = new Map<string, HandlebarsTemplateDelegate>();
  private lastSliceMetrics?: ExecutionMetrics;
  private lastRefusalReason?: string;
  private maxSliceDurationMs = 10;
  private maxTransitionDurationMs = 25;
  private stateVisits: Map<string, StateVisitRecord> = new Map();
  private readonly runtimeActionExecutor: RuntimeActionExecutor;
  /** True only while the engine dispatches a runtime action's outcome signal. */
  private dispatchingRuntimeOutcome = false;
  private readonly deliveryTransport?: 'axi' | 'mcp';

  /**
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target excluding legacy migration)
   * - Complexity: O(replayed events + evidence bytes)
   * - Cyclomatic Complexity (CC): target <=15
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  constructor(options: FSMEngineOptions) {
    this.skillDir = path.resolve(options.skillDir);
    this.workspaceDir = options.workspaceDir || process.cwd();
    this.reopenOptions = { skillDir: this.skillDir, workspaceDir: this.workspaceDir, eventContext: options.eventContext, perfThresholds: options.perfThresholds, runtimeActionExecutor: options.runtimeActionExecutor, deliveryTransport: options.deliveryTransport };
    this.deliveryTransport = options.deliveryTransport;
    this.runtimeActionExecutor = options.runtimeActionExecutor ?? new LocalRuntimeActionExecutor();
    this.usesInjectedStore = Boolean(options.eventStore);
    this.manifest = this.loadManifest();
    this.strictExecution = this.manifest.strict_execution === true;
    const startingReadonly = readonlyKeysIn(this.manifest, Object.keys(options.initialContext || {}));
    if (startingReadonly.length > 0) {
      throw new Error(`Context key(s) ${startingReadonly.join(', ')} of skill '${this.manifest.name}' are read-only and cannot be set when a run starts; they take their values from default_context.`);
    }
    this.turnsSinceLastSignal = 0;
    this.inBypassState = false;
    if (options.perfThresholds?.maxSliceDurationMs !== undefined) {
      this.maxSliceDurationMs = options.perfThresholds.maxSliceDurationMs;
    }
    if (options.perfThresholds?.maxTransitionDurationMs !== undefined) {
      this.maxTransitionDurationMs = options.perfThresholds.maxTransitionDurationMs;
    }

    const effectiveJobId = options.jobId || options.runId || options.eventStore?.getEventContext().run_id;
    this.jobManager = new JobManager(this.workspaceDir);
    this.jobManager.migrateLegacyRuns(this.manifest.name);
    const activeJobReference = this.jobManager.getActiveJobId(this.manifest.name);
    let activeJobId = activeJobReference;

    if (!effectiveJobId && options.autoRotateTerminal === true) {
      const rotation = this.jobManager.rotateIfTerminal(this.manifest.name);
      if (rotation.rotated) {
        activeJobId = rotation.activeJobId;
      }
    }

    activeJobId = this.jobManager.resolveRunId(this.manifest.name, activeJobId) || activeJobId;

    let resolvedJobId = effectiveJobId
      ? (this.jobManager.resolveRunId(this.manifest.name, effectiveJobId) || (/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(effectiveJobId) ? effectiveJobId : createSortableId()))
      : activeJobId;
    if (!effectiveJobId && resolvedJobId === 'default' && !this.jobManager.getJob(this.manifest.name, resolvedJobId)) {
      resolvedJobId = createSortableId();
      activeJobId = resolvedJobId;
    }
    const isActiveJob = resolvedJobId === activeJobId
      || Boolean(effectiveJobId && effectiveJobId === activeJobReference);

    this.jobId = resolvedJobId;
    this.isActiveJob = isActiveJob;

    const existingJob = this.jobManager.getJob(this.manifest.name, this.jobId);
    const requestedParentRunId = options.parentRunId
      || options.eventContext?.parentRunId
      || options.eventContext?.parent_run_id;
    const resolvedParentRunId = requestedParentRunId
      ? (this.jobManager.resolveRunId(this.manifest.name, requestedParentRunId) || requestedParentRunId)
      : existingJob?.parentRunId;

    if (requestedParentRunId && existingJob?.parentRunId && existingJob.parentRunId !== resolvedParentRunId) {
      throw new Error(`Parent run for existing job '${this.jobId}' does not match requested parent '${requestedParentRunId}'.`);
    }

    const inheritedContext = !existingJob && resolvedParentRunId
      ? this.loadParentContext(resolvedParentRunId)
      : {};
    this.parentRunId = resolvedParentRunId;

    // Open the ledger before registering a new job so a store that cannot be opened leaves no job behind.
    this.eventStore = options.eventStore || new EventStore({
      ...options.eventContext,
      skillId: this.manifest.name,
      workspaceDir: this.workspaceDir,
      jobId: this.jobId,
      runId: this.jobId,
      runName: effectiveJobId || undefined,
      parentRunId: resolvedParentRunId,
      parent_run_id: resolvedParentRunId,
      enableSqlite: true,
    });

    if (this.jobId) {
      if (!existingJob) {
        this.jobManager.createJob(this.manifest.name, {
          runId: this.jobId,
          name: options.jobName || effectiveJobId || this.jobId,
          initialState: this.manifest.initial_state,
          setActive: options.setActive ?? this.isActiveJob,
          parentRunId: resolvedParentRunId,
        });
      }
      this.jobName = this.jobManager.getJob(this.manifest.name, this.jobId)?.name;
    }

    // Context inherited from a parent run or an invoking skill never overrides read-only keys (#146).
    this.context = {
      ...(this.manifest.default_context || {}),
      ...withoutReadonlyKeys(this.manifest, inheritedContext),
      ...withoutReadonlyKeys(this.manifest, options.parentContext || {}),
      ...(options.initialContext || {}),
    };
    this.evidenceResolver = new EvidenceResolver(this.manifest.evidence, () => this.eventStore.getEvidenceStore());
    this.evidenceResolver.resolveContext(this.context);
    this.projectionEngine = new ProjectionEngine(
      this.skillDir,
      this.manifest.deliverable_projections || [],
      options.workspaceDir || process.cwd(),
      this.jobName || this.jobId,
      this.isActiveJob,
      this.manifest.evidence
    );

    const autoRehydrate = options.autoRehydrate !== false;
    const latestSnapshot = autoRehydrate ? this.eventStore.getLatestSnapshot() : null;
    const history = autoRehydrate
      ? (latestSnapshot ? this.eventStore.getSince(latestSnapshot.seq) : this.eventStore.getAll())
      : [];

    if (autoRehydrate && (latestSnapshot || history.length > 0)) {
      this.rehydrate(history, latestSnapshot);
      if (this.jobId) {
        this.jobManager.updateJob(this.manifest.name, this.jobId, {
          currentState: this.getCurrentState(),
        });
      }
    } else {
      const initialPath = this.resolveInitialPath([this.manifest.initial_state]);
      this.activeStatePath = [...initialPath];

      this.eventStore.append('SKILL_INITIALIZED', {
        skill: this.manifest.name,
        initial_state: initialPath.join('.'),
        active_path: initialPath,
        context: this.context,
        contextUpdates: this.transitionContextUpdates([], initialPath, {}),
      }, { state: initialPath.join('.') });

      this.enterPath(initialPath, [], 'INITIAL_BOOT');
      this.eventStore.saveSnapshot(this.eventStore.getLatestSequence(), this.getCurrentState(), this.context);
      if (this.jobId) {
        this.jobManager.updateJob(this.manifest.name, this.jobId, {
          currentState: this.getCurrentState(),
        });
      }
    }
  }

  /**
   * Rehydrate state machine state and context from immutable event history, resuming from the latest point-in-time state snapshot if available (PERF-02 / INV-08).
   * Restores refusal metadata from the same replay delta without another ledger query.
   *
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target)
   * - Complexity: O(delta events + context patch bytes + selected evidence bytes)
   * - Cyclomatic Complexity (CC): target <=15
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  private rehydrate(
    events: SignalEvent[],
    snapshot?: { seq: number; state: string; context: Record<string, any> } | null
  ): void {
    const snap = snapshot !== undefined ? snapshot : this.eventStore.getLatestSnapshot();
    let latestPath: string[];
    let eventsToReplay = events;

    if (snap) {
      latestPath = snap.state.split('.');
      this.context = { ...this.context, ...snap.context };
      eventsToReplay = events.filter(e => e.seq > snap.seq);
    } else {
      latestPath = this.resolveInitialPath([this.manifest.initial_state]);
    }

    // Verify retained content, but apply the canonical receipts to context, never materialized values.
    this.evidenceResolver.resolveEvents(eventsToReplay);
    this.activeStatePath = this.replayContext(eventsToReplay, latestPath);
    this.evidenceResolver.resolveContext(this.context);
    this.lastRefusalReason = lastRefusalInReplay(eventsToReplay);
    this.replayExecutionCounters(eventsToReplay, snap?.context);
  }

  /**
   * Apply only accepted signal changes and explicit patches, without dispatching replayed signals.
   *
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target)
   * - Complexity: O(delta events + patch bytes)
   * - Cyclomatic Complexity (CC): target <=15
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  private replayContext(events: SignalEvent[], initialPath: string[]): string[] {
    let latestPath = initialPath;
    const pendingSignals = new Map<string, Record<string, any>>();
    for (const event of events) {
      const payload = event.payload ?? {};
      switch (event.type) {
        case 'SKILL_INITIALIZED':
          if (!payload.active_path) {
            this.updateContext(payload.contextUpdates);
            break;
          }
          latestPath = payload.active_path;
          this.context = { ...this.context, ...payload.context };
          this.updateContext(payload.contextUpdates);
          break;
        case 'STATE_TRANSITION':
          if (payload.to) latestPath = this.replayTransitionContext(event, pendingSignals);
          else this.updateContext(payload.contextUpdates);
          break;
        case 'STATE_ENTRY_HOOK':
          this.updateContext(payload.action?.set_context ?? payload.contextUpdates);
          break;
        case 'SIGNAL_EMITTED':
          // Keep candidates separate until a committed transition accepts them.
          pendingSignals.set(event.id, payload);
          break;
        default:
          this.updateContext(payload.contextUpdates);
      }
    }
    return latestPath;
  }

  /**
   * Commits carry their effective patch independently of later manifest edits. Commits recorded
   * before patches existed replay only their accepted signal; their hook assignments live in snapshots.
   *
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target)
   * - Complexity: O(patch bytes)
   * - Cyclomatic Complexity (CC): target <=15
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  private replayTransitionContext(event: SignalEvent, pendingSignals: Map<string, Record<string, any>>): string[] {
    const causationId = event.causation_id || event.causationId;
    const signal = causationId ? pendingSignals.get(causationId) : undefined;
    this.updateContext(event.payload.contextUpdates ?? { ...this.contextKeyUpdates(signal), ...signal?.contextUpdates });
    if (causationId) pendingSignals.delete(causationId);
    return event.payload.to.split('.');
  }

  /**
   * # Performance & Risk Budget
   * - Tier: P2 (<100ms target)
   * - Complexity: O(delta events)
   * - Cyclomatic Complexity (CC): target <=15
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  private replayExecutionCounters(eventsToReplay: SignalEvent[], snapshotContext?: Record<string, any>): void {
    // Recompute turn counter from event history
    this.turnsSinceLastSignal = 0;
    this.inBypassState = false;
    for (const e of eventsToReplay) {
      if (e.type === 'AGENT_TURN_STARTED') {
        this.turnsSinceLastSignal++;
      } else if (e.type === 'SIGNAL_EMITTED' || e.type === 'STATE_TRANSITION') {
        this.turnsSinceLastSignal = 0;
      }
      if (e.type === 'STATE_TRANSITION' && e.payload?.to === 'BYPASS_DETECTED') {
        this.inBypassState = true;
      }
    }

    // Restore turns_since_last_signal from snapshot context if available
    if (snapshotContext?.turns_since_last_signal !== undefined) {
      this.turnsSinceLastSignal = snapshotContext.turns_since_last_signal;
    }
  }

  private loadManifest(): SkillManifest {
    const yamlPath = path.join(this.skillDir, 'skill.yaml');
    if (!fs.existsSync(yamlPath)) {
      throw new Error(`Reactive skill manifest not found: ${yamlPath}`);
    }

    const raw = fs.readFileSync(yamlPath, 'utf8');
    const parsed = yaml.load(raw) as SkillManifest;
    const validated = SkillManifestSchema.parse(parsed);
    return validated as SkillManifest;
  }

  public getLastRefusalReason(): string | undefined { return this.lastRefusalReason; }

  public getManifest(): SkillManifest {
    return this.manifest;
  }

  public getCurrentState(): string {
    return this.activeStatePath.join('.');
  }

  public getActiveStatePath(): string[] {
    return [...this.activeStatePath];
  }

  public getContext(): Record<string, any> {
    return { ...this.context };
  }

  /**
   * Canonical records plus verified evidence, with manifest declarations applied automatically.
   *
   * # Performance & Risk Budget
   * - Tier: P3 (<2000ms target)
   * - Complexity: O(events + retained evidence bytes)
   * - Cyclomatic Complexity (CC): target <=20
   * - Branch Coverage: target >=60%
   * - CRAP Score: target <=30
   */
  public exportRun(): ReturnType<EventStore['exportRun']> {
    return this.eventStore.exportRun(this.manifest.evidence);
  }

  public updateContext(updates: Record<string, any>): void {
    this.context = { ...this.context, ...updates };
  }

  /**
   * Context values a signal payload asks to record: declared context keys, then explicit updates.
   * # Performance & Risk Budget
   * - Tier: P0 (< 5ms)
   * - Complexity: O(k + u), declared keys and explicit updates
   * - Cyclomatic Complexity (CC): target <= 2
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  public suppliedContextUpdates(payload: Record<string, any> | undefined): Record<string, any> {
    return { ...this.contextKeyUpdates(payload), ...payload?.contextUpdates };
  }

  /**
   * Payload fields named in the manifest's context_keys.
   */
  private contextKeyUpdates(payload: Record<string, any> | undefined): Record<string, any> {
    const updates: Record<string, any> = {};
    for (const key of this.manifest.context_keys || []) {
      if (payload?.[key] !== undefined) {
        updates[key] = payload[key];
      }
    }
    return updates;
  }

  /**
   * Refusal reason when a signal writes read-only keys, or, under `context_writes: declared`, keys no candidate transition declares.
   * # Performance & Risk Budget
   * - Tier: P0 (< 5ms)
   * - Complexity: O(d + w), active depth and written keys
   * - Cyclomatic Complexity (CC): target <= 6
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  private preGuardWriteRefusal(signalName: string, writtenKeys: readonly string[]): string | undefined {
    if (writtenKeys.length === 0 || !hasContextWritePolicy(this.manifest)) return undefined;
    const readonly = readonlyKeysIn(this.manifest, writtenKeys);
    if (readonly.length > 0 || this.manifest.context_writes !== 'declared') return contextWriteRefusal(signalName, readonly, []);
    const allowed = new Set<string>();
    let handled = false;
    for (let depth = this.activeStatePath.length; depth >= 1; depth--) {
      const raw = this.getStateDefinition(this.activeStatePath.slice(0, depth))?.transitions?.[signalName];
      if (raw === undefined) continue;
      handled = true;
      if (typeof raw !== 'string') for (const key of raw.writes ?? []) allowed.add(key);
    }
    // An unhandled signal keeps today's no-op result; its writes are discarded with the restored context.
    return handled ? contextWriteRefusal(signalName, [], writtenKeys.filter((key) => !allowed.has(key))) : undefined;
  }

  private refuseSignal(signalName: string, reason: string, previousState: string, event: SignalHandlingResult['event']): SignalHandlingResult {
    this.eventStore.append('SIGNAL_REFUSED', { signal: signalName, reason }, { state: previousState, causationId: event.id });
    this.lastRefusalReason = reason;
    return { transitioned: false, previousState, newState: previousState, event, deliverablesWritten: [], refusalReason: reason };
  }

  /**
   * Fold declarative assignments into one durable patch without executing hooks or emitting signals.
   * Signal context keys precede exit hooks; explicit signal updates precede entry hooks.
   *
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms bookkeeping target)
   * - Complexity: O(depth squared + affected hook assignments + signal context keys + patch bytes), independent of history
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  private transitionContextUpdates(fromPath: string[], toPath: string[], payload: Record<string, any>): Record<string, any> {
    let commonDepth = 0;
    while (commonDepth < Math.min(fromPath.length, toPath.length) && fromPath[commonDepth] === toPath[commonDepth]) {
      commonDepth++;
    }
    const updates: Record<string, any> = Object.assign(Object.create(null), this.contextKeyUpdates(payload));
    for (let depth = fromPath.length; depth > commonDepth; depth--) {
      for (const action of this.getStateDefinition(fromPath.slice(0, depth))?.on_exit ?? []) {
        Object.assign(updates, action.set_context);
      }
    }
    Object.assign(updates, payload.contextUpdates);
    for (let depth = commonDepth + 1; depth <= toPath.length; depth++) {
      for (const action of this.getStateDefinition(toPath.slice(0, depth))?.on_enter ?? []) {
        Object.assign(updates, action.set_context);
      }
    }
    return updates;
  }

  public getSkillDir(): string {
    return this.skillDir;
  }

  /**
   * The skill argument `reactive-skills-axi` resolves to this skill when run from the workspace:
   * the directory name for a skill in `<workspace>/skills/`, otherwise the absolute skill path.
   * The manifest name can differ from the directory name, so it may not resolve.
   */
  public cliSkillReference(): string {
    const workspaceSkill = path.relative(path.resolve(this.workspaceDir, 'skills'), this.skillDir);
    const reference = workspaceSkill && !workspaceSkill.startsWith('..') && !path.isAbsolute(workspaceSkill) && !workspaceSkill.includes(path.sep)
      ? workspaceSkill
      : this.skillDir;
    return /\s/.test(reference) ? `"${reference}"` : reference;
  }

  public getEventStore(): EventStore {
    return this.eventStore;
  }

  public getEventContext(): EventContext {
    return this.eventStore.getEventContext();
  }

  public isStrictExecution(): boolean {
    return this.strictExecution;
  }

  /**
   * Include local recovery credits without caching them in a snapshot or ledger turn.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(log N + log D + d), d current-epoch candidates until idle limit + 1 unabsorbed credits
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public getTurnsSinceLastSignal(): number {
    if (!this.strictExecution || this.inBypassState) return this.turnsSinceLastSignal;
    const limit = (this.getStateDefinition(this.activeStatePath)?.max_idle_turns ?? 2) + 1;
    return this.turnsSinceLastSignal + this.eventStore.countRecoveredDeliveries(limit);
  }

  public isBypassDetected(): boolean {
    return this.inBypassState;
  }

  /**
   * Record one strict ledger turn, reusing the canonical counter for a deduplicated delivery.
   * The ledger counter excludes recovery credits; getTurnsSinceLastSignal/checkBypass compose them without snapshotting or double counting.
   * # Performance & Risk Budget
   * - Tier: P1 (storage budget < 25ms)
   * - Complexity: O(1) bookkeeping plus EventStore.append persistence/mirror and P1 recovery-credit check costs
   * - Cyclomatic Complexity (CC): 4
   * - Branch Coverage: 80% (4/5 measured branch entries)
   * - CRAP Score: 4.128 (Threshold <= 15.0)
   * - Measurement: ESLint complexity and V8 coverage from continuation, strict-execution and human-approval tests
   */
  public recordTurnStart(idempotencyKey?: string, deliveryViewSeq?: number): void {
    if (!this.strictExecution || this.inBypassState) return;
    const draft = { state: this.getCurrentState(), turns_since_last_signal: this.turnsSinceLastSignal + 1 };
    const event = this.eventStore.append('AGENT_TURN_STARTED', draft, { state: this.getCurrentState(), idempotencyKey, deliveryViewSeq });
    // A keyed delivery another process already recorded is that same turn, not a new one.
    this.turnsSinceLastSignal = event.payload.turns_since_last_signal ?? this.turnsSinceLastSignal;
    this.checkBypass();
  }

  /**
   * Count a delivered state view, letting up to `max_view_refetches` repeat fetches of the same view through for compaction recovery.
   * An idempotency key makes the count atomic across processes delivering the same submission's result.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(w + log D + log N), bounded event window and recovery-credit lookup
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 80%
   * - CRAP Score: target <=15
   */
  public recordStateDelivery(idempotencyKey?: string): void {
    if (!this.strictExecution || this.inBypassState) return;
    const { deliveries, viewSeq } = this.currentViewDeliveries();
    // The original response promotes its recovery credit to the existing keyed ledger turn.
    if (idempotencyKey && this.eventStore.getRecoveredDelivery(viewSeq) === idempotencyKey) {
      this.recordTurnStart(idempotencyKey, viewSeq);
      return;
    }
    const allowance = this.getStateDefinition(this.activeStatePath)?.max_view_refetches ?? 2;
    if (deliveries > 0 && deliveries <= allowance) {
      this.eventStore.append('STATE_VIEW_REFETCHED', {
        state: this.getCurrentState(),
        refetches: deliveries,
      }, { state: this.getCurrentState(), idempotencyKey });
      return;
    }
    this.recordTurnStart(idempotencyKey, viewSeq);
  }

  /**
   * Account for a recovered current view once without execution events or bypass transitions.
   * Normal strict-turn checks enforce the resulting idle count; a pending guard keeps its version.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(w + log D + log N), bounded view window and indexed metadata
   * - Cyclomatic Complexity (CC): target <=8
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public recordRecoveredStateDelivery(deliveryKey: string): void {
    if (!this.strictExecution || this.inBypassState) return;
    const { viewSeq, deliveries } = this.currentViewDeliveries();
    if (deliveries === 0) this.eventStore.recordRecoveredDelivery(viewSeq, deliveryKey);
  }

  /**
   * Sequence of the event that last changed the state view; delivery bookkeeping and telemetry are ignored within the bounded trailing window; when no view-changing event remains in that window, the anchor falls back to the latest event sequence and can advance in non-strict runs.
   * Identifies local recovery credits; guards do not use it.
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(w + log D + log N), latest-sequence lookup, bounded trailing-event read and recovery credit
   * - Cyclomatic Complexity (CC): target <= 1
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <=15
   */
  public getStateViewSeq(): number {
    return this.currentViewDeliveries().viewSeq;
  }

  /**
   * Ignore continuation receipts and telemetry; find the last view-changing event and count deliveries after it within a window w = 4 * (max_view_refetches + max_idle_turns + 2).
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target)
   * - Complexity: O(w + log D + log N), latest-sequence lookup, bounded trailing-event read and recovery credit
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  private currentViewDeliveries(): { viewSeq: number; deliveries: number } {
    const latest = this.eventStore.getLatestSequence();
    const stateDef = this.getStateDefinition(this.activeStatePath);
    const window = 4 * ((stateDef?.max_view_refetches ?? 2) + (stateDef?.max_idle_turns ?? 2) + 2);
    const events = this.eventStore.getSince(Math.max(0, latest - window));
    const result = this.scanViewDeliveries(events, latest, window);
    if (this.eventStore.getRecoveredDelivery(result.viewSeq)) result.deliveries++;
    return result;
  }

  /**
   * Scan the bounded view window without treating receipt metadata as a new view.
   * # Performance & Risk Budget
   * - Tier: P0 (< 5ms)
   * - Complexity: O(w), bounded trailing-event window
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  private scanViewDeliveries(events: SignalEvent[], latest: number, window: number): { viewSeq: number; deliveries: number } {
    let deliveries = 0;
    for (let i = events.length - 1; i >= 0; i--) {
      const type = events[i].type;
      if (type === 'AGENT_TURN_STARTED' || type === 'STATE_VIEW_REFETCHED') deliveries++;
      else if (!VIEW_BOOKKEEPING_EVENTS.has(type)) return { viewSeq: events[i].seq, deliveries };
    }
    return { viewSeq: latest > window ? latest : 0, deliveries: latest > window ? Number.MAX_SAFE_INTEGER : deliveries };
  }

  /**
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target excluding storage)
   * - Complexity: O(hierarchy depth + diagnostic bytes + log N + d * log N), d current-epoch recovery candidates
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  public checkBypass(): void {
    if (!this.strictExecution || this.inBypassState) return;
    const stateDef = this.getStateDefinition(this.activeStatePath);
    const maxIdleTurns = stateDef?.max_idle_turns ?? 2;
    const turns = this.getTurnsSinceLastSignal();
    if (turns > maxIdleTurns) {
      const bypassTarget = stateDef?.bypass_target ?? 'BYPASS_DETECTED';
      this.eventStore.append('BYPASS_DETECTED', {
        reason: 'Agent exceeded max idle turns without emitting a signal',
        turns,
        max_idle_turns: maxIdleTurns,
        state: this.getCurrentState(),
      }, { state: bypassTarget });
      this.eventStore.append('STATE_TRANSITION', {
        from: this.getCurrentState(),
        to: bypassTarget,
        signal: 'BYPASS_DETECTED',
        payload: { reason: 'Agent exceeded max idle turns without emitting a signal' },
        contextUpdates: {},
      }, { state: bypassTarget });
      this.inBypassState = true;
      this.activeStatePath = [bypassTarget];
      this.turnsSinceLastSignal = 0;
      throw new Error(
        `BYPASS_DETECTED: Agent exceeded ${maxIdleTurns} idle turns without emitting a signal. ` +
        `The runtime has entered the BYPASS_DETECTED state. ` +
        `To recover, run: reactive-skills-axi reset ${this.cliSkillReference()} then re-invoke.`
      );
    }
  }

  public recordChildRunStarted(childSkillId: string, childRunId: string, requestId?: string): SignalEvent {
    return this.eventStore.append('CHILD_RUN_STARTED', {
      child_skill_id: childSkillId,
      child_run_id: childRunId,
      request_id: requestId,
    });
  }

  public recordChildRunCompleted(summary: ChildRunSummary): SignalEvent {
    const eventType = summary.outcome === 'failed' ? 'CHILD_RUN_FAILED' : 'CHILD_RUN_COMPLETED';
    return this.eventStore.append(eventType, summary);
  }

  public async invokeSkill(skillNameOrPath: string): Promise<{
    skillId: string;
    currentState: string;
    promptSlice: PromptSlice;
    event: SignalEvent;
  }> {
    const skillDir = path.resolve(this.workspaceDir || process.cwd(), skillNameOrPath);
    const skillYamlPath = path.join(skillDir, 'skill.yaml');
    let manifest: SkillManifest;

    if (fs.existsSync(skillYamlPath)) {
      const raw = fs.readFileSync(skillYamlPath, 'utf8');
      const parsed = yaml.load(raw) as SkillManifest;
      manifest = SkillManifestSchema.parse(parsed);
    } else {
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillMdPath)) {
        throw new Error(`Skill not found: ${skillNameOrPath} (no skill.yaml or SKILL.md at ${skillDir})`);
      }
      manifest = LegacySkillAdapter.wrapAsReactiveManifest(skillMdPath);
    }

    const childRunId = createSortableId();
    const startEvent = this.recordChildRunStarted(manifest.name, childRunId);

    let outcome: 'completed' | 'failed' = 'completed';
    let childState = manifest.initial_state;
    let promptSlice: PromptSlice;

    try {
      const childEngine = new FSMEngine({
        skillDir,
        workspaceDir: this.workspaceDir,
        runId: childRunId,
        eventContext: {
          skill_id: manifest.name,
          parent_run_id: this.getEventContext().run_id,
        },
        parentContext: this.context,
        deliveryTransport: this.deliveryTransport,
      });
      childState = childEngine.getCurrentState();
      promptSlice = childEngine.generatePromptSlice();
    } catch (err) {
      outcome = 'failed';
      promptSlice = {
        state: manifest.initial_state,
        rawPrompt: `Failed to invoke skill: ${err instanceof Error ? err.message : String(err)}`,
        formattedXml: '',
        allowedTools: [],
        context: {},
        scopedContext: {},
        contextDelta: null,
        visitCount: 0,
        exitConditions: [],
      };
    }

    this.recordChildRunCompleted({
      child_skill_id: manifest.name,
      child_run_id: childRunId,
      outcome,
      failed_state: outcome === 'failed' ? childState : undefined,
      summary: `Invoked ${manifest.name} at state ${childState}`,
      evidence_ref: startEvent.id,
    });

    return {
      skillId: manifest.name,
      currentState: childState,
      promptSlice,
      event: startEvent,
    };
  }


  public recordDecision(decision: DecisionRecord, source = 'human_ingress'): SignalEvent {
    return this.eventStore.append('DECISION_RECORDED', decision, { source });
  }

  /**
   * Resolves full hierarchical path including default/initial substates
   */
  private resolveInitialPath(basePath: string[]): string[] {
    const fullPath = [...basePath];
    let currentDef = this.getStateDefinition(fullPath);

    while (currentDef && currentDef.initial_substate && currentDef.substates) {
      const nextSub = currentDef.initial_substate;
      fullPath.push(nextSub);
      currentDef = currentDef.substates[nextSub];
    }

    return fullPath;
  }

  /**
   * Get StateDefinition by path hierarchy
   */
  public getStateDefinition(pathSegments: string[]): StateDefinition | null {
    if (pathSegments.length === 0) return null;
    const rootName = pathSegments[0];
    let current: StateDefinition | undefined = this.manifest.states[rootName];
    if (!current) return null;

    for (let i = 1; i < pathSegments.length; i++) {
      const seg = pathSegments[i];
      if (!current.substates || !current.substates[seg]) {
        return null;
      }
      current = current.substates[seg];
    }

    return current;
  }

  /**
   * Generates the prompt slice for the active state hierarchy.
   * Token estimates cover UTF-8 XML bytes; transports estimate their serialized delivery separately.
   * Recovered/replayed continuation rendering disables telemetry events to preserve pending run versions.
   *
   * # Performance & Risk Budget
   * - Tier: P0 (< 5ms for bounded state slices)
   * - Complexity: O(t + c + h + v), template bytes, scoped context, hierarchy and state visits; P1 strict recovery-counter lookup additional
   * - Cyclomatic Complexity (CC): existing slice orchestration plus one telemetry opt-out condition; payload helper measured CC 4
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   * - Measured payload path: 100% branches, CRAP 4.0; complete TDD slice p95 0.154787ms (100 samples/10 warmups, Node 22.23.3/Linux).
   * - Caching: L1 compiled Handlebars template delegates
   */
  public generatePromptSlice(options: { recordTelemetry?: boolean } = {}): PromptSlice {
    const startTime = performance.now();
    const activeLeaf = this.getStateDefinition(this.activeStatePath);
    if (!activeLeaf) {
      throw new Error(`Active state definition not found: ${this.getCurrentState()}`);
    }

    // Find prompt template: check leaf first, then fallback to parent if leaf has none
    let templatePath: string | null = null;
    for (let i = this.activeStatePath.length; i >= 1; i--) {
      const depthPath = this.activeStatePath.slice(0, i);
      const def = this.getStateDefinition(depthPath);

      // 1. Explicit prompt_template path
      if (def?.prompt_template) {
        const candidate = path.resolve(this.skillDir, def.prompt_template);
        if (fs.existsSync(candidate)) {
          templatePath = candidate;
          break;
        }
      }

      // 2. Convention over configuration fallback: states/<leaf_name_lowercase>.md
      const leafName = depthPath[depthPath.length - 1].toLowerCase();
      const conventionCandidates = [
        path.resolve(this.skillDir, 'states', `${leafName}.md`),
        path.resolve(this.skillDir, 'states', `${depthPath.join('_').toLowerCase()}.md`),
        path.resolve(this.skillDir, `${leafName}.md`),
      ];

      for (const candidate of conventionCandidates) {
        if (fs.existsSync(candidate)) {
          templatePath = candidate;
          break;
        }
      }

      if (templatePath) break;
    }

    let rawPrompt = '';
    if (templatePath && fs.existsSync(templatePath)) {
      let compiled = this.templateCache.get(templatePath);
      if (!compiled) {
        const templateContent = fs.readFileSync(templatePath, 'utf8');
        compiled = Handlebars.compile(templateContent);
        this.templateCache.set(templatePath, compiled);
      }
      const scopedContext = this.computeScopedContext();
      rawPrompt = compiled({
        state: this.getCurrentState(),
        activeStatePath: this.activeStatePath,
        context: scopedContext,
        manifest: this.manifest,
      });
    } else {
      rawPrompt = `Execute instructions for state: ${this.getCurrentState()}`;
    }

    // Aggregate allowed tools up the active ancestor hierarchy
    const allowedToolsSet = new Set<string>();
    for (let i = 1; i <= this.activeStatePath.length; i++) {
      const def = this.getStateDefinition(this.activeStatePath.slice(0, i));
      if (def?.tools) {
        for (const tool of def.tools) {
          allowedToolsSet.add(tool);
        }
      }
    }
    const allowedTools = Array.from(allowedToolsSet);

    // Format model contract
    let modelContractXml = '';
    let modelContract: StateModelDefinition | null = null;
    if (activeLeaf.model) {
      modelContract = typeof activeLeaf.model === 'string' ? { tier: activeLeaf.model } : activeLeaf.model;
      const tier = modelContract.tier || 'balanced';
      const suggestedAttr = modelContract.suggested ? ` suggested="${modelContract.suggested}"` : '';
      const tempAttr = modelContract.temperature !== undefined ? ` temperature="${modelContract.temperature}"` : '';
      modelContractXml = `  <model_contract tier="${tier}"${suggestedAttr}${tempAttr} />`;
    }

    // Aggregate available exit transitions
    const exitConditions: string[] = [];
    for (let i = this.activeStatePath.length; i >= 1; i--) {
      const depthPath = this.activeStatePath.slice(0, i);
      const def = this.getStateDefinition(depthPath);
      if (def?.transitions) {
        for (const [signal, trans] of Object.entries(def.transitions)) {
          const transDef: TransitionDefinition = typeof trans === 'string' ? { target: trans } : trans;
          let condStr = `[${depthPath.join('.')}] On signal '${signal}' -> transition to '${transDef.target}'`;
          for (const requirement of payloadRequirements(transDef)) condStr += ` (${requirement})`;
          if (transDef.judgment) {
            condStr += ` (judgment: ${transDef.judgment.type} '${transDef.judgment.criterion}')`;
          }
          exitConditions.push(condStr);
        }
      }
    }

    const humanGate = activeLeaf.human_gate;
    let humanGateXml = '';
    if (humanGate) {
      humanGateXml = [
        `  <human_gate type="${humanGate.type}" tool="${humanGate.tool || 'ask_question'}">`,
        `    <instruction>This state requires human input/approval. Use ${humanGate.tool || 'ask_question'} or the review surface to collect user decision, then STOP calling tools to conclude your turn.</instruction>`,
        humanGate.options ? `    <options>${humanGate.options.join(' | ')}</options>` : '',
        `  </human_gate>`,
      ].filter(Boolean).join('\n');
    }

    const contextDelta = this.computeContextDelta();
    const scopedContext = this.computeScopedContext();

    const deltaXml = contextDelta
      ? [
        `  <context_delta is_revisit="${contextDelta.is_revisit}" previous_visit_seq="${contextDelta.previous_visit_seq}">`,
        contextDelta.changed_keys.length > 0
          ? `    <changed_keys>${contextDelta.changed_keys.map(k => `${k.key}`).join(', ')}</changed_keys>`
          : `    <changed_keys></changed_keys>`,
        `    <new_since_last_visit>${contextDelta.new_since_last_visit}</new_since_last_visit>`,
        `  </context_delta>`,
      ].join('\n')
      : '';

    const formattedXml = [
      `<reactive_skill_state name="${this.getCurrentState()}" path="${this.activeStatePath.join('/')}" skill="${this.manifest.name}">`,
      modelContractXml,
      ...(this.strictExecution ? [
        '  <strict_execution mode="enforced">',
        '    <contract>TODO Card: Load -> Execute -> Emit</contract>',
        `    <contract>Strict mode counts state views until a signal is emitted. Up to ${this.getStateDefinition(this.activeStatePath)?.max_view_refetches ?? 2} repeat fetches of the same view (compaction recovery) are not counted; later repeats count. The current counter and limit are shown below.</contract>`,
        `    <contract>Views since signal: ${this.getTurnsSinceLastSignal()}. Max idle turns: ${this.getStateDefinition(this.activeStatePath)?.max_idle_turns ?? 2}. Exceeding this triggers auto-abort to BYPASS_DETECTED.</contract>`,
        '    <contract>Use the listed tools. Tool-call enforcement requires a host adapter that intercepts those calls.</contract>',
        '    <contract>Recovery: reactive-skills-axi reset <skill> then re-invoke.</contract>',
        '  </strict_execution>',
      ] : []),
      contextDelta ? `  <context_optimization state_visit_count="${contextDelta.is_revisit ? 'revisit' : 'first'}">Context is scoped to this state\'s relevant keys only. Delta shown for revisions.</context_optimization>` : '',
      `  <state_goal>`,
      rawPrompt.trim().split('\n').map(line => `    ${line}`).join('\n'),
      `  </state_goal>`,
      `  <allowed_tools>`,
      allowedTools.map(t => `    <tool name="${t}" />`).join('\n'),
      `  </allowed_tools>`,
      humanGateXml,
      deltaXml,
      `  <transition_contracts>`,
      exitConditions.map(c => `    <contract>${c}</contract>`).join('\n'),
      `  </transition_contracts>`,
      `</reactive_skill_state>`,
    ].filter(Boolean).join('\n');

    const durationMs = Number((performance.now() - startTime).toFixed(3));
    const estTokens = Math.ceil(Buffer.byteLength(formattedXml, 'utf8') / 4);
    const metrics: ExecutionMetrics = {
      slice_duration_ms: durationMs,
      slice_tokens_est: estTokens,
      allowed_tools_count: allowedTools.length,
    };
    this.lastSliceMetrics = metrics;

    if (options.recordTelemetry !== false && durationMs > this.maxSliceDurationMs) {
      this.eventStore.append('PERF_DEGRADATION', {
        operation: 'generatePromptSlice',
        duration_ms: durationMs,
        threshold_ms: this.maxSliceDurationMs,
        state: this.getCurrentState(),
      }, { state: this.getCurrentState() });
    }
    if (this.deliveryTransport) this.recordDeliveryReceipt(this.deliveryTransport);

    return {
      state: this.getCurrentState(),
      rawPrompt,
      formattedXml,
      allowedTools,
      context: { ...this.context },
      scopedContext,
      contextDelta,
      visitCount: this.eventStore.query({ type: 'STATE_VISITED', state: this.getCurrentState() }).length,
      exitConditions,
      modelContract,
      metrics,
    };
  }

  /**
   * Check if current state has a blocking Human-in-the-Loop gate
   */
  public isWaitingForHuman(): boolean {
    const activeLeaf = this.getStateDefinition(this.activeStatePath);
    return Boolean(activeLeaf?.human_gate);
  }

  /**
   * Process an incoming signal event, evaluating transitions with HSM bubbling and draining queued signals
   */
  public handleSignal(
    signalName: string,
    payload: Record<string, any> = {},
    metadata: { source?: string; causationId?: string; requestId?: string; idempotencyKey?: string } = {}
  ): Promise<SignalHandlingResult> {
    // Checked once on entry; lifecycle signals drained inside this call belong to the same change.
    return this.serialized(async () => {
      const resumed = await this.drainRuntimeActions(true);
      const result = await this.processSignal(signalName, payload, metadata, true);
      const ran = result.transitioned ? await this.drainRuntimeActions(false) : [];
      const runtimeActions = [...resumed, ...ran];
      return runtimeActions.length === 0 ? result : { ...result, newState: this.getCurrentState(), runtimeActions };
    });
  }

  /**
   * Finish a runtime-executed state left pending by an interrupted process, before a view is delivered.
   * Returns at once, without serializing, when the active state is model-visible.
   * # Performance & Risk Budget
   * - Tier: P0 when nothing is pending (< 5ms); otherwise the pending action's own budget
   * - Complexity: O(d) definition lookup; O(w + action) when pending
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target 100% (runtime-actions recovery tests)
   * - CRAP Score: target <= 2.0
   */
  public resumeRuntimeActions(): Promise<RuntimeActionSummary[]> {
    if (!this.getStateDefinition(this.activeStatePath)?.runtime_action) return Promise.resolve([]);
    return this.serialized(() => this.drainRuntimeActions(true));
  }

  /**
   * Run consecutive runtime-executed states until a model-visible state is active. Each visit records
   * RUNTIME_ACTION_STARTED before execution and RUNTIME_ACTION_COMPLETED with the observation, then
   * dispatches the declared outcome signal through ordinary signal handling, so guards, transitions,
   * snapshots and projections are unchanged. A completed result from an interrupted process is reused,
   * never re-run; an action interrupted after it started is run again (at-least-once).
   * Validation forbids cycles of runtime states, so the loop ends within the number of runtime states.
   * # Performance & Risk Budget
   * - Tier: P3 orchestration (bounded by declared timeouts); bookkeeping P1 (< 25ms per state, storage included)
   * - Complexity: O(r * (w + action)), runtime states in the chain, events since each entering snapshot
   * - Cyclomatic Complexity (CC): 7
   * - Branch Coverage: target >= 90% (runtime-actions engine and recovery tests)
   * - CRAP Score: target <= 9.0
   */
  private async drainRuntimeActions(resuming: boolean): Promise<RuntimeActionSummary[]> {
    const summaries: RuntimeActionSummary[] = [];
    for (let action = this.getStateDefinition(this.activeStatePath)?.runtime_action; action && !this.inBypassState; action = this.getStateDefinition(this.activeStatePath)?.runtime_action) {
      if (resuming && summaries.length === 0) this.assertCurrent();
      const state = this.getCurrentState();
      const window = foldRuntimeActionWindow(this.eventStore.getSince(this.eventStore.getLatestSnapshot()?.seq ?? 0), state);
      const reused = window.completed !== undefined;
      const completed = window.completed ?? await this.executeRuntimeAction(state, action, window.attempts + 1);
      const record = runtimeActionRecord(completed);
      const signal = record.outcome === 'success' ? action.on_success : action.on_failure;
      this.dispatchingRuntimeOutcome = true;
      let result: SignalHandlingResult;
      try {
        result = await this.processSignal(signal, {
          runtime_result: record,
          ...(action.record_as ? { contextUpdates: { [action.record_as]: record } } : {}),
        }, { source: RUNTIME_ACTION_SOURCE, causationId: completed.id });
      } finally {
        this.dispatchingRuntimeOutcome = false;
      }
      summaries.push({
        state, kind: action.kind, outcome: record.outcome, signal, attempt: record.attempt,
        duration_ms: completed.payload.observation.duration_ms, transitioned: result.transitioned, newState: result.newState,
        ...(reused ? { reused_result: true as const } : {}),
      });
      if (!result.transitioned) break;
    }
    return summaries;
  }

  /**
   * Record intent, run the declared action through the executor port, and record the observation and outcome.
   * An executor fault is recorded as a failed observation, so it routes to the declared failure state.
   * # Performance & Risk Budget
   * - Tier: P3 (bounded by the declared timeout); bookkeeping P1 (< 25ms, two appends)
   * - Complexity: O(c + o), context copy for pure kinds and retained output tail bytes
   * - Cyclomatic Complexity (CC): 2
   * - Branch Coverage: target 100%
   * - CRAP Score: target <= 2.0
   */
  private async executeRuntimeAction(state: string, action: NonNullable<StateDefinition['runtime_action']>, attempt: number): Promise<SignalEvent> {
    const started = this.eventStore.append(RUNTIME_ACTION_STARTED, { state, kind: action.kind, attempt }, { state, source: RUNTIME_ACTION_SOURCE });
    let observation: RuntimeActionObservation;
    try {
      observation = await this.runtimeActionExecutor.execute(action, {
        workspaceDir: this.workspaceDir,
        context: this.evidenceResolver.resolveContext(this.context),
      });
    } catch (error) {
      observation = { duration_ms: 0, error: `Runtime action executor failed: ${(error as Error).message}` };
    }
    const outcome = decideRuntimeOutcome(action, observation);
    return this.eventStore.append(RUNTIME_ACTION_COMPLETED, { state, kind: action.kind, attempt, outcome, observation }, { state, source: RUNTIME_ACTION_SOURCE, causationId: started.id });
  }

  /** Runs signal work for this run one at a time within the process. */
  private serialized<T>(work: () => Promise<T>): Promise<T> {
    const key = `${this.workspaceDir}\u0000${this.manifest.name}\u0000${this.jobId || 'default'}`;
    const previous = signalSerialByRun.get(key) || Promise.resolve();
    const operation = previous.then(work);
    const settled = operation.then(() => undefined, () => undefined);
    signalSerialByRun.set(key, settled);
    void settled.then(() => {
      if (signalSerialByRun.get(key) === settled) signalSerialByRun.delete(key);
    });
    return operation;
  }

  private loadParentContext(parentRunId: string): Record<string, any> {
    const parentJob = this.jobManager.getJob(this.manifest.name, parentRunId);
    if (!parentJob) {
      throw new Error(`Parent run '${parentRunId}' was not found for skill '${this.manifest.name}'.`);
    }

    const parentStore = new EventStore({
      workspaceDir: this.workspaceDir,
      skillId: this.manifest.name,
      jobId: parentJob.runId || parentJob.id,
      enableSqlite: true,
      readOnly: true,
    });

    try {
      const snapshot = parentStore.getLatestSnapshot();
      if (!snapshot) {
        throw new Error(`Parent run '${parentJob.name}' has no persisted context snapshot.`);
      }
      return { ...snapshot.context };
    } finally {
      parentStore.close();
    }
  }

  /**
   * Execute existing guarded signal handling and retain its refusal for later views.
   * # Performance & Risk Budget
   * - Tier: P2 orchestration; P0/P1 local guard/transition bookkeeping excludes adapter waiting and persistence
   * - Complexity: O(h + p²*d*i + b + e) for ancestry, selected judgment input and non-empty checked string bytes/object keys, plus selected evidence bytes; existing approval lookups O(n)
   * - Measured new validation path: CC 5, 100% branches, CRAP 5.0; complete TDD refusal including persistence p95 7.816677ms (100 samples/10 warmups, Node 22.23.3/Linux).
   * - Cyclomatic Complexity (CC): target <=15 per extracted path
   * - Branch Coverage: target >=70%
   * - CRAP Score: target <=25
   */
  private async processSignal(
    signalName: string,
    payload: Record<string, any> = {},
    metadata: { source?: string; causationId?: string; requestId?: string; idempotencyKey?: string } = {},
    checkCurrent = false
  ): Promise<SignalHandlingResult> {
    const startTime = performance.now();
    const previousState = this.getCurrentState();
    const prevPath = [...this.activeStatePath];

    /**
     * Report the keyed submission's recorded outcome without evaluating its guards again (ADR 0011).
     * # Performance & Risk Budget
     * - Tier: P1 (indexed storage budget < 25ms)
     * - Complexity: O(log n + k + b) with SQLite; O(n + k) in-memory; n = stored events, k = caused records, b = their serialized bytes
     * - Cyclomatic Complexity (CC): 5 (closure); predicate callbacks <= 7
     * - Branch Coverage: 100% (9/9 measured branch entries within the closure)
     * - CRAP Score: 5.0 (Threshold <= 15.0)
     * - Measurement: ESLint complexity and V8 coverage from continuation, strict-execution and human-approval tests
     */
    const replay = (existing: SignalEvent): SignalHandlingResult => {
      const caused = this.eventStore.query({ causationId: existing.id });
      const accepted = caused.some((e) => e.type === 'STATE_TRANSITION');
      const refusedEvent = caused.find((e) => e.type === 'SIGNAL_REFUSED');
      const refusal = accepted
        ? undefined
        : refusedEvent
          ? { payload: { error: refusedEvent.payload?.reason } }
          : caused
            .filter((e) => e.type === 'GUARD_EVALUATED' && !e.payload?.passed && !e.payload?.fallbackTarget && e.payload?.error)
            .at(-1);
      return {
        transitioned: false,
        previousState,
        newState: previousState,
        event: existing,
        deliverablesWritten: [],
        replayed: true,
        ...(refusal ? { refusalReason: String(refusal.payload.error) } : {}),
      };
    };
    if (metadata.idempotencyKey) {
      const existing = this.eventStore.getEventByIdempotencyKey(metadata.idempotencyKey);
      if (existing) return replay(existing);
    }
    // After the idempotency lookup, so a replay returns its stored result even on a stale engine.
    if (checkCurrent) this.assertCurrent();
    const expectedRunVersion = this.eventStore.getRunVersion();

    const eventId = createSortableId();
    const event = this.eventStore.append(
      'SIGNAL_EMITTED',
      { signal: signalName, ...payload },
      {
        id: eventId,
        source: metadata.source,
        causationId: metadata.causationId,
        requestId: metadata.requestId,
        idempotencyKey: metadata.idempotencyKey,
        state: previousState,
      }
    );
    // Another process committed the same key after our lookup; its submission owns the transition.
    if (event.id !== eventId) return replay(event);
    const signalRunVersion = this.eventStore.getRunVersion();
    if (signalRunVersion < expectedRunVersion) {
      this.eventStore.assertRunVersion(expectedRunVersion);
    }

    this.turnsSinceLastSignal = 0;
    this.lastRefusalReason = undefined;

    // Read-only keys and undeclared writes are refused before guards see them (#146).
    // Runtime-action outcomes carry runtime-owned writes such as record_as; callers cannot claim that source.
    const runtimeOutcome = this.dispatchingRuntimeOutcome && metadata.source === RUNTIME_ACTION_SOURCE;
    const writtenKeys = runtimeOutcome ? [] : signalWrittenKeys(this.manifest.context_keys ?? [], payload);
    const writeRefusal = this.preGuardWriteRefusal(signalName, writtenKeys);
    if (writeRefusal) return this.refuseSignal(signalName, writeRefusal, previousState, event);

    // Guards see payload fields that match context_keys; a refused signal restores the prior context.
    const contextBeforeSignal = this.context;
    const incomingContextUpdates = this.contextKeyUpdates(payload);
    if (Object.keys(incomingContextUpdates).length > 0) {
      this.updateContext(incomingContextUpdates);
    }

    let verification: { event: SignalEvent; context: Record<string, any> };
    try {
      if (this.manifest.evidence && event.payload.signal !== signalName) throw new Error('Payload must not override the evidence signal binding.');
      verification = this.resolveSignalEvidence(event);
    } catch (error) {
      this.context = contextBeforeSignal;
      const refusalReason = `Evidence verification failed: ${(error as Error).message}`;
      this.eventStore.append('SIGNAL_REFUSED', { signal: signalName, reason: refusalReason }, { state: previousState, causationId: event.id });
      this.lastRefusalReason = refusalReason;
      return { transitioned: false, previousState, newState: previousState, event, deliverablesWritten: [], refusalReason };
    }

    const runtimeAction = this.getStateDefinition(this.activeStatePath)?.runtime_action;
    if (runtimeAction && !this.dispatchingRuntimeOutcome && (signalName === runtimeAction.on_success || signalName === runtimeAction.on_failure)) {
      this.context = contextBeforeSignal;
      const reason = `Signal '${signalName}' is decided by the runtime action of ${previousState} and cannot be submitted.`;
      this.eventStore.append('SIGNAL_REFUSED', { signal: signalName, reason }, { state: previousState, causationId: event.id });
      this.lastRefusalReason = reason;
      return { transitioned: false, previousState, newState: previousState, event, deliverablesWritten: [], refusalReason: reason };
    }

    let refusalReason: string | undefined;
    // Read once, so the decision and its SELF_REPORT_GRANT_USED record see the same grant.
    const grant = readSelfReportGrant(this.workspaceDir);
    const selfReportAllowed = grant !== undefined;
    const humanApproval = this.resolveHumanDecision(signalName, payload, metadata.causationId);

    // Bubble search: test from deepest leaf substate up to root
    for (let depth = this.activeStatePath.length; depth >= 1; depth--) {
      const testPath = this.activeStatePath.slice(0, depth);
      const stateDef = this.getStateDefinition(testPath);

      if (stateDef?.transitions && stateDef.transitions[signalName]) {
        const transRaw = stateDef.transitions[signalName];
        const transDef: TransitionDefinition = typeof transRaw === 'string' ? { target: transRaw } : transRaw;

        if (depth < this.activeStatePath.length) {
          this.eventStore.append('EVENT_BUBBLED', {
            signal: signalName,
            fromLeaf: previousState,
            handledAt: testPath.join('.'),
            depth,
          }, { state: previousState, causationId: event.id });
        }

        // Evaluate Guard & Snap-On Judgment
        const guardRunVersion = this.eventStore.getRunVersion();
        const guardResult = await evaluatePayloadGuard(
          transDef.payload_contract,
          transDef.guard,
          transDef.guardFunction,
          {
            event: verification.event,
            context: verification.context,
            currentState: testPath.join('.'),
            skillDir: this.skillDir,
            selfReportAllowed,
            humanDecision: transDef.judgment
              && humanApproval?.state === testPath.join('.')
              && humanApproval.target === transDef.target
              && humanApproval.criterion === transDef.judgment.criterion
              && humanApproval.judgmentIdentity === judgmentInputIdentity(transDef.judgment, {
                event, context: this.context, currentState: testPath.join('.'),
              })
              ? humanApproval.decision
              : undefined,
          },
          transDef.judgment,
          transDef.guard_message
        );

        this.eventStore.assertRunVersion(guardRunVersion);

        this.eventStore.append(
          'GUARD_EVALUATED',
          {
            guard: transDef.guard || transDef.guardFunction || (transDef.judgment ? `judgment:${transDef.judgment.type}` : 'true'),
            passed: guardResult.passed,
            target: transDef.target,
            handledAt: testPath.join('.'),
            error: guardResult.error,
            judgment: guardResult.judgmentResult,
            fallbackTriggered: guardResult.fallbackTriggered,
            fallbackTarget: guardResult.fallbackTarget,
          },
          { state: testPath.join('.'), causationId: event.id }
        );

        if (guardResult.judgmentResult?.selfReported) this.recordGrantUse(grant, event.id);

        let effectiveTarget = transDef.target;
        let isTransitioning = guardResult.passed;
        if (!guardResult.passed && !guardResult.fallbackTarget && guardResult.error) {
          refusalReason = guardResult.error;
        }
        if (transDef.judgment && guardResult.judgmentResult?.band === 'unevaluable') {
          this.recordApprovalRequest(testPath.join('.'), signalName, transDef.target, transDef.judgment, payload, event.id, guardResult.error);
          const job = this.getJobName() || this.getJobId() || 'default';
          refusalReason = `${guardResult.error ?? 'Judgment could not be evaluated.'} This gate is waiting for a person: stop and ask the user to run \`reactive-skills-axi approve ${this.cliSkillReference()} --job ${job}\` in their own terminal, from ${this.workspaceDir}.`;
        }

        if (!guardResult.passed && guardResult.fallbackTarget) {
          effectiveTarget = guardResult.fallbackTarget;
          isTransitioning = true;
          this.eventStore.append(
            'GUARD_FALLBACK_TRIGGERED',
            {
              from: previousState,
              to: effectiveTarget,
              originalTarget: transDef.target,
              reason: guardResult.error || 'Judgment rejected or below confidence threshold',
              band: guardResult.judgmentResult?.band,
              judgment: guardResult.judgmentResult,
            },
            { state: testPath.join('.'), causationId: event.id }
          );
        }

        if (isTransitioning) {
          // Refused before a child skill starts or the transition is recorded, so the run stays in a state that exists (#156).
          if (!this.getStateDefinition(effectiveTarget.split('.'))) {
            this.context = contextBeforeSignal;
            const reason = `Signal '${signalName}' refused: ${testPath.join('.')} targets unknown state "${effectiveTarget}". Fix the target in skill.yaml; a substate needs its full name, such as PARENT.CHILD.`;
            return this.refuseSignal(signalName, reason, previousState, event);
          }

          // The selected transition, or the one whose fallback fired, must declare every key the signal writes (#146).
          const undeclared = this.manifest.context_writes === 'declared' ? undeclaredWrites(transDef, writtenKeys) : [];
          if (undeclared.length > 0) {
            this.context = contextBeforeSignal;
            return this.refuseSignal(signalName, contextWriteRefusal(signalName, [], undeclared)!, previousState, event);
          }

          // Auto-invoke child skill if transition declares it
          if (transDef.invoke) {
            await this.invokeSkill(transDef.invoke);
          }

          // Parse target path (supports dot notation, e.g. "REFACTOR.EXTRACT_METHOD" or "GREEN_CODE")
          const targetSegments = effectiveTarget.split('.');
          const fullTargetPath = this.resolveInitialPath(targetSegments);

          const transitionDurationMs = Number((performance.now() - startTime).toFixed(3));
          const metrics: ExecutionMetrics = {
            transition_duration_ms: transitionDurationMs,
            slice_duration_ms: this.lastSliceMetrics?.slice_duration_ms,
            slice_tokens_est: this.lastSliceMetrics?.slice_tokens_est,
          };

          // Execute exit hooks and entry hooks along the transition path
          this.transitionBetweenPaths(prevPath, fullTargetPath, signalName, event.id, payload, metrics);

          // PERF-02 / INV-08: Persist state snapshot for fast cold-boot rehydration
          this.eventStore.saveSnapshot(this.eventStore.getLatestSequence(), this.getCurrentState(), this.context);

          // Render deliverables
          const deliverablesWritten = this.projectionEngine.project(
            this.eventStore,
            this.getCurrentState(),
            this.manifest.name,
            this.context,
            signalName
          );
          // Stamped after the persisted transition, snapshot and projections, before queued lifecycle signals drain.
          // A copy, so the already persisted STATE_TRANSITION payload object is left as written.
          const transitionTotalMs = Number((performance.now() - startTime).toFixed(3));
          const transitionMetrics: ExecutionMetrics = { ...metrics, transition_total_ms: transitionTotalMs };
          this.eventStore.append(
            'TRANSITION_COMPLETED',
            { signal: signalName, from: previousState, to: fullTargetPath.join('.'), metrics: transitionMetrics },
            { state: fullTargetPath.join('.'), causationId: event.id }
          );

          if (transitionTotalMs > this.maxTransitionDurationMs) {
            this.eventStore.append('PERF_DEGRADATION', {
              operation: 'handleSignal',
              duration_ms: transitionTotalMs,
              threshold_ms: this.maxTransitionDurationMs,
              signal: signalName,
              from: previousState,
              to: fullTargetPath.join('.'),
            }, { state: fullTargetPath.join('.') });
          }

          // Drain queued lifecycle signals with cycle-depth guard (REL-02)
          if (!this.isProcessingQueue && this.signalQueue.length > 0) {
            this.isProcessingQueue = true;
            this.signalQueueDepth = 0;
            try {
              while (this.signalQueue.length > 0) {
                this.signalQueueDepth += 1;
                if (this.signalQueueDepth > MAX_QUEUE_DRAIN_DEPTH) {
                  const cycleError = new RangeError(
                    `Signal queue cycle detected: exceeded ${MAX_QUEUE_DRAIN_DEPTH} drain steps. ` +
                    `Check on_enter/on_exit lifecycle hooks for directed cycles in skill '${this.manifest.name}'.`
                  );
                  this.eventStore.append('SIGNAL_QUEUE_CYCLE_DETECTED', {
                    depth: this.signalQueueDepth,
                    skill: this.manifest.name,
                    pendingSignals: this.signalQueue.map(s => s.signal),
                  });
                  this.signalQueue = [];
                  throw cycleError;
                }
                const next = this.signalQueue.shift()!;
                await this.processSignal(next.signal, next.payload || {}, next.metadata || {});
              }
            } finally {
              this.isProcessingQueue = false;
              this.signalQueueDepth = 0;
            }
          }

          if (this.jobId) {
            const newState = this.getCurrentState();
            const isTerminal = isJobTerminal({ currentState: newState, status: 'active' } as any);
            this.jobManager.updateJob(this.manifest.name, this.jobId, {
              currentState: newState,
              status: isTerminal ? 'completed' : 'active',
              completedAt: isTerminal ? new Date().toISOString() : undefined,
            });
          }

          return {
            transitioned: true,
            previousState,
            newState: this.getCurrentState(),
            event,
            handledAtDepth: depth,
            deliverablesWritten,
            metrics: transitionMetrics,
            ...(guardResult.judgmentResult?.decidedBy === 'human' ? { judgmentBasis: 'human' as const } : {}),
            ...(guardResult.judgmentResult?.selfReported ? { judgmentBasis: 'self_reported' as const, warning: SELF_REPORT_WARNING } : {}),
          };
        }
      }
    }

    this.context = contextBeforeSignal;
    if (refusalReason) {
      // The full reason, including any approval instruction, so an idempotent replay returns it as sent.
      this.eventStore.append('SIGNAL_REFUSED', { signal: signalName, reason: refusalReason }, { state: previousState, causationId: event.id });
      this.lastRefusalReason = refusalReason;
    }
    return {
      transitioned: false,
      previousState,
      newState: previousState,
      event,
      deliverablesWritten: [],
      ...(refusalReason ? { refusalReason } : {}),
    };
  }

  /**
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms target for <=1MiB)
   * - Complexity: O(selected evidence bytes + declared context keys)
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  private resolveSignalEvidence(event: SignalEvent): { event: SignalEvent; context: Record<string, any> } {
    // Updates apply only after acceptance, but invalid referenced updates must refuse before committing it.
    this.evidenceResolver.resolveContext(event.payload.contextUpdates || {});
    return {
      event: this.evidenceResolver.resolveEvent(event),
      context: this.evidenceResolver.resolveContext(this.context),
    };
  }

  /**
   * Transition between two hierarchical paths executing exit, transition, and entry hooks
   *
   * # Performance & Risk Budget
   * - Tier: P1 (<25ms bookkeeping target, storage excluded)
   * - Complexity: O(depth squared + affected hook assignments + signal context keys + patch bytes), independent of history
   * - Cyclomatic Complexity (CC): target <=12
   * - Branch Coverage: target >=80%
   * - CRAP Score: target <=15
   */
  private transitionBetweenPaths(
    fromPath: string[],
    toPath: string[],
    signalName: string,
    causationId: string,
    payload: Record<string, any>,
    metrics?: ExecutionMetrics
  ): void {
    // 1. Find Lowest Common Ancestor (LCA)
    let lcaDepth = 0;
    const maxDepth = Math.min(fromPath.length, toPath.length);
    while (lcaDepth < maxDepth && fromPath[lcaDepth] === toPath[lcaDepth]) {
      lcaDepth++;
    }

    // 2. Exit states from leaf up to LCA (exclusive)
    for (let i = fromPath.length; i > lcaDepth; i--) {
      const exitSubpath = fromPath.slice(0, i);
      this.executeExitHook(exitSubpath, signalName);
    }

    // 3. Record STATE_TRANSITION event in EventStore
    this.eventStore.append('STATE_TRANSITION', {
      from: fromPath.join('.'),
      to: toPath.join('.'),
      signal: signalName,
      payload,
      contextUpdates: this.transitionContextUpdates(fromPath, toPath, payload),
      metrics,
    }, {
      state: toPath.join('.'),
      causationId,
    });

    // 4. Update active state path and context updates
    this.activeStatePath = [...toPath];
    if (payload?.contextUpdates) {
      this.updateContext(payload.contextUpdates);
    }

    // 5. Enter states from LCA (exclusive) down to leaf
    this.enterPath(toPath, fromPath.slice(0, lcaDepth), signalName);
  }

  /**
   * Enter a state hierarchy starting below the common ancestor
   */
  private enterPath(targetPath: string[], ancestorPath: string[], triggerSignal: string): void {
    for (let i = ancestorPath.length + 1; i <= targetPath.length; i++) {
      const enterSubpath = targetPath.slice(0, i);
      this.executeEntryHook(enterSubpath, triggerSignal);
    }
  }

  private executeEntryHook(statePath: string[], triggerSignal: string): void {
    const def = this.getStateDefinition(statePath);
    if (!def) return;

    const stateKey = statePath.join('.');

    // Track state visitation for delta detection on revisits
    const prevVisit = this.stateVisits.get(stateKey);
    const visitSeq = this.eventStore.getLatestSequence();
    const contextSnapshot = { ...this.context };

    if (prevVisit) {
      this.eventStore.append('STATE_REVISITED', {
        state: stateKey,
        previous_visit_seq: prevVisit.seq,
        current_seq: visitSeq,
        changed_keys: this.computeChangedKeys(prevVisit.context_snapshot, this.context),
        context_snapshot: contextSnapshot,
      }, { state: stateKey, causationId: prevVisit.seq.toString() });
    } else {
      this.eventStore.append('STATE_VISITED', {
        state: stateKey,
        seq: visitSeq,
        context_snapshot: contextSnapshot,
      }, { state: stateKey });
    }

    this.stateVisits.set(stateKey, {
      state: stateKey,
      seq: visitSeq,
      context_snapshot: contextSnapshot,
    });

    if (def.human_gate) {
      this.eventStore.append('HUMAN_GATE_ENTERED', {
        state: statePath.join('.'),
        gateType: def.human_gate.type,
        tool: def.human_gate.tool || 'ask_question',
        options: def.human_gate.options,
      }, { state: statePath.join('.') });
    }

    if (def.on_enter) {
      for (const action of def.on_enter) {
        if (action.set_context) {
          this.updateContext(action.set_context);
        }
        if (action.emit_signal) {
          this.eventStore.append('STATE_ENTRY_HOOK', {
            state: statePath.join('.'),
            signalEmitted: action.emit_signal,
            action: action.action,
          }, { state: statePath.join('.') });

          // Queue signal to execute transition cleanly after current cycle
          this.signalQueue.push({
            signal: action.emit_signal,
            payload: {},
            metadata: { source: `on_enter:${statePath.join('.')}` },
          });
        }
      }
    }
  }

  private executeExitHook(statePath: string[], triggerSignal: string): void {
    const def = this.getStateDefinition(statePath);
    if (!def || !def.on_exit) return;

    for (const action of def.on_exit) {
      if (action.set_context) {
        this.updateContext(action.set_context);
      }
      if (action.emit_signal) {
        this.eventStore.append('STATE_EXIT_HOOK', {
          state: statePath.join('.'),
          signalEmitted: action.emit_signal,
          action: action.action,
        }, { state: statePath.join('.') });

        // Queue signal
        this.signalQueue.push({
          signal: action.emit_signal,
          payload: {},
          metadata: { source: `on_exit:${statePath.join('.')}` },
        });
      }
    }
  }

  /**
   * True when another process, such as `reactive-skills-axi approve`, wrote to this run after this
   * engine loaded it, so a long-lived holder should rebuild the engine before using it.
   */
  public hasExternalChanges(): boolean {
    return this.eventStore.hasExternalAppends();
  }

  /**
   * A stale engine would decide or transition from a state the run already left, so it refuses
   * instead; the caller reloads the run and tries again.
   */
  private assertCurrent(): void {
    if (!this.eventStore.hasExternalAppends()) return;
    const error = new Error('This run changed in another process after it was loaded, so nothing was applied. Reload the run and try again.') as Error & { code: string };
    error.code = 'RUN_VERSION_CONFLICT';
    throw error;
  }

  /**
   * A fresh engine for the same skill, workspace, and run, loaded from the ledger. Long-lived holders
   * use it when `hasExternalChanges()` reports that another process moved the run.
   */
  public reopen(): FSMEngine {
    // An injected store's location is unknown here, and reopening elsewhere would switch ledgers.
    if (this.usesInjectedStore) throw new Error('reopen() needs an engine that opened its own event store; rebuild an engine on an injected store yourself.');
    return new FSMEngine({ ...this.reopenOptions, jobId: this.jobId });
  }

  /**
   * Gates in the active state path that no adapter could judge and no person has decided yet.
   * Tier: P2 (< 100ms); Complexity: O(n) approval events; CRAP target <= 25 (CC <= 15, branch coverage >= 70%).
   */
  public getPendingApprovals(): PendingApproval[] {
    const decided = new Set(this.eventStore.query({ type: 'APPROVAL_DECIDED' }).map((e) => e.payload?.requestId));
    const active = new Set(this.activeStatePath.map((_, i) => this.activeStatePath.slice(0, i + 1).join('.')));
    // A newer request for the same state and signal, such as one with corrected evidence, replaces older ones.
    const latest = new Map<string, SignalEvent>();
    for (const e of this.eventStore.query({ type: 'APPROVAL_REQUESTED' })) {
      latest.set(JSON.stringify([e.payload?.state, e.payload?.signal]), e);
    }
    return [...latest.values()]
      .filter((e) => !decided.has(e.id) && active.has(e.payload?.state))
      .map((e) => ({
        id: e.id,
        state: e.payload.state,
        signal: e.payload.signal,
        target: e.payload.target,
        criterion: e.payload.criterion,
        judgmentType: e.payload.judgmentType,
        payload: e.payload.payload ?? {},
        reason: e.payload.reason,
        requestedAt: e.timestamp,
        judgmentIdentity: e.payload.judgmentIdentity,
      }));
  }

  /**
   * Records a person's decision on a pending gate and re-sends its signal. Only
   * `reactive-skills-axi approve` calls this, after the user confirms a code in an interactive
   * terminal (ADR 0012).
   */
  public decideApproval(requestId: string, decision: 'approve' | 'reject', channel: string): Promise<SignalHandlingResult> {
    // Check, record, and re-send in one step, so a conflict at the check means nothing was recorded.
    return this.serialized(async () => {
      this.assertCurrent();
      const request = this.getPendingApprovals().find((r) => r.id === requestId);
      if (!request) throw new Error(`No pending approval ${requestId} in this run`);
      const decided = this.eventStore.append(
        'APPROVAL_DECIDED',
        { requestId, decision, channel, state: request.state, signal: request.signal },
        { state: this.getCurrentState(), causationId: requestId }
      );
      return this.processSignal(request.signal, request.payload, { source: 'human_approval', causationId: decided.id });
    });
  }

  /**
   * A decision counts only for its own request's signal and the exact payload the person saw, and
   * only for the first signal it causes.
   * Tier: P2 (< 100ms); Complexity: O(n) approval events; CRAP target <= 25 (CC <= 15, branch coverage >= 70%).
   */
  private resolveHumanDecision(
    signalName: string,
    payload: Record<string, any>,
    causationId?: string
  ): { state: string; target: string; criterion: string; judgmentIdentity?: string; decision: 'approve' | 'reject' } | undefined {
    if (!causationId) return undefined;
    const decided = this.eventStore.query({ type: 'APPROVAL_DECIDED' }).find((e) => e.id === causationId);
    if (!decided || decided.payload?.signal !== signalName) return undefined;
    const request = this.eventStore.query({ type: 'APPROVAL_REQUESTED' }).find((e) => e.id === decided.payload?.requestId);
    if (!request || request.payload?.signal !== signalName) return undefined;
    if (JSON.stringify(request.payload.payload ?? {}) !== JSON.stringify(payload ?? {})) return undefined;
    const signalsCaused = this.eventStore.query({ causationId: decided.id }).filter((e) => e.type === 'SIGNAL_EMITTED');
    if (signalsCaused.length !== 1) return undefined;
    const decision = decided.payload?.decision === 'approve' ? 'approve' : 'reject';
    return { state: request.payload.state, target: request.payload.target, criterion: request.payload.criterion,
      judgmentIdentity: request.payload.judgmentIdentity, decision };
  }

  /** Makes the first decision each grant allows in a run visible in the ledger (ADR 0012). */
  private recordGrantUse(grant: SelfReportGrant | undefined, causationId: string): void {
    if (!grant) return;
    const seen = this.eventStore.query({ type: 'SELF_REPORT_GRANT_USED' }).some((e) => e.payload?.grantedAt === grant.grantedAt);
    if (seen) return;
    this.eventStore.append(
      'SELF_REPORT_GRANT_USED',
      { grantedAt: grant.grantedAt, channel: grant.channel },
      { state: this.getCurrentState(), causationId }
    );
  }

  /**
   * Tier: P2 (< 100ms); Complexity: O(n + p²*d*i + b + e), approval events, selected input and non-empty checked string bytes/object keys.
   * CRAP target <= 25 (CC <= 15, branch coverage >= 70%).
   */
  private recordApprovalRequest(
    state: string,
    signal: string,
    target: string,
    judgment: JudgmentDefinition,
    payload: Record<string, any>,
    causationId: string,
    reason?: string
  ): void {
    const judgmentIdentity = judgmentInputIdentity(judgment, {
      event: { id: causationId, type: signal, seq: 0, timestamp: '', payload: { signal, ...payload } }, context: this.context, currentState: state,
    });
    const samePending = this.getPendingApprovals().some(
      (r) => r.state === state && r.signal === signal && r.judgmentIdentity === judgmentIdentity && JSON.stringify(r.payload) === JSON.stringify(payload)
    );
    if (samePending) return;
    this.eventStore.append(
      'APPROVAL_REQUESTED',
      { state, signal, target, criterion: judgment.criterion, judgmentType: judgment.type, payload, reason,
        ...(judgmentIdentity ? { judgmentIdentity } : {}) },
      { state, causationId }
    );
  }

  public getJobId(): string | undefined {
    return this.jobId;
  }

  /**
   * Leave the runtime's receipt that this run's current view reached the host session(s) of this process.
   * # Performance & Risk Budget
   * - Tier: P0 (<5ms; one small atomic write per host session)
   * - Complexity: O(w + log N), existing bounded view-sequence scan
   * - Cyclomatic Complexity (CC): target <=2
   * - Branch Coverage: target >=90%
   * - CRAP Score: target <=3
   */
  private recordDeliveryReceipt(transport: 'axi' | 'mcp'): void {
    const run = this.jobId || 'default';
    writeDeliveryReceipt(this.jobManager.getJobDir(this.manifest.name, run), {
      skill: this.manifest.name,
      run,
      state: this.getCurrentState(),
      view_seq: this.getStateViewSeq(),
      ledger_seq: this.eventStore.getLatestSequence(),
      transport,
    });
  }

  public getJobName(): string | undefined {
    return this.jobName;
  }

  public isJobActive(): boolean {
    return this.isActiveJob;
  }

  public getLastMetrics(): ExecutionMetrics | undefined {
    return this.lastSliceMetrics;
  }

  public clearTemplateCache(): void {
    this.templateCache.clear();
  }

  /**
   * Context keys a state view at this path exposes; null means the whole context is visible.
   * # Performance & Risk Budget
   * - Tier: P0 (< 5ms)
   * - Complexity: O(h + k), hierarchy depth and declared context keys
   * - Cyclomatic Complexity (CC): target <= 8
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  public visibleContextKeys(statePath: string[] = this.activeStatePath): Set<string> | null {
    const scopeKeys = new Set<string>();
    let hasAnyScopeDeclaration = false;
    for (let i = 1; i <= statePath.length; i++) {
      const def = this.getStateDefinition(statePath.slice(0, i));
      if (def?.context_scope !== undefined) {
        hasAnyScopeDeclaration = true;
        for (const key of def!.context_scope) {
          scopeKeys.add(key);
        }
      }
    }
    if (!hasAnyScopeDeclaration) return null;
    const visible = new Set<string>();
    for (const key of this.manifest.context_keys || []) {
      if (scopeKeys.has(key) || key.startsWith('_')) visible.add(key);
    }
    return visible;
  }

  /**
   * Ledger-derived context changes after a sequence of this run; null when the full view is required.
   * # Performance & Risk Budget
   * - Tier: P1 (< 25ms)
   * - Complexity: O(e + p), indexed events after the sequence and their patch keys
   * - Cyclomatic Complexity (CC): target <= 4
   * - Branch Coverage: target >= 90%
   * - CRAP Score: target <= 10.0
   */
  public contextChangesSince(seq: number): LedgerContextChanges | null {
    if (!Number.isInteger(seq) || seq < 0 || seq > this.eventStore.getLatestSequence()) return null;
    return contextChangesSince(this.eventStore.query({ sinceSeq: seq }), this.manifest.context_keys || []);
  }

  /**
   * Compute the scoped context for the active state: only include context_keys
   * declared in this state's (or any ancestor's) `context_scope`. Internal
   * keys (starting with _) and context_keys not in any scope are always included.
   */
   private computeScopedContext(): Record<string, any> {
    const visible = this.visibleContextKeys();
    // No context_scope declared on any state in the active path: return full context
    if (!visible) {
      return { ...this.context };
    }

    // context_scope was explicitly declared (even if empty): scope to those keys
    const scoped: Record<string, any> = {};
    for (const key of visible) {
      scoped[key] = this.context[key];
    }
    return scoped;
  }

  /**
   * Compute context delta for revisiting a state. Returns null if this is a
   * first visit. If revisiting, compares current context against the snapshot
   * captured at the previous visit, restricted to this state's scope.
   */
  private computeContextDelta(): ContextDelta | null {
    const stateKey = this.getCurrentState();

    // Query the event store for all visit events for this state (both
    // STATE_VISITED for first entry and STATE_REVISITED for returns).
    const visitedEvents = this.eventStore.query({ type: 'STATE_VISITED', state: stateKey });
    const revisitedEvents = this.eventStore.query({ type: 'STATE_REVISITED', state: stateKey });
    const allVisitEvents = [...visitedEvents, ...revisitedEvents].sort((a, b) => a.seq - b.seq);

    // No visits or only one visit = first visit, no delta
    if (allVisitEvents.length <= 1) {
      return null;
    }

    // This is a revisit: use the second-to-last visit event as the
    // "previous visit" baseline for diffing.
    const prevVisit = allVisitEvents[allVisitEvents.length - 2];
    const prevVisitSeq = prevVisit.seq;
    const prevContextSnapshot = prevVisit.payload.context_snapshot || {};

    const scopeKeys = new Set<string>();
    for (let i = 1; i <= this.activeStatePath.length; i++) {
      const def = this.getStateDefinition(this.activeStatePath.slice(0, i));
      if (def?.context_scope) {
        for (const key of def.context_scope) {
          scopeKeys.add(key);
        }
      }
    }

    const changedKeys = this.computeChangedKeys(prevContextSnapshot, this.context, scopeKeys);

    const eventsSince = this.eventStore.query({ sinceSeq: prevVisitSeq });
    const newSinceLastVisit = eventsSince.length;

    return {
      is_revisit: true,
      previous_visit_seq: prevVisitSeq,
      changed_keys: changedKeys,
      new_since_last_visit: newSinceLastVisit,
      context_snapshot: this.computeScopedContext(),
    };
  }

  /**
   * Compute which context keys (restricted to scopeKeys if provided) differ
   * between two context snapshots. Returns an array of {key, previous, current}.
   */
  private computeChangedKeys(
    prevContext: Record<string, any>,
    currContext: Record<string, any>,
    scopeKeys?: Set<string>,
  ): Array<{ key: string; previous: any; current: any }> {
    const changed: Array<{ key: string; previous: any; current: any }> = [];
    const keysToCompare = scopeKeys
      ? Array.from(scopeKeys)
      : Object.keys(currContext);

    for (const key of keysToCompare) {
      const prevVal = prevContext[key];
      const currVal = currContext[key];
      if (JSON.stringify(prevVal) !== JSON.stringify(currVal)) {
        changed.push({ key, previous: prevVal, current: currVal });
      }
    }
    return changed;
  }

  public getVisitHistory(): StateVisitRecord[] {
    return Array.from(this.stateVisits.values());
  }

  public getStateVisitCount(stateKey: string): number {
    const visited = this.eventStore.query({ type: 'STATE_VISITED', state: stateKey });
    const revisited = this.eventStore.query({ type: 'STATE_REVISITED', state: stateKey });
    return visited.length + revisited.length;
  }

  public close(): void {
    this.eventStore.close();
  }
}
