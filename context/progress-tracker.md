# Progress Tracker: Reactive Skills Architecture (RSA)

## Umami tracked hostname inventory

The site tracker's `data-domains` now lists every hostname that serves the public site: `reactive-skills.com`, `www.reactive-skills.com` and `reactive-skills.github.io`, which both answer 301 to the canonical host.
The domain list lives only in `analytics.config.json`; the tag renders it as a comma-separated attribute.
`analytics.test.js` holds that hostname table and fails when the configuration or the `/privacy/` wording omits a serving hostname.
Changed files: `apps/site/src/lib/analytics.config.json`, `apps/site/src/app/privacy/page.js`, `apps/site/tests/analytics.test.js`, `docs/analytics.md` and this tracker.
Validation: the three analytics tests fail before the configuration change and the full 127-test site suite passes after it; a root-site export renders both hostnames in `data-domains` and in the privacy wording.

## Protocol guard hooks and exit check

The runtime only governs agents that call it, so enforcement moved to two points the agent does not choose: harness hooks and a merge-boundary check (`docs/protocol-guard.md`).
Every AXI and MCP view delivery now writes a per-host-session receipt (`runs/<run>/delivery/<session>.json`, `core/delivery-receipt.ts`) keyed by the session id the host exports (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`), or `_anon.json` with a 10-minute window otherwise; `emit --view-seq` refuses a stale view.
`apps/axi/hooks/reactive-skills-guard.sh` (bash + jq, fail-open) denies write-tool edits and blocks the first turn end while a workspace job is unacknowledged, protects hook config, runtime state, bundles and guard state while engaged, records skills loaded through the Skill tool or a `/name` prompt, and honours `/reactive-guard off <reason>` and a TTY-only workspace grant (`guard off`). `setup --hooks` installs it at user level for Claude Code, Codex (`apply_patch` verified live) and Cursor (from its docs; stop cannot block).
`park` and `abandon` record `JOB_PARKED` / `JOB_ABANDONED`; `JOB_PARKED` and `ARTIFACTS_SEALED` are view bookkeeping, so they do not move the view anchor.
`export-run` seals a finished run's governed files and writes a hash-chained bundle to `.reactive-governance/attestations/<run_id>/` (chain computed at export, not in the live ledger); `verify-change` reads `.reactive-governance/governance.yaml` from the base commit, requires a valid bundle added in the change for every governed path, compares sealed hashes with head bytes, and re-executes declared checks shell-free on a clean head checkout. No map at base means nothing is governed. Human-gate events are informational only.
Changed files: `packages/runtime/src/core/{delivery-receipt,protocol-guard,governance,fsm-engine}.ts`, `mcp/server.ts`, `index.ts`; `apps/axi/src/commands/{job-decisions,guard,export-run,verify-change,setup-hooks,setup,state,invoke,emit,approve}.ts`, `cli/{commands,index}.ts`; `apps/axi/hooks/`; tests under `apps/axi/tests/guard/` and `packages/runtime/tests/delivery-receipt.test.ts`; docs, CI template, repository map, integration modes, architecture, README and `PERFORMANCE-STANDARDS.md`.

## Telemetry dashboard lists every known workspace

The `dashboard` broker read only the caller directory's `.reactive/skills`, so jobs recorded in other project workspaces (the normal result of workspace binding) never reached the catalog.
`TelemetryBroker` now accepts `workspaceDirs` beside `workspaceDir`, identifies each target by workspace root plus skill and job so duplicates across roots are all listed (caller root first), and each catalog job, state response and event envelope reports its `workspaceRoot`.
`/state` takes an optional `workspaceRoot` and the `/events` filter accepts `target=[<workspaceRoot>/]<skillId>/<jobId>`; an omitted root resolves to the first root in order, so existing single-root URLs keep working. The site dashboard selects, tracks and keys cards by workspace root and labels each job with its folder. The existing duplicate-key test changed meaning from first-root-wins to one entry per root.
`dashboard` passes the known roots (caller stores first, then ancestors and recorded roots) unless `--workspace` or `WORKSPACE_DIR` selects one store, re-reading them while it runs so a project's first run after startup is listed; the telemetry page shows each job's workspace.
Periodic catalog refreshes back off to six times their own duration, which cut a 144-job, 35-root catalog request over a slow drive mount from about 21s to 0.6s; a request naming an unknown target forces one rate-limited refresh so a job created just before it is found instead of answering 404.
A failing root, job or root provider is skipped with one warning per target and the other roots still refresh and prune; `dashboard` no longer crashes at startup on a damaged workspace catalog.
CORS is now an allowlist (`https://reactive-skills.com`, `http://localhost` and `http://127.0.0.1` on any port) with `Vary: Origin` and no CORS headers for other origins; the old wildcard assertion changed meaning. The broker opens every store read-only (legacy JSONL-only stores no longer get `runs/<job>/{artifacts,logs}` created in recorded workspaces), isolates failures per skill as well as per root and job, and the site labels each workspace with its shortest unique path suffix.
The tail poll now queries only targets with a connected SSE client (the first subscriber seeds the cursor, so nothing is replayed or dropped) and logs a failing poll once per target.
The broker also refuses (403) any request whose `Host` header is not `localhost`, `127.0.0.1` or `[::1]`, before CORS or routing, to block DNS rebinding; `--host 0.0.0.0` is therefore reachable only through a loopback name. The single-job `TelemetryServer` still sends wildcard CORS and was left unchanged because its CORS contract is documented and tested.
Changed files: `packages/runtime/src/telemetry/broker.ts`, `types.ts`, `core/job-manager.ts`; `apps/axi/src/commands/dashboard.ts`, `workspace-binding.ts`; `apps/site/src/features/telemetry/MultiJobTelemetryDashboard.jsx`; broker and dashboard regression tests; README, runtime and AXI READMEs, site telemetry docs, `docs/workspace-binding.md`, spec 0005 and `PERFORMANCE-STANDARDS.md`.

## Explicit AXI workspace binding

AXI selects one canonical workspace at the CLI boundary before opening a runtime store.
`--workspace` takes precedence over `WORKSPACE_DIR`; subsequent commands discover recorded roots through a per-user root catalog and legacy ancestor stores.
A store containing the caller's directory wins over other cataloged stores (reported as `other_workspace_stores`); `reset` refuses stores outside the caller's directory without an explicit root; new runs never start in another project's store, and only competing matches outside the caller's stores require an explicit root. Named `state` and `emit` calls cannot bootstrap unknown jobs, and `context.workspace_root` remains descriptive.
Without `--job`, AXI commands that can start or change a run (`state`, `emit`, `approve`, `evidence`, `rebuild-sqlite`) use only a store that contains the caller's directory. When runs exist only elsewhere they fail, change nothing, and list `invoke` for the current folder and `--workspace` for the others; named jobs and read-only commands still reach other stores (#157).
Commands that report an error exit with 1 instead of 0, and `emit` exits with 3 when the run does not accept the signal. An unknown signal gets a `refusal_reason` with the accepted signals, added by the CLI; the engine still treats it as a no-op (#159).
`inspect` reads the manifest without starting a run, lists substates by full name, shows guard functions and `judgment:<type>` next to guard expressions, and prints `version` and `schema_version` separately with the same counts as `validate` (#160).
`validate` warns when an inline guard reads a `context` name that `skill.yaml` does not declare, set, or mention as `contextUpdates.<name>`, and suggests a close match. A refusal from an inline guard ends with the context values it could not find (#158).
The first next step after `init` is to edit the `SKILL.md` description. `validate` warns when `STATECHART.md` does not mention a state or signal from `skill.yaml`; it compares names only and skips `BYPASS_DETECTED` (#161).
Inline guards, executable criteria and runtime action expressions run through `core/expression-sandbox.ts`, which repeats a timed-out expression that used little CPU time, so a busy machine no longer refuses a valid signal (#171).
Job metadata now records optional `workspaceRoot`, preserving existing jobs without the field.
Legacy text and compact JSON include workspace diagnostics, and job rows include each recorded root.
The subdirectory emit regression from issue 26 is covered alongside all six issue 14 acceptance criteria.

Changed files: `apps/axi/src/workspace-binding.ts`, `workspace-context.ts`, `args.ts`, `cli/index.ts`, `commands/jobs.ts`, `events.ts`, `reset.ts`, `view.ts`, `dashboard.ts`, `rebuild-sqlite.ts`; `packages/runtime/src/core/types.ts`, `job-manager.ts`; `apps/axi/tests/commands/workspace-binding.test.ts`; `packages/runtime/tests/workspace-metadata.test.ts`; `packages/runtime/scripts/transport-benchmark/fixtures/expected-bytes.json`; `docs/workspace-binding.md`, `apps/axi/README.md`, `PERFORMANCE-STANDARDS.md` and this tracker.
Validation: 19 installed-CLI workspace regressions (review rounds add caller-store preference, new-run placement, reset refusal outside the caller store and manifest-name binding for jobs and reset) and the full AXI suite pass (404 passed, one existing skip); four runtime metadata tests also passed.
The normalized AXI trace adds 119 diagnostic bytes per operation; MCP/SDK expectations and the historical baseline remain unchanged.
Small argument-parser extractions reduce touched job/telemetry orchestration below the CC 30 ceiling; new workspace orchestration measures CC 15.
The full runtime run passes 1,097 tests and fails only the existing host-local timing assertion in `perf-budget.test.ts:169`; its test and thresholds remain unchanged, with CI designated the final check.
Both package builds and documentation/prose gates pass.
Pipeline validation is pending.

## Agent-first site entry paths

- Homepage hero, header, early start paths and closing CTA now lead to using a skill or creating one with an agent; use/create paths and registry details offer copyable prompts.
- Registry details retain installation and optional statecharts, replace manual AXI commands and duplicate MCP configuration with docs links, and offer skill-manager from the no-results state.
- Quickstart opens with the use/create choice, missing-requirement discovery and plan approval; existing runtime commands remain in explicitly optional sections.
- Runtime examples identify their simulated interaction; the live telemetry deck adds an agent prompt and keeps event viewing and its form for answering a gate the agent paused on. A blog next-step sentence also directs readers to their agent.
- Updated `CommandBlock.jsx`, `CodeBlock.jsx`, shared `lib/skillPrompts.js` and performance budgets for copyable text prompts; `agentFirstCopy.test.js` checks rendered homepage, registry, empty-search, live-tab, mods and blog output for manual runtime instructions, allowing docs and optional manual sections.
- The quickstart installation test now requires an agent prompt in the first path and preserves invocation coverage in the optional manual section; the trust and Node-floor guarantees remain intact.

Changed files: `apps/site/src/features/landing/Hero.jsx`, `LandingPage.jsx`, `StartPaths.jsx`, `QuickstartCta.jsx`, `RuntimeDemo.jsx`, `RunDemo.jsx`; `apps/site/src/features/registry/SkillDetailView.jsx`, `SkillCatalog.jsx`; `apps/site/src/features/telemetry/LiveTelemetryDeck.jsx`; `apps/site/src/components/common/CommandBlock.jsx`, `CodeBlock.jsx`; `apps/site/src/components/site/SiteHeader.jsx`; `apps/site/src/app/registry/page.js`; `apps/site/src/lib/skillPrompts.js`; `apps/site/src/infrastructure/content/docs/quickstart.js`; the two blog post sources and `content/blog/introducing-reactive-skills.md`, which the site renders; `apps/site/tests/agentFirstCopy.test.js`, `commandBlockWrap.test.js`, `quickstart.test.js`; this tracker and `PERFORMANCE-STANDARDS.md`.

Validation: 122 site tests, the production site build, runtime build, docs/prose checks and changed-file lint pass.
Playwright checked 12 route/theme/width cases, exact copied prompts, no-results creation and the optional manual reference; screenshots cover 390 and 1440 px in light and dark.
Full-site lint findings are confined to unchanged files.
Local runtime runs showed intermittent performance-budget assertions and one discovery timeout; focused performance tests also passed here and on a pristine main checkout.
Runtime tests remain unchanged; CI validation is pending.
## Bootloader retrieval guidance

`packages/runtime/src/core/bootloader.ts` now requires a working retrieval alternative or a precise prerequisite/failure report, introduces progressive disclosure before policy, and keeps context-routing fallback inside requested skill execution.
Bootloader guidance version 1.0.1 is returned through MCP/AXI; existing migration regenerates references, sync mirrors source bytes, and AXI validation diagnoses stale copies rather than rewriting them.
`createReactiveSkillDescription` supplies the discovery hint for the description field of both AXI init and the migration scaffold for a missing SKILL.md (authored descriptions are preserved); runtime `bootloader.test.ts` covers direct, inserted and replaced references, with MCP/AXI bootloader version checks, plus AXI init and missing-SKILL.md migration frontmatter parsing.
`PERFORMANCE-STANDARDS.md` records local generation budgets; no runtime transition, transport or output-default behavior changes.
Local verification passed both package builds, 1,093 runtime tests, 389 AXI tests (one existing skip), documentation/prose gates and the unchanged offline transport byte baseline.

## 🚀 Released

| Package | Version | Status |
| :--- | :--- | :--- |
| `@reactive-skills/runtime` | v0.17.2 | ✅ Published |
| `@reactive-skills/axi` | v0.17.2 | ✅ Published |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.18.0 | ✅ Published (`docs/specs/0020-v0.18.0-release-preparation.md`) |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.22.0 | 🧪 Breaking 0.x minor release candidate; workspace binding, multi-workspace dashboard, local-only telemetry broker and receipt path migration notes in `docs/releases/v0.22.0.md` |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.21.0 | ✅ Tagged `v0.21.0`; MCP default migration notes and measured results in `docs/releases/v0.21.0.md` |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.20.0 | ✅ Tagged `v0.20.0`; breaking changes and migration checklist in `docs/releases/v0.20.0.md` |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.19.0 | 🧪 Candidate prepared (`docs/specs/0022-v0.19.0-release-preparation.md`) |
| `@reactive-skills/runtime`, `@reactive-skills/axi` | v0.17.3 | ✅ Published (`docs/specs/0018-v0.17.3-release-preparation.md`) |

---

## 🧭 Milestone: v0.5.x — Core HSM Runtime (Shipped)

| Slice | Archetype | Status |
| :--- | :--- | :--- |
| FSM Engine (state loading, path resolution, bubbling) | Core | ✅ Done |
| EventStore (JSONL + SQLite WAL dual driver) | Core | ✅ Done |
| GuardEvaluator (node:vm sandbox, custom JS guard files) | Core | ✅ Done |
| ProjectionEngine (Handlebars deliverable sinks) | Core | ✅ Done |
| RuntimeHooks (pre/post-turn interceptor) | Core | ✅ Done |
| LegacyAdapter (zero-touch SKILL.md wrapper) | Core | ✅ Done |
| MCP Server (reactive_state, reactive_emit_signal, etc.) | Integration | ✅ Done |
| AXI CLI (state, emit, events, inspect, invoke, init, setup, reset, jobs, validate, view, sync, rebuild-sqlite, upgrade) | CLI | ✅ Done |
| HITL Gates (human_gate, ask_question, lavish, USER_* signals) | Core | ✅ Done |
| HSM Bubbling (leaf → ancestor event propagation) | Core | ✅ Done |
| Job Isolation (JobManager, active job pointer) | Core | ✅ Done |
| Migration Engine (retroactive schema upgrader) | Core | ✅ Done |
| Telemetry Server (SSE, dashboard) | Ops | ✅ Done |
| Workspace Sync Engine | Ops | ✅ Done |
| Sync from a git ref (`ref` in `sync.json`, `--ref`), SemVer downgrade refusal (`--allow-downgrade`), working-tree branch and dirty warnings, per-skill source provenance in `sync-state.json` (#40) | Ops | ✅ Done |
| Context Scoping & Delta Delivery | Core | ✅ Done |
| Compact MCP state delivery: one XML prompt, scoped context, opt-in `include_full_context`, and UTF-8 response estimates (`src/mcp/state-response.ts`, `server.ts`, `core/fsm-engine.ts`, `core/types.ts`; `mcp-lean-state.test.ts`, `mcp-context-prepare.test.ts`; `context/architecture.md`, `PERFORMANCE-STANDARDS.md`, runtime changelog) | Runtime / MCP | ✅ Verified: 611 runtime tests, 310 AXI tests, both builds, docs and prose gates |
| Strict Execution Mode (bypass detection, idle-turn limit) | Core | ✅ Done |
| Performance Budget Tests (P0/P1 latency assertions) | Quality | ✅ Done |
| Signal Queue Cycle Guard (REL-02, MAX_QUEUE_DRAIN_DEPTH) | Core | ✅ Done |
| Public Prose Quality Gate | Quality | ✅ Done |

---

## ⚙️ Milestone: v0.6.x — Performance & Documentation Polish (Active)

Experimental runtime-executed states are implemented in `packages/runtime/src/core/runtime-actions.ts` (schema, validation, pure decider, ledger fold) and `runtime-action-executor.ts` (executor port and shell-free local adapter), wired through `types.ts`, `fsm-engine.ts`, `runtime-capabilities.ts` (`state.runtime_actions`), `index.ts`, MCP `server.ts` and AXI `commands/state.ts` / `invoke.ts`.
`runtime-actions.test.ts` covers the decider, validation, the four interruption points plus a killed process, strict MCP delivery accounting, shell-free argv and path containment; `skill-vet.test.ts` covers the new `guard/runtime-command` vet rule.
Prototype fixtures for tdd-refactor and test-coverage-gate live in `packages/runtime/tests/fixtures/runtime-actions/` with provenance; `docs/runtime-actions.md` holds the contract and the measured table, and `PERFORMANCE-STANDARDS.md` the budgets.
The table was re-measured after `main` adopted workspace-relative receipt paths and the shorter bootloader.
The variants deliver less than the main runtime on both skills but more than flat on both; no other saving is claimed.

Explicit shallow non-empty judgment preconditions are implemented in `packages/runtime/src/core/judgment-input.ts` as `precondition.non_empty.context_paths` / `payload_paths`, retaining existing presence/type checks and the bounded judgment cascade.
`judgment-nonempty-preconditions.test.ts` covers missing/blank/empty values, non-empty values, zero/false, manifest-seeded null/[] defaults, refusal replay/snapshots, idempotent replay and subsequent evidence updates; existing guarantee tests remain unchanged.
AXI `inspect-judgment-input.test.ts` covers read-only, content-free inspection through the shared runtime API, with the inspection complexity annotation updated in `judgment-input-inspection.ts`.
The runtime README, `docs/specs/judgment-input-selection.md` and `PERFORMANCE-STANDARDS.md` describe the additive contract and its checked-value cost.
Caller complexity annotations in `judgment-engine.ts`, `guard-evaluator.ts` and `fsm-engine.ts` account for checked string bytes/object keys without changing cascade, guard or FSM behavior.
Local validation passed 1,014 runtime tests, 387 AXI tests (one existing skip), both package builds and documentation/prose gates; new helper CC measures 2–6 and preparation CC 12.

Optional transition payload contracts and targeted guard inspection are implemented in `core/payload-contract.ts`, `payload-guard.ts`, `types.ts`, `fsm-engine.ts`, `state-view.ts`, `runtime-capabilities.ts`, `index.ts`, MCP `server.ts` and AXI `commands/guard-inspection.ts`, `inspect.ts`, `cli/commands.ts`.
The shared compact/XML renderer retains exact legacy guard fallback and owning-state order; structural checks precede unchanged guards and preserve ancestor fall-through, evidence and refusal events.
`payload-contract.test.ts` and AXI `guard-inspection.test.ts` cover typed inputs, incomplete contracts, declaration drift, replay/snapshots and read-only contained source inspection.
`scripts/benchmark-payload-contracts.ts`, `docs/payload-contracts.md`, the runtime README, authoritative changelog and `PERFORMANCE-STANDARDS.md` document the API and measured net cost including inspection.
Authored contracts render one short line per field with an `inspect guard` pointer; refusal hints and evidence sources appear only in refusals and inspection.
The pinned short TDD view shrinks from 1,552 B to 1,549 B with the authored contract (1,883 B including one inspection); the 37 B guard bounds the saving, so the 820 B design estimate is not reached and no universal savings claim is made.
`payload-contract.test.ts` also covers a run-version conflict during contract-guarded evaluation.
Local validation passed 990 runtime tests and 386 AXI tests (one existing AXI skip), both package builds and the documentation/prose gates; new contract/evaluation helpers, the targeted MCP handler and the AXI guard helper have 100% measured branch coverage.

AXI and MCP expose bounded local evidence import, explicit verified reads and an optional `evidence.reference_submission` capability.
`core/evidence-submission.ts` shares explicit field binding and keyed retry handling between AXI `commands/evidence.ts` / `commands/emit.ts` and MCP `server.ts`.
Imports return compact receipts; folded import-and-emit records immutable references through the existing SDK resolver, preserving guard/judgment/projection and export behavior.
`apps/axi/tests/commands/evidence.test.ts`, `evidence-cli.test.ts` and runtime `mcp-evidence.test.ts` exercise both real interfaces, paths with spaces, JSON, escaped field pointers, denial, malformed/damaged/cross-run references, semantic judgment content, inline compatibility, concurrent submissions and lost-response retries.
Import parser errors suppress content snippets; malformed AXI `--evidence` bindings and read receipts fail as `VALIDATION_ERROR` before the run opens; both package builds, 765 runtime tests, 357 AXI tests and documentation/prose gates pass locally.
`docs/evidence-registry.md`, `apps/axi/README.md`, `.agents/references/repository-map.md`, CLI command help and `PERFORMANCE-STANDARDS.md` describe the transport contract and budgets.

The runtime SDK evidence registry is implemented: `evidence-store.ts` defines the selected-run storage port and atomic local adapter, and `evidence-resolver.ts` limits materialization to manifest-declared fields.
`event-store.ts` bundles immutable evidence with run exports; `fsm-engine.ts`, `projection-engine.ts`, `types.ts`, `runtime-capabilities.ts`, and `index.ts` connect verification, replay and SDK discovery.
`evidence-registry.test.ts` exercises inline/reference parity, replay/snapshots, projection, bundle restore, tamper/missing content, scope, registration races, interrupted publication and concurrent registrars without changing existing guarantee assertions.
`docs/evidence-registry.md` documents the SDK contract, limits and retention rules; `PERFORMANCE-STANDARDS.md` budgets the new O(evidence bytes) storage operations.
The repository map lists both evidence modules.
Signal declarations validate referenced media before context-update projection, so expanding an update cannot bypass its field contract.
Run exports with declarations bundle only committed references (without them, every registration is bundled and any damage fails) and report damaged unreferenced registrations (e.g. behind a refused signal) instead of aborting; the local store resolves its artifacts directory against the real workspace path, so symlinked workspaces work.
Local validation after the MCP state-response integration passed both package builds, 699 runtime tests, 310 AXI tests, and documentation/prose gates.

| Slice | Archetype | Status |
| :--- | :--- | :--- |
| Exact offline transport-cost fixture (`packages/runtime/scripts/transport-benchmark/`, pinned public TDD files, historical and current deterministic byte baselines, real MCP/SDK/cold AXI trace, ledger/visit/input/artifact accounting, persisted post-transition totals, strict recovery-context equality); regression coverage including canonical predicate refusal in `packages/runtime/tests/transport-benchmark.test.ts` and `packages/runtime/tests/transport-benchmark-axi-failures.test.ts`, budgets in `PERFORMANCE-STANDARDS.md`; no runtime capability or default changes | Quality | ✅ Done |
| Accepted-context replay (`packages/runtime/src/core/fsm-engine.ts`): initialization and transition patches record ordered lifecycle and accepted signal assignments, with records-only replay for older ledgers, whose hook-assigned context depends on their snapshot; strict bypass preserves its state-only behavior; `packages/runtime/tests/fsm-replay-equivalence.test.ts` covers full/snapshot/delta recovery, snapshot interruption, changed manifests, refusals and all 21 pinned public catalog manifests in `tests/fixtures/public-catalog.json`; benchmark exception removed in `scripts/transport-benchmark/sdk.ts` and `tests/transport-benchmark.test.ts`, with README and baseline finding updated; budgets in `PERFORMANCE-STANDARDS.md` | Runtime / Recovery | ✅ Verified: 837 runtime tests, 310 AXI tests, both builds, docs and prose gates; canonical and legacy catalog recovery checks |
| Decoupled Judgment Engine & Snap-On Adapters (`JudgmentPort`, `CircuitBreaker`) | Core | ✅ Done |
| Opt-in nested `payload_paths`, explicit required context, declarative payload preconditions, content-free input inspection/audit and approval identity (`judgment-input.ts`, `judgment-engine.ts`, `guard-evaluator.ts`, `fsm-engine.ts`, `types.ts`, `runtime-capabilities.ts`, runtime exports; AXI `inspect.ts`, `judgment-input-inspection.ts`, `judgment-contracts.ts` and `cli/commands.ts`); `judgment-payload-selection.test.ts`, `judgment-input-persistence.test.ts`, `inspect-judgment-input.test.ts`, `validate-judgment-input.test.ts`, `docs/specs/judgment-input-selection.md`, runtime/AXI READMEs, `.agents/references/repository-map.md` and `PERFORMANCE-STANDARDS.md` | Runtime / AXI | 🧪 Implemented; 707 runtime assertions and 314 AXI assertions passed, both builds/docs/prose passed; repeated timing-sensitive baseline failures block a final combined runtime gate |
| Opt-in whole-cascade judgment deadline, explicit same-adapter retry permission, cancellation, aggregate/refusal and per-attempt latency, SDK client reuse, and `judgment.total_deadline` capability (`judgment-engine.ts`, `judgment-execution.ts`, `guard-evaluator.ts`, `types.ts`, `runtime-capabilities.ts`); `judgment-deadline.test.ts`, `judgment-client-lifecycle.test.ts`, `judgment-deadline-persistence.test.ts`, `docs/specs/0023-judgment-deadlines.md`, `.agents/references/repository-map.md` and `PERFORMANCE-STANDARDS.md` | Core | ✅ Done |
| Semantic Model Capability Tiers (`StateModelDefinition`, `<model_contract>`) | Core | ✅ Done |
| Judgment probability thresholds (`min_probability`, `escalate`, `judgment.probability_thresholds`, guard contract drift checks in `validate`) | Core | ✅ Done |
| Scoped Jev judgment context (`context_paths`, `include_payload`, `judgment.context_paths`, `contextSent` in `GUARD_EVALUATED`, path checks in `validate`; `docs/specs/0021-judgment-context-paths.md`, #24) | Core | ✅ Done |
| TSDoc `@Tier / @Complexity / @CRAPScore` annotations on hot-path methods | Quality | ⏳ Queued |
| Automated CC/CRAP gate in CI (`check:complexity` script) | Quality | ⏳ Queued |
| Context doc synchronization (architecture, progress tracker, project overview) | Docs | ✅ Done |
| Skill identifiers: `jobs` and `reset` resolve a skill path, directory name, or manifest name to the manifest-keyed run store; `reset --job` fails for an unknown run; approve and bypass-recovery hints name a resolvable skill (#45, #65 item 1) | AXI | ✅ Done |
| Static skill vetting: `reactive-skills-axi vet <skill\|dir>` and a shared rule set in the runtime (`@reactive-skills/runtime/vet`) for risky APIs, prompt injection, hidden content, encoded blobs, and download-and-execute steps, with `--fail-on`, a reviewed allowlist, and `docs/vetting.md` (#33, Reactive-Skills/skills#20) | Core / AXI | ✅ Done |
| Mixed legacy/runs store: legacy snapshot, projection and watermark rows follow the run that owns the legacy events (no more `FOREIGN KEY constraint failed`), `invoke` opens the ledger before registering a job and a store that cannot be opened fails with its path and a recovery command, `jobs` lists each job once (#43) | Core | ✅ Done |
| `invoke --payload` rejects a `{"contextUpdates":{...}}` wrapper with a message naming the flat initial-context shape and creates no job; invoke and emit usage text and the CLI docs state each command's payload shape (#44) | AXI | ✅ Done |
| Incremental JSONL mirror on append: rows newer than the skill-wide certified `ledger_seq` only, with bounded partial-chunk hashing; full reconcile retained for uncertain opens and explicit repair; `transition_total_ms` (persisted transition, snapshot save and projections) persisted in a `TRANSITION_COMPLETED` event and used by the `PERF_DEGRADATION` alarm; `transition_duration_ms` kept as the pre-persistence portion | Core | ✅ Done |
| Verified JSONL open checkpoint: generation/schema/global boundary, ordered segment inventory, lengths and SHA-256 chunk digests; clean opens verify every byte without full historical object reconciliation; canonical tail catch-up, repair fallback, rotation and lifecycle invalidation (`core/event-store.ts`, `core/jsonl-checkpoint.ts`, `ledger-open-checkpoint.test.ts`, `PERFORMANCE-STANDARDS.md`, `context/architecture.md`, `.agents/references/repository-map.md`) | Core | ✅ Verified: 658 runtime tests, 310 AXI tests, both builds, docs and prose gates |

---

## 🌐 Site

The mods gallery now uses three reproducible 2× PNGs for the bq-vitals status line, live `/flow` map and `/flow-plan` trace.
`apps/site/src/features/mods/images/capture.mjs`, `capture-host.mjs`, `capture-input.json`, `capture.css`, the bundled font/license and the adjacent README record the public catalog source and regeneration procedure.
The capture invokes actual mod hooks over real guarded `release-notes` runtime transitions with explicitly labeled example clock and usage data.
`apps/site/src/app/mods/page.js` supplies descriptive alt text, intrinsic dimensions and full-size links; `apps/site/tests/modsScreenshots.test.js` reproduced the original low-resolution/missing assets before replacement and enforces the resolution/size budget.
`PERFORMANCE-STANDARDS.md` records the offline authoring and static rendering budgets.
The capture now draws seam-free duration rectangles and arranges the live-map state list beside its plan to remove the unused right-hand area; all three images are regenerated for visual review before the next validation round.

| Slice | Archetype | Status |
| :--- | :--- | :--- |
| Adoption homepage, measured registry stats, registry and blog layout, telemetry nav, guide merge (`docs/specs/0013-site-adoption-ux.md`) | Site | ✅ Done |
| Quickstart opens with a published skill (#61), Node engine floor raised to >=22.13.0 for `node:sqlite`, quickstart expected outputs matched to the CLI | Site | ✅ Done |
| Hero command tabs keyboard support (arrow keys, Home/End, roving tab stop) and a long-form blog prose variant (#55, #63) | Site | ✅ Done |
| Quickstart install step carries a skill trust note pointing to `SECURITY.md` (guard code runs with full process privileges; #34, #33) | Site | ✅ Done |
| Site production type-check excludes `apps/site/tests` (TS6059 from #72 had failed every deploy since 2026-10-05); CI now builds the site; authoring docs state guard module formats (#10) | Site | ✅ Done |
| `validate` checks guardFunction module format without importing the guard; runtime load failures name the file and the fix (#10) | Runtime, AXI | ✅ Done |
| Umami page-view analytics (tracker only, no recorder, Do Not Track honored) with a `/privacy` disclosure and footer link (`docs/analytics.md`) | Site | ✅ Done |
| Site leads skill creation with the `skill-manager` agent prompt (landing "Create a skill" row and `/docs/authoring`), with `axi init` as the terminal alternative | Site | ✅ Done |
| Run-history redesign: dark and light Flight Recorder palettes, mono display face, full-width hero with a scroll-driven run tape of real `tdd-refactor` states, sortable registry log replacing card rows, splitting SKILL.md tape; card rows, eyebrows and section numbers removed; tokens keep `--phino-*` names (`lib/landing/flightRecorder.js`) | Site | ✅ Done |
| Statechart expanded viewer: near full viewport overlay, readable-first opening at the larger of fit and actual size, actual-size zoom percentage with a 400 percent maximum and Fit always reachable below 50 percent, wheel, pinch, drag, arrow-key pan, Fit, source view, copy, focus return, scroll lock, and live active-state highlighting (`docs/specs/0023-state-machine-viewer`) | Site | ✅ Done |
| Visual refresh, foundation: new light and dark token values under the same `--phino-*` names (plus surface-sunken, signal-on, grid, hero, paper and lime), self-hosted Space Grotesk, DM Sans and JetBrains Mono via `next/font`, restyled header, footer, logo mark and theme switch with every link kept, global focus outline, skip link; `tests/tokenContrast.test.js` holds text tokens at 4.5:1; site budgets in `PERFORMANCE-STANDARDS.md` | Site | ✅ Done |
| Visual refresh, homepage: hero with a pre-encoded AVIF/WebP render (explicit 1536x1024) and the `axi setup` connect command, run tape kept under the hero (now scroll-tracked by its own position), interactive runtime example, failing-run demo kept, registry list with a check-kind filter and detail panel (every row links to `/registry/<slug>/`, headline counts from `getStats()`), before and after band, principles band, start paths, boundaries kept, closing CTA; sortable registry log and SKILL.md split tape replaced; `tests/homePage.test.js` ties the headline counts and registry links to the build-time registry | Site | ✅ Done |

---

## 🗺️ Backlog Release Roadmap (`docs/scope/backlog-release-roadmap.md`)

> `setup` now registers `@reactive-skills/axi@<installed version>` (or the global install's absolute script) and rewrites bare-alias, unpinned, and stale entries.

| Train | Version | Scope | Status |
| :--- | :--- | :--- | :--- |
| R1 | v0.17.0 | Probability thresholds, guard contract lint, security policy (#23, #25) | ✅ Published |
| R1b | skill releases | ameliorate and resume-manager migrate to `min_probability` | 🟡 ameliorate 2.2.0 done; resume-manager in progress separately |
| R2 | v0.17.1 | #28, #22 part 1, #15 (`docs/specs/0015-gate-integrity.md`, ADR 0011) | ✅ Published |
| R2b | v0.17.2 | Rejected-credential refusal message, test guard hint | ✅ Published |
| R2c | v0.17.3 | Agent-facing credentials reason (stop and ask the user, never unset the key) | ✅ Published |
| R3a | v0.18.0 | #22 part 2 human approval and self-report grant (ADR 0012, `docs/specs/0019-human-approval.md`), #47, #32 | ✅ Published |
| R3b | v0.19.0 | #10, #42, #44, #45, #24, #43, `vet` (#33 part), site fixes; #29, #39, #65 items 2-3 still open | 🧪 Candidate prepared (`docs/specs/0022-v0.19.0-release-preparation.md`) |
| R4 | v0.22.0 | #14, #26 | 🧪 Candidate prepared (`docs/releases/v0.22.0.md`) |
| R5 | Unassigned | #31 | ⏳ Queued; v0.21.0 instead carries the delivered-context candidate |
| R6 | Unassigned | #34 phase 1, #33 trust record, #40 | ⏳ Queued; v0.22.0 instead carries the workspace-binding candidate |
| R7 | v0.23.0 | #34 sandbox default, #33 strict mode | ⏳ Queued |
| Triage | n/a | #12 Synthesis report scoping (likely skill or template side) | ⏳ Needs triage |

---

## 🛡️ Milestone: v1.0.0 — Public Stable Release

| Slice | Archetype | Status |
| :--- | :--- | :--- |
| Remote distributed multi-node message broker | Future | 🗓️ Planned |
| GUI visual statechart editor (desktop app) | Future | 🗓️ Planned |
| Plugin registry for community skills | Future | 🗓️ Planned |

## Negotiated compact complete state delivery

- Added `core/state-view.ts` and public SDK exports for one complete recovery-safe view and compact JSON/development XML rendering.
- Added `state.compact_v1` capability selection to MCP state/context preparation and AXI invoke/state/emit; retained legacy defaults and existing MCP full-context opt-in behavior.
- Added AXI `state-view-output.ts` parsing/rendering and development CLI output selection.
- Preserved rendered prompts, declared and inherited context scopes, ordered ancestor contracts and same-signal fall-through; included conditional gates, model hints, strict status and signal receipt refusals.
- Corrected non-strict orphan strict XML and portable tool-enforcement wording in `fsm-engine.ts`.
- Updated shared `bootloader.ts`, README, architecture, code standards, integration modes, repository map and performance standards for compaction refetch and actual adapter boundaries.
- Added interface meaning, scoped sentinel recovery, refusal and restoration regression tests without changing existing guarantee assertions.
- Restored the most recent signal refusal (guard or evidence verification) from existing replay data and cached it for complete views across compaction, so cached and freshly reopened engines report the same refusal; no new event types or payload changes.
- Documented negotiated output flags in AXI command help and development CLI help.
- Added `FSMEngine.recordStateDelivery()` for MCP state, context preparation and development CLI state: up to `max_view_refetches` (default 2, per state next to `max_idle_turns`) repeat fetches of the same view append `STATE_VIEW_REFETCHED` instead of counting; later repeats count again, so idle polling still reaches `BYPASS_DETECTED` (restored real `reactive_state` bypass assertions). `PERF_DEGRADATION`/`PROJECTION_FAILED` telemetry does not change the view, and compact `seq` is the view-changing event sequence within the bounded trailing window; when no view-changing event remains in that window, the anchor falls back to the latest event sequence and can advance in non-strict runs. That `seq` is informational and does not affect guards or strict counting. Compaction refetch guidance names MCP `job_id: <run_id>` so terminal runs are not rotated. Performance standards and inline budgets name the bounded O(w) trailing-event read used for refetch accounting and the view sequence anchor.

## MCP complete continuation responses

- Added opt-in `return_view: "compact-v1"` and `state.continuation_v1` capability for MCP emit and human-response tools in `mcp/server.ts` and `core/runtime-capabilities.ts`.
- Added `mcp/continuation-response.ts` for per-run MCP serialization, receipt/current-view separation, keyed durable metadata and shared `recordStateDelivery()` accounting; ignored receipt bookkeeping in `core/fsm-engine.ts` bounded refetch scanning.
- Added `mcp/human-response.ts` to finish the existing human signal batch before delivering a view, preserving default approval precedence, self-report warnings across the full batch and the CLI-only judgment approval boundary.
- Added protocol regression coverage in `tests/mcp-continuation.test.ts`, including pinned public TDD, exact event/turn counts, refusals/self-loops, lifecycle/child/terminal paths, replay/snapshot recovery, keyed retries and competing clients.
- Keyed continuation deliveries use a per-submission idempotency key in `recordStateDelivery()`, so a duplicate keyed emit racing from another server process counts the reached state once.
- Updated shared `core/bootloader.ts`, root/runtime READMEs, runtime changelog, `docs/mcp-continuation.md`, `context/architecture.md`, repository map and `PERFORMANCE-STANDARDS.md` for the negotiated response and delivery/retry budgets.
- Verified locally: both package builds, 950 runtime tests, 377 AXI tests with one existing skip, documentation invariants and public prose gates.
- The new continuation and human-response modules have 100% statement/branch coverage in the focused offline protocol run; the bounded delivery scan also has full branch coverage.
- Complexity measurements keep P0 helpers at CC <= 8 and human orchestration at CC 12; existing guarantee tests remain unchanged.
- Interrupted keyed emit/human retries without a saved receipt now return `result_unavailable` instead of a refusal built from idempotent replays, and append no delivery event; recovery now records a local per-view credit outside the run version so its strict turn is counted once at both interruption points.
- A keyed signal whose append deduplicates to another process's committed submission now returns that submission's replay instead of evaluating guards and transitioning a second time; a regression test injects the competing commit between lookup and append.
- Replayed `handleSignal` results now carry `replayed: true`; MCP emit and human response report them as `result_unavailable`. Recovered and replayed continuations append no delivery or receipt (removing `FSMEngine.hasStateDelivery()`), so a duplicate arriving while the original keyed guard is pending no longer bumps the run version and aborts that guard; a regression test parks a real asynchronous guard function in the winner.
- The JSONL projection lock no longer steals a lock file that is not yet readable as an owner record (a holder between open and pid write); stealing it let two processes extend the mirror from one checkpoint and duplicate a tail line under concurrent rotation. A regression test holds an empty lock across an append.

## AXI continuation and bounded causation reads

- Replaced full-history response/causation lookups in AXI `commands/state.ts`, `commands/invoke.ts` and `commands/emit.ts` with the existing run-scoped public `EventStore.getLatestEvent()`; retained explicit event IDs, history and replay behavior.
- Updated shared `core/bootloader.ts`, AXI `suggestions.ts` and `apps/axi/README.md` to consume compact invoke/emit views, refetch after resume/compaction/recovery, and use inspect/help on demand; AXI strict-turn behavior and output shapes/defaults are unchanged.
- Added `apps/axi/tests/commands/continuation-reads.test.ts` for bounded access after snapshot/replay, run aliases and skill paths with competing-run events, explicit causation, scoped refusal context, and the pinned public TDD continuation/terminal-resume path; updated state/emit test doubles for bounded store access without changing their guarantee assertions.
- Updated `PERFORMANCE-STANDARDS.md` with indexed lookup complexity and isolated measured timings; cold replay and open verification remain separate costs.
- Verified both package builds, 958 runtime tests, 385 AXI tests with one existing skip, documentation invariants and public prose gates; exact transport-byte assertions remain unchanged, with five expected legacy output sizes increased by 22 bytes for the revised recovery hint.

## v0.20.0 release preparation

The release preparation command advanced the root, runtime, AXI and site package manifests to `0.20.0`; individual skill versions remain unchanged.
`docs/releases/v0.20.0.md` records default MCP state changes, opt-in compact/continuation and inspection shapes, strict-fetch accounting, SDK keyed replay results and legacy snapshot recovery requirements.
The runtime and AXI changelogs carry the same release entry; `scripts/sync-changelog.js` synchronizes the root changelog and generated site release history.
The root, AXI and runtime README release banners describe the breaking 0.x minor release and link its migration notes.
The candidate requires both package builds, runtime and AXI suites (including documentation/prose checks), site tests, final runtime archive inspection and `RELEASE_TAG=v0.20.0 node scripts/verify-release-tag.js` before submission.
Publication remains a separate tag push after the release pull request is merged.

Release packaging inspection confirmed AXI is documented and consumed as a CLI/MCP package, with no root library source or package API imports in repository code/tests/docs.
Removed its dangling `main` / `types` declarations, documented the CLI-only boundary in the AXI README and release notes, and retained both CLI binary declarations.
`packages/runtime/tests/package-entrypoints.test.ts` packs each public package into a temporary directory and checks all declared main/types/typings/module/exports/bin files against actual packed contents after the normal builds.
The table-driven regression first failed for AXI's missing `dist/index.js` before the metadata correction; runtime entrypoint validation already passed.

Final candidate verification passed on Node 22.23.3: both package builds, 994 runtime tests, 386 AXI tests (one existing skip), 61 site tests, documentation/prose gates and the production site build.
Both final package archives include the current README/changelog and every declared entry file; the AXI archive resolves its runtime dependency to `0.20.0`.
`RELEASE_TAG=v0.20.0 node scripts/verify-release-tag.js` passes; no release tag was created or pushed during preparation.

`docs/scope/backlog-release-roadmap.md` keeps the queued workspace-binding work unassigned rather than attributing that unimplemented scope to the v0.20.0 candidate.

## Recovered MCP continuation delivery accounting

- Added additive SQLite delivery credits keyed by immutable run and current view sequence, with indexed signal/transition boundaries and atomic absorption of only the original delivery's matching view; recovery writes neither execution events nor run versions.
- Included credits in strict counters, XML status, refetch allowance and bypass checks; preserved saved receipts and response shapes.
- Suppressed prompt-slice telemetry writes during recovered/replayed continuation rendering; a forced slow-render regression first reproduced a run-version bump while a real guard was pending.
- Expanded protocol regressions for both interruption points on emit/human response, duplicate recovery, pending guards, original-response promotion, snapshot/replay reopen, later views and idle enforcement; added storage isolation, legacy read-only and cleanup checks.
- Updated continuation docs, root/runtime READMEs, architecture and performance budgets to replace the uncounted recovery limitation.
- Verified both package builds, 1003 runtime tests, 386 AXI tests (one existing skip), documentation invariants and public prose gates; the focused continuation/storage/strict suite passes 67 tests, including partial human batches, slow rendering and per-view credit absorption.

Changed files: `packages/runtime/src/core/event-store.ts`, `packages/runtime/src/core/fsm-engine.ts`, `packages/runtime/src/mcp/continuation-response.ts`, `packages/runtime/tests/mcp-continuation.test.ts`, `packages/runtime/tests/recovered-deliveries.test.ts`, `docs/mcp-continuation.md`, root/runtime READMEs, `context/architecture.md`, this tracker and `PERFORMANCE-STANDARDS.md`.

## Public context-claim corrections

Replaced unsupported token-saving claims in `README.md`, `context/project-overview.md`, `PERFORMANCE-STANDARDS.md`, the introductory site blog post (`apps/site/src/infrastructure/content/blog/posts/introducing-reactive-skills.js`) the site AXI guide (`apps/site/src/infrastructure/content/docs/axi.js`) and the AXI package README (`apps/axi/README.md`).
Unquantified token-efficiency wording for AXI in the site concepts, overview, quickstart, concepts guide and registry skill view now describes compact, line-oriented TOON output without implying a measured saving.
The wording distinguishes unvisited source instructions from delivered context, includes protocol and retained-transcript costs, and makes no general reduction claim.
Performance budgets, including P0 <5 ms, remain explicitly labeled engineering targets.
Local validation passed both package builds, the full runtime and AXI suites, site tests, documentation invariants, the public prose gate and a targeted scan for the removed percentage claims.

## Workspace-relative receipt paths and a shorter bootloader

- MCP emit and human-response receipts now report `projectionsWritten` relative to the server workspace (`formatReceiptPaths()` in `mcp/continuation-response.ts`); `receipt_paths: "absolute"` keeps absolute paths for one release, and capability `receipt.relative_paths` advertises the change.
- Formatting happens only at the response boundary, so saved receipts in the ledger keep absolute paths and keyed retries return the requested form.
- Merged two pairs of overlapping bootloader sentences without removing an instruction.
- Measured with the 0.20.0 report's harness on the 21 pinned catalog skills; results are in the pull request.
- Added `tests/mcp-receipt-paths.test.ts` for the relative default, the absolute opt-in, human responses, retries and paths outside the workspace.

## Ledger-anchored delivery and lean MCP defaults

- Added `delta-v1` state views: instructions and contracts plus only the scoped context the ledger committed after the anchored view sequence (`core/context-ledger.ts`, `core/state-view.ts`); values the submission supplied are named in `context_accepted`.
- The recovery policy is sent only in the complete view; the MCP server anchors deltas on the last view it delivered per run in the session, so a crash, job switch, retry or `reactive_state` without `since_seq` receives the complete ledger view.
- MCP defaults are now `return_view: delta-v1` and `output: compact-v1`; `return_view: none` and `output: legacy` keep the previous shapes for one release.
- Inline values at declared text evidence fields of at least 300 bytes become evidence references automatically on MCP and AXI emit; the threshold came from a matched pilot sweep.
- Shortened MCP tool and parameter descriptions.
- An experiment that replaced large changed context values with on-demand references produced no references on the measured fixtures and was dropped.
- Added tests for delta folding, scope widening, resume after a crash, host compaction and a job switch, and automatic evidence references; the runtime and AXI suites, documentation invariants and prose gate pass.

## v0.21.0 release preparation

The root, runtime, AXI and site package manifests advance to `0.21.0`; individual skill versions remain unchanged.
The Unreleased entry from the delivered-context work moves into a `0.21.0` section of the runtime and AXI changelogs; `scripts/sync-changelog.js` synchronizes the root changelog and the generated site release history.
`docs/releases/v0.21.0.md` records the changed MCP defaults, the option matrix that keeps the previous outputs for one release, the strict-mode accounting change, and the measured results reported by #118 on the declared canonical fixtures.
The root, AXI and runtime README release banners describe the 0.21.0 candidate and link its migration notes.
The R5 guard-context train is unassigned, because v0.21.0 carries the delivered-context work instead.

Candidate verification on Node 22.22.0: `pnpm nx run-many -t build test lint` passes every target except `site:lint`, whose 17 errors are identical before and after this change in untouched site files; CI does not run lint.
Both package builds, 1,033 runtime tests, 389 AXI tests (one existing skip), 64 site tests, documentation/prose gates and the production site build pass.
`RELEASE_TAG=v0.21.0 node scripts/verify-release-tag.js` passes; no release tag was created or pushed during preparation.

## Adherence pilot harness

- Added `research/adherence/`: a harness that runs headless Claude Code on public and synthetic fixtures. It compares a flat `SKILL.md` with the reactive skill under context pressure (immediate, ~50k, ~150k, post-compaction), and compares a six-skill flat library with a hierarchical router skill for a three-step workflow.
- The flat `tdd-refactor` skill is generated from the pinned public manifest. The reactive arm runs the pinned files unchanged through the AXI CLI. The `ship-bugfix` router's guards read files and run the suite themselves.
- Scorers work from observed edits, shell writes, a check log and test-runner summaries, and both arms are scored the same way. Raw streams stay outside the repository, and the committed traces hold no tool output.
- The pilot covers tdd-refactor at immediate, ~150k and post-compaction, plus the three-skill workflow, three repetitions per cell, with a cost projection for the full grid in `research/adherence/results/pilot/`.
- Pilot outcome (24 runs, `claude-fable-5-1`, $53.76 measured): both arms adhered fully at every pressure level and in the workflow, and no guard refused a signal, so the pilot does not separate the arms on adherence. Reactive runs used more tokens and turns. The full grid is projected at about $1,037 and awaits the owner's decision (`research/adherence/results/pilot/FINDINGS.md`).
- `research/adherence` `npm test` covers scorer cases, generated-skill freshness, pinned-file hashes, guard refusals and a privacy scan of committed files. Its P3 budget is in `PERFORMANCE-STANDARDS.md`.

## Single site deployment and site tests in CI

- Removed the project-page GitHub Pages workflow; the root Pages repository's workflow is now the only site deployment.
- The site builds for the domain root unless `NEXT_PUBLIC_BASE_PATH` is set; CI and `GITHUB_PAGES` no longer imply a `/reactive-skills` base path. `siteMetadata.test.js` covers local, CI and Pages builds.
- `ci.yml` runs `pnpm test:site` on the Node 22 job.

## Docs page layout refresh

- Docs pages show a category eyebrow, a larger title, an inline "On this page" index and "Next" links; the sidebar gains a "Documentation" heading link and the breadcrumb is removed.
- Code examples show a `$` prompt on shell lines (decoration only; copy takes the raw command), the expected output and a caption. Notes and tables use the new tone and table styles.
- Removed the root and docs `loading.js` fallbacks: with them, the static export put every page's content in a hidden Suspense chunk behind a skeleton. `docsChrome.test.js` covers the page markup.
- The AXI page's exit-code table now matches `apps/axi/src/errors.ts` (0 success, 1 for every error code except `USAGE_ERROR`, 2 for `USAGE_ERROR` and unknown commands). `axiExitCodes.test.js` checks the table against `exitCodeForError` and the exported `ERROR_CODES` list.

## Landing page layout polish

- The hero stage grows with viewport width (`max(770px, 560px + 18vw)`), so the render's modules stay below the headline, tagline and actions on wide and ultra-wide screens; the actions now sit beside the tagline instead of at the far edge.
- The three start paths use a CSS subgrid at `lg`, so the shell boxes, the terminal alternative and the links line up across columns. `CommandBlock` gains a `wrap` option that breaks long commands between arguments instead of clipping them, and splits an argument only when it alone is wider than the column (`commandBlockWrap.test.js`).
- Principle cards use tighter, even spacing with their labels pinned to one baseline.
- The run tape's playhead label masks the ruler behind it, and the event log is a time / type / detail grid with one row per event.

## Secondary pages restyle

- Registry, skill pages, blog index and posts, mods, privacy, telemetry and the 404 page open with the docs-style header (mono eyebrow, display title, lead) through the shared `PageHeader`. The registry is a ruled grid of skill cells; the blog index is a ruled list of posts; skill pages use a ruled numbers strip, a ruled state list and a sticky sidebar.
- Filter chips on the registry and blog use the homepage's `aria-pressed` chip style (role `group`, replacing a `tablist` without tabs).
- Mermaid statecharts render with the `base` theme plus `themeCSS` that reads the `--phino-*` tokens, so diagrams follow the palette and theme; the active-state highlight uses the signal token.
- The telemetry dashboard used undefined `phino-warning` and `text-2xs` classes, so its warnings rendered unstyled; they now use the guard tokens and `text-[11px]`. Signal buttons use `text-phino-signal-on`. The telemetry route no longer nests a second `<main>`.
- The share image uses the hero band palette and the homepage's existing wording; `ogPalette.test.js` checks its colors against the tokens. The favicon (`app/icon.svg`, `public/favicon.ico`) is the site mark.

## Guards and deliverables reference extraction

- Added `apps/site/src/infrastructure/content/docs/guardsAndDeliverables.js` and `apps/site/src/app/docs/reference/guards-and-deliverables/page.js`, registered through the docs index and Reference navigation group; sitemap generation consumes that navigation.
- Replaced authoring section 4 with a short check example and reference link, keeping every authoring section ID; section 5 links to the moved threshold example and conversion table, preserved verbatim.
- The reference preserves the 13 original topics with named destinations and examples, corrects approval retry limits and model routing hints, and qualifies legacy context and fallback behavior against current runtime and AXI source.
- `DocPageView.jsx` now renders internal Markdown links and emphasized link titles; `guardsReference.test.js` covers registration, sitemap, compatibility anchors and link rendering, while existing heading and chrome tests enumerate the additional page automatically.
- Updated `PERFORMANCE-STANDARDS.md` for inline parsing; the new route inherits the existing shared analytics tracker.

## Register existing workspaces

- Added `reactive-skills-axi workspaces register|list`: registers existing `.reactive/skills` workspaces (paths or `--scan <parent>` with `--max-depth`, skipping dependency/build folders, no symlinks) in the per-user catalog; idempotent, `--dry-run`, `--json`, never touches stores. `rememberRoot` and `isRecordedRoot` are exported, and `recordedRoots` is the single catalog parser shared by workspace binding and `workspaces list`, so `list` fails on a malformed entry like every other command. Documented in `docs/workspace-binding.md`, the AXI README and the telemetry docs page; scan time measured at about 4ms per folder on a WSL-mounted drive.

## v0.22.0 release preparation

The root, runtime, AXI and site package manifests advance to `0.22.0`; individual skill versions remain unchanged.
The Unreleased runtime changelog entries move into a `0.22.0` section, with entries added for bootloader retrieval, workspace binding, the multi-workspace dashboard, `workspaces register|list`, the local-only telemetry broker and the pinned AXI output change; the AXI changelog carries the same section, and `scripts/sync-changelog.js` synchronizes the root changelog and the generated site release history.
`docs/releases/v0.22.0.md` records the one breaking change (workspace-relative MCP receipt paths with the `receipt_paths: "absolute"` option), the workspace binding behavior and the `--workspace` and `WORKSPACE_DIR` options, unknown-job refusal, the explicit workspace that `reset` and `reset --purge` need outside the selected store, the dashboard listing every known workspace and the one-time `workspaces register` step for older jobs, the `Host` and origin restrictions on the telemetry broker, the 119-byte AXI diagnostic addition to the pinned outputs, and the bootloader retrieval wording.
The root, AXI and runtime README release banners describe the 0.22.0 candidate and link its migration notes.
The R4 workspace-binding train is assigned to v0.22.0, and the R6 sandbox opt-in train is unassigned, because v0.22.0 carries the workspace-binding work instead.

Candidate verification on Node 22.23.3: both package builds, `pnpm test:all` (78 runtime test files with 1,139 tests; 41 AXI test files with 427 passing tests and one existing skip; documentation and prose gates) and the 125 site tests pass.
`RELEASE_TAG=v0.22.0 node scripts/verify-release-tag.js` passes; no release tag was created or pushed during preparation.

Protocol guard deny path: `log()` and `update_session()` now test for their folder before `mkdir -p`, so a logged deny forks only `jq` after bash starts.
The per-call budget test times 20 warm calls after 3 untimed ones and prints p50 and p95, after it failed CI on Node 22 at 25.2ms and 28.3ms against the 25ms P1 budget.
The CI gate asserts p50 <25ms (the P1 budget) and p95 <50ms, since CI measured p50 11.7 to 13.9ms while shared-runner stalls pushed p95 to 28.8ms.

## Context write policy (#146)

- Manifests can declare `readonly_context_keys` (values only from `default_context`) and `context_writes: declared` with per-transition `writes`. Signals writing a read-only or undeclared key through a `context_keys` payload field or `contextUpdates` are refused before guards (and again for the selected transition) with `SIGNAL_REFUSED`; invoke refuses read-only keys in the initial context before registering a run; context from a parent run or invoking skill drops read-only keys.
- Exempt: lifecycle `set_context`, runtime-action `record_as`, human-response keys and ledger replay. Validation rejects inconsistent declarations; AXI `validate` warns when the new `context.write_policy` capability is not required.
- Rules in `docs/context-write-policy.md`; tests in `packages/runtime/tests/fsm-context-write-policy.test.ts`.

The ledger append scaling test compares early and late median transition time (late <2x early) instead of p95. A CI probe over 600 runs on Node 22 and 24 measured a flat 12-13ms median, while the full parallel suite pushed late p95 to 129-282ms in three failing runs.

`JobManager.resolveRunId` returns a run directory that has no `job.json` yet as that run, instead of scanning every run's metadata for an alias. Engine open called the scan up to six times, so open time grew with the number of runs (10ms to 73ms over 600 runs on CI).

`validate` accepts only full state names as transition and escalation targets and names the full target for a substate's short name; it also rejects a parent without `initial_substate` and an `initial_state` that is not top level. The engine refuses a transition or fallback to an unknown state with `SIGNAL_REFUSED` before a child skill starts or the transition is recorded (#156).

The event ledger drops `idx_events_run_seq` and `idx_events_type`, which duplicated `UNIQUE(run_id, seq)` and `idx_events_type_seq`; write-ahead log bytes per append fell 16%, and older ledgers drop them on their next writable open.
