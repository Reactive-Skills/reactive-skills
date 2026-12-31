# Architecture: Reactive Skills Architecture (RSA)

---

## 1. Technology Stack

| Concern | Technology |
|---|---|
| Language & Runtime | TypeScript (ES2022 / NodeNext modules), Node.js ≥ 22.13 |
| Schema Validation | Zod v3.23+ |
| Manifest Parsing | js-yaml v4.1+ |
| Deliverable Projections | Handlebars v4.7+ |
| Sandbox Guard Evaluation | `node:vm` (`vm.createContext`, about 100ms of CPU time) |
| Testing & Verification | Vitest v3.0+, tsx |
| Visual Review | Lavish Editor (Tailwind CSS v4 + DaisyUI v5) |
| Marketing Site | Next.js (`apps/site/`) |

---

## 2. Monorepo Structure

The repository is an **Nx-managed pnpm workspace**. Core packages live under `packages/`; user-facing apps live under `apps/`.

```
reactive-skills/                          # Repo root
├── packages/
│   └── runtime/                          # @reactive-skills/runtime (core engine)
│       ├── src/
│       │   ├── index.ts                  # Public API re-exports
│       │   ├── core/
│       │   │   ├── types.ts              # Zod schemas & TypeScript interfaces
│       │   │   ├── event-store.ts        # Append-only JSONL + SQLite event ledger
│       │   │   ├── jsonl-checkpoint.ts   # Skill-wide byte certificates and chunk verification
│       │   │   ├── guard-evaluator.ts    # node:vm sandbox invariant evaluator
│       │   │   ├── payload-contract.ts   # Authored payload schema, rendering and read-only guard inspection
│       │   │   ├── payload-guard.ts      # Structural preflight before unchanged guard enforcement
│       │   │   ├── guard-module-format.ts # Static ESM/CommonJS check for guardFunction files
│       │   │   ├── judgment-engine.ts    # Decoupled snap-on judgment engine & circuit breaker
│       │   │   ├── judgment-thresholds.ts # Pure threshold resolution & accept/escalate/reject bands
│       │   │   ├── projection-engine.ts  # Handlebars deliverable generator
│       │   │   ├── fsm-engine.ts         # HSM loader, path resolver & bubbling engine
│       │   │   ├── legacy-adapter.ts     # Backward compatibility wrapper for SKILL.md
│       │   │   ├── migration.ts          # Retroactive project migrator & schema upgrader
│       │   │   └── job-manager.ts        # Run isolation, active pointer & job metadata
│       │   ├── vet/                      # Static skill vetting: shared rule set, allowlist, scan engine (@reactive-skills/runtime/vet)
│       │   ├── mcp/
│       │   │   └── server.ts             # Stdio MCP server (reactive-skills-mcp binary)
│       │   ├── telemetry/
│       │   │   ├── server.ts             # Real-time SSE telemetry server
│       │   │   ├── dashboard.ts          # Terminal dashboard renderer
│       │   │   └── types.ts              # Telemetry event types
│       │   ├── sync/
│       │   │   ├── engine.ts             # Workspace sync engine
│       │   │   ├── cli.ts                # Sync CLI entry (reactive-skills-sync binary)
│       │   │   ├── distribution.ts       # Source → central → satellite distribution, provenance state
│       │   │   ├── git-source.ts         # Read-only git plumbing: ref export, branch and dirty state
│       │   │   ├── versions.ts           # SemVer parsing and skill.yaml version comparison
│       │   │   └── types.ts              # Sync types
│       │   └── cli/
│       │       ├── index.ts              # AXI CLI runner (legacy, dev mode)
│       │       └── dev.ts                # reactive-skills-dev binary
│       ├── skills/                       # Synthetic test & verification fixtures
│       │   ├── _test_fsm_skill/          # Generic FSM / HSM fixture with bubbling
│       │   ├── _test_hitl_skill/         # Human-in-the-loop gate fixture
│       │   ├── _test_hsm_skill/          # Hierarchical substate bubbling fixture
│       │   └── _test_legacy_skill/       # Legacy SKILL.md migration fixture
│       ├── examples/
│       │   └── simulate-tdd.ts           # End-to-end execution simulation (pnpm demo)
│       └── tests/                        # Automated Vitest test suites
│           ├── fsm-engine.test.ts
│           ├── fsm-context-scoping.test.ts
│           ├── fsm-rehydration-hardening.test.ts
│           ├── hsm-bubbling.test.ts
│           ├── hitl-gates.test.ts
│           ├── sqlite-event-store.test.ts
│           ├── legacy-adapter.test.ts
│           ├── migration.test.ts
│           ├── job-domain.test.ts
│           ├── job-engine-projections.test.ts
│           ├── job-storage.test.ts
│           ├── mcp-server.test.ts
│           ├── perf-budget.test.ts
│           ├── strict-execution.test.ts
│           ├── telemetry.test.ts
│           ├── rel02-signal-queue-cycle.test.ts
│           ├── public-prose-quality-gate.test.ts
│           └── sync/
├── apps/
│   ├── axi/                              # @reactive-skills/axi — user-facing CLI
│   │   └── src/
│   │       ├── commands/
│   │       │   ├── state.ts              # axi state   — show current FSM state
│   │       │   ├── emit.ts               # axi emit    — emit a signal
│   │       │   ├── events.ts             # axi events  — tail event log
│   │       │   ├── inspect.ts            # axi inspect — full skill inspection
│   │       │   ├── invoke.ts             # axi invoke  — invoke a skill
│   │       │   ├── init.ts               # axi init    — scaffold a new skill
│   │       │   ├── setup.ts              # axi setup   — configure workspace
│   │       │   ├── upgrade.ts            # axi upgrade — migrate legacy SKILL.md
│   │       │   ├── reset.ts              # axi reset   — reset FSM to initial state
│   │       │   ├── jobs.ts               # axi jobs    — manage job isolation
│   │       │   ├── validate.ts           # axi validate — lint skill manifest
│   │       │   ├── vet.ts                # axi vet      — statically scan skills for risky code and hidden content
│   │       │   ├── view.ts               # axi view    — open Lavish visual review
│   │       │   ├── sync.ts               # axi sync    — workspace sync
│   │       │   ├── home.ts               # axi         — dashboard home
│   │       │   └── rebuild-sqlite.ts     # axi rebuild-sqlite — replay JSONL → SQLite
│   │       └── cli/                      # CLI entry point & bootloader
│   └── site/                             # Next.js marketing & documentation site
├── context/                              # Six-File Context domain documentation
├── .agents/                              # Agent operational guides & references
├── .reactive/                            # Runtime skill state (workspace-local, gitignored)
└── skills/                               # (Root-level alias; canonical fixtures live in packages/runtime/skills/)
```

---

## 3. Data Storage & Event Sourcing Model

All state changes and execution data are modeled as immutable, causal events. **Never mutate or delete historical events** — the store is strictly append-only.

```json
{
  "id": "uuid-v4",
  "seq": 4,
  "timestamp": "2026-08-31T06:30:19Z",
  "type": "STATE_TRANSITION",
  "payload": {
    "from": "RED_SPEC",
    "to": "GREEN_CODE",
    "signal": "TEST_RAN",
    "metrics": {
      "transition_duration_ms": 1.151,
      "slice_duration_ms": 0.922,
      "slice_tokens_est": 282
    }
  },
  "causationId": "parent-signal-uuid",
  "state": "GREEN_CODE"
}
```

### Dual Storage Drivers

1. **Streaming JSONL (`.reactive/skills/<skill>/events.jsonl`):** Append-only newline-delimited JSON for CLI inspection, tailing, and human auditability. Rotates at 10 MB into numbered archive segments.
2. **Relational SQLite Driver (`.reactive/skills/<skill>/events.db`):** Native `node:sqlite` providing:
   - `events` table indexed by `seq`, `type`, and `state`.
   - `projections` table for caching live deliverable state.
   - `state_snapshots` table for point-in-time state machine time-travel.
   - ACID transactions for concurrent subagent swarms.
   - WAL mode (`PRAGMA journal_mode=WAL`) for non-blocking reads during writes.

### Job Isolation

Each logical "run" is tracked as a **Job** with its own `jobId`. `JobManager` resolves the active job pointer so multiple concurrent job instances can share a skill directory without state collision.

---

## 4. Integration Modes

Three modes exist — choose based on portability requirements. The runtime itself has no dependency on any specific mode.

### Mode 1 — AXI CLI (recommended, no-install)

`reactive-skills-axi` is the recommended integration path. It requires **no installation** — agents run it directly via `npx -y @reactive-skills/axi@latest <command>`, making it the most accessible option across any agent harness or CI environment without configuration overhead.

```
Agent Turn
  │
  ├─► npx -y @reactive-skills/axi state    → TOON-formatted prompt slice + allowed_tools
  │
  │   [Agent reasons, executes allowed tools]
  │
  └─► npx -y @reactive-skills/axi emit <SIGNAL> [payload]
        │
        ├─ GuardEvaluator.evaluate()   → passes/fails
        ├─ on_exit hooks (skill.yaml)  → executed by FSMEngine on leaving state
        ├─ STATE_TRANSITION event      → written to EventStore
        ├─ on_enter hooks (skill.yaml) → executed by FSMEngine on entering state
        └─ ProjectionEngine.project()  → deliverable sinks rendered
```

### Mode 2 — MCP stdio (portable, integration)

The MCP server exposes `reactive_state`, `reactive_emit_signal`, `reactive_respond_human`, `reactive_inspect`, `reactive_query_events`, and related tools over stdio. Use when the agent harness has native MCP support and the extra tool-call ergonomics are preferable to shell invocations.



### HSM Lifecycle Hooks (`on_enter` / `on_exit`)

State transitions in any integration mode automatically execute lifecycle hooks declared in `skill.yaml`. These are the primary mechanism for automatic context setup and signal emission — not the `ReactiveRuntimeHooks` class.

```yaml
states:
  GREEN_CODE:
    on_enter:
      - signal: SNAPSHOT_TAKEN
        payload: { checkpoint: true }
    on_exit:
      - signal: CLEANUP_TRIGGERED
```

`FSMEngine` executes `on_enter` hooks after entering a new state and `on_exit` hooks before leaving, appending corresponding events to the `EventStore` and potentially triggering further transitions via the signal queue.

---

## 5. Human-in-the-Loop (HITL) State Gates

States can declare explicit human interaction requirements:

```yaml
human_gate:
  type: "choice"            # approval | choice | text | visual_review | form
  tool: "ask_question"      # ask_question | lavish | chat
  options: ["Approve Plan", "Request Changes", "Abort"]
```

- **Suspension:** When entering a state with `human_gate`, the engine logs `HUMAN_GATE_ENTERED` and formats `<human_gate>` directives in the prompt slice telling the agent to collect user input and stop.
- **Reactive Wakeup:** When the human responds (via `ask_question`, Lavish, or CLI `onHumanResponse`), the response is mapped to typed signals (`USER_APPROVED`, `USER_REVISION_REQUESTED`, `USER_REJECTED`), transition guards evaluate, and context variables (e.g. `user_feedback`) are updated.

---

## 6. Critical System Invariants (Forbidden Practices)

1. **NEVER Mutate Historical Events:** The event store is strictly append-only.
2. **NEVER Trust Subjective Claims:** State transitions must be guarded by testable boolean conditions (`exit_code`, schema check, custom JS guard).
3. **NEVER Couple States Directly:** Each state's prompt in `states/*.md` must be self-contained; cross-state data must travel through `context_keys` or the event stream.
4. **ALWAYS Support Bubbling:** Unhandled events in child substates must escalate to ancestor states.
5. **NEVER Scan Full Event History in Hot Paths:** Use indexed SQLite queries or the in-memory `activeStatePath` pointer; never call `getAll()` on every turn.

### Context Scoping

States can declare an optional `context_scope` array to limit which `context_keys` are included in the prompt slice for that state. This reduces token cost on revisits and enables delta-aware delivery:

- **First visit:** `contextDelta` is `null`; `scopedContext` contains only scoped keys.
- **Revisit:** `contextDelta` includes `is_revisit`, `previous_visit_seq`, `changed_keys` (scoped keys that changed), and `new_since_last_visit`.
- The MCP `reactive_state` response includes `formattedXml`, `scopedContext`, `contextDelta`, and `isRevisit` fields alongside state, run, tool, and execution metadata.
- `formattedXml` contains the state instructions and transition contracts once; the compact JSON has no separate raw `promptSlice` field and omits the full recorded `context` by default.
- Every state fetch includes the current scoped context, including a fresh session re-fetching an existing run after transcript compaction.
- Clients that need the full recorded context can pass `include_full_context: true` to `reactive_state`; the response then adds `context` alongside `scopedContext` and the single `formattedXml` prompt.
  `reactive_context_prepare` uses the same compact state delivery under its `context` field.
- MCP state delivery includes `metrics.slice_tokens_est`, estimated as `ceil(UTF-8 bytes of the complete compact response text / 4)`, including JSON escaping and metadata.
  This is a byte heuristic, not a tokenizer count, and excludes MCP JSON-RPC framing and tool definitions.
  Core `PromptSlice.metrics` starts with an XML-byte estimate.
  MCP serialization updates the live engine's latest slice metrics so its next transition can record the delivered response estimate.
  Without transport serialization, core metrics remain XML-only and do not represent AXI output.

### Negotiated complete state view

`state.compact_v1` advertises additive state output selection.
`core/state-view.ts` builds and renders the shared view for SDK, MCP state/context preparation, AXI invoke/state/emit, and development CLI JSON/XML.
Existing formats remain selectable by default; compact clients explicitly select `output: "compact-v1"` or `--output compact-v1`.
The view carries the unchanged rendered prompt, the full current scoped context, leaf-to-root contracts without deduplicating same-named signals (exact guards, or authored requirements where a transition declares a [payload contract](../docs/payload-contracts.md)), tools, run ID and sequence.
Active human gates, pending judgment approvals, model hints, strict counters, and signal receipt refusal/decision metadata appear when applicable.
MCP full-context opt-in replaces scoped context in the compact format; it retains the existing legacy behavior in the legacy format.
The shared bootloader and compact policy require re-fetching the same run after transcript compaction without synthesizing transitions or approvals.
Write-tool and turn-end gating for Claude Code, Codex and Cursor is provided by the protocol guard hook (`setup --hooks`, `docs/protocol-guard.md`); other host tool interception and automatic compaction reinjection require a separately implemented adapter.
The latest signal refusal (guard or evidence verification) survives recovery through the already loaded replay delta and an in-memory cache; a subsequent signal supersedes it.

### MCP continuation delivery

After negotiating `state.continuation_v1`, MCP emit and human-response tools accept `return_view: "compact-v1"` and return the original receipt/anchor beside one complete current view.
`mcp/continuation-response.ts` queues same-process MCP mutation work per immutable run and counts original deliveries through `recordStateDelivery()`.
Keyed submissions persist receipt metadata and the original view anchor; retry views may be newer, but retries add no delivery, transition or refetch execution event.
A recovered view without a prior delivery records one local SQLite credit per run and view sequence, outside the run version, so a concurrent pending guard remains valid.
Strict counters and bounded refetch accounting include these credits; an original keyed delivery absorbs its matching credit, and signal/transition boundaries reset older credits.
Credits survive local reopen/snapshot/replay and are omitted from event exports and JSONL rebuilds.
`mcp/human-response.ts` retains existing human signal precedence and keeps judgment approval in the interactive CLI.
Legacy receipt defaults, guards, lifecycle draining, projections and bounded compaction refetch semantics remain intact.
See [the response contract](../docs/mcp-continuation.md).
