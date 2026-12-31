# Repository Map

## Runtime Core
- `packages/runtime/src/core/types.ts`: Zod schemas & TypeScript types for FSM, signals, and projections.
- `packages/runtime/src/core/event-store.ts`: Immutable append-only event ledger (JSONL + native SQLite driver).
- `packages/runtime/src/core/evidence-store.ts`: Selected-run EvidenceStore port, immutable local registrations and portable evidence bundles.
- `packages/runtime/src/core/evidence-submission.ts`: Shared AXI/MCP binding schema, local import, explicit read and idempotent reference submission.
- `packages/runtime/src/core/evidence-resolver.ts`: Explicit manifest field schemas and ephemeral evidence views for guards, replay and projections.
- `packages/runtime/src/core/jsonl-checkpoint.ts`: Skill-wide JSONL byte certificates, bounded chunk hashing and complete open-time verification.
- `packages/runtime/src/core/guard-evaluator.ts`: Sandbox evaluator for transition conditions.
- `packages/runtime/src/core/expression-sandbox.ts`: Runs short manifest expressions with a CPU time limit.
- `packages/runtime/src/core/payload-contract.ts`: Authored payload schemas, bounded declaration consistency checks, shared requirements rendering and contained guard-source inspection.
- `packages/runtime/src/core/payload-guard.ts`: Structural payload refusal before the unchanged guard evaluator.
- `packages/runtime/src/core/context-write-policy.ts`: `readonly_context_keys` and `context_writes: declared` rules: keys a signal writes, refusal reasons and manifest validation issues (`docs/context-write-policy.md`).
- `packages/runtime/src/core/runtime-actions.ts`: Experimental `runtime_action` schema and manifest validation, pure outcome decider, JSON Schema subset, and the ledger fold used to resume a pending runtime-executed state (`docs/runtime-actions.md`).
- `packages/runtime/src/core/runtime-action-executor.ts`: `RuntimeActionExecutor` port and the local shell-free adapter (literal argv, timeout, contained paths, bounded output tails).
- `packages/runtime/src/vet/`: Static vetting rule set for third-party skills (`engine.ts`, `rules.ts`, `code-rules.ts`, `text-rules.ts`, `supply-rules.ts`, `manifest.ts`, `allowlist.ts`, `source.ts`, `types.ts`); reads skill files and never runs them. Exported from `@reactive-skills/runtime/vet`; the AXI `vet` command and the catalog CI share it (`docs/vetting.md`).
- `packages/runtime/src/core/guard-module-format.ts`: Static check that a guardFunction file's syntax matches the module format Node loads it as; never executes the guard.
- `packages/runtime/src/core/judgment-engine.ts`: Decoupled Ports-and-Adapters judgment engine with snap-on adapters and circuit breaking.
- `packages/runtime/src/core/judgment-execution.ts`: Invocation-local cascade deadlines, adapter cancellation and attempt timing.
- `packages/runtime/src/core/approval-grants.ts`: Per-workspace self-report grant stored in the user's home folder; the engine reads it and only `reactive-skills-axi approve` writes or revokes it (ADR 0012).
- `packages/runtime/src/core/delivery-receipt.ts`: Per-host-session receipt (`runs/<run>/delivery/<session>.json`) written on every AXI/MCP view delivery; the protocol guard trusts it instead of command text (`docs/protocol-guard.md`).
- `packages/runtime/src/core/protocol-guard.ts`: Home-folder guard state shared with the hook script: session records (park, required skills, session opt-out), the guard log, and the TTY-only workspace opt-out grant.
- `packages/runtime/src/core/governance.ts`: Exit-boundary governance map (`.reactive-governance/governance.yaml`), skill digest, sealing, the export-time hash-chained run bundle and its verifier.
- `packages/runtime/src/core/judgment-thresholds.ts`: Pure judgment threshold resolution and accept, escalate, or reject band decisions.
- `packages/runtime/src/core/judgment-context.ts`: Context path syntax and scoping for the context a judgment sends to a model adapter.
- `packages/runtime/src/core/judgment-input.ts`: Opt-in nested payload selection, required evidence and pure payload preconditions, content-free inspection and approval identity.
- `packages/runtime/src/core/context-router.ts`: Bounded Jev-backed skill and context routing before prompt assembly.
- `packages/runtime/src/core/context-candidate-discovery.ts`: Bounded local skill metadata discovery for automatic context routing.
- `packages/runtime/src/core/bootloader.ts`: Versioned authoritative runtime bootloader and stable skill reference helpers.
- `packages/runtime/src/core/runtime-capabilities.ts`: Runtime version, capability, compatibility, and transport selection contracts.
- `packages/runtime/src/core/projection-engine.ts`: Handlebars deliverable generator.
- `packages/runtime/src/core/state-view.ts`: Shared complete and ledger-anchored delta state views, plus the compact JSON/development XML renderer.
- `packages/runtime/src/core/context-ledger.ts`: Pure fold of committed context changes after a ledger sequence, used by delta views.
- `packages/runtime/src/core/fsm-engine.ts`: State machine loader, state path resolver & bubbling engine.
- `apps/axi/hooks/reactive-skills-guard.sh`: Protocol guard hook (bash + jq) for Claude Code, Codex and Cursor, installed at user level by `setup --hooks`; it gates write tools and turn ends on unacknowledged reactive jobs (`docs/protocol-guard.md`). Other host tool interception and compaction reinjection still require a separately implemented adapter.
- `packages/runtime/src/core/legacy-adapter.ts`: Backward compatibility wrapper and converter for `SKILL.md`.
- `packages/runtime/src/core/migration.ts`: Retroactive project migrator and schema upgrader.
- `packages/runtime/src/core/job-manager.ts`: Run isolation, active pointer resolution & job metadata manager.

## MCP & Telemetry
- `packages/runtime/src/mcp/server.ts`: Stdio Model Context Protocol (MCP) server integration.
- `packages/runtime/src/mcp/continuation-response.ts`: Per-run MCP operation queue and complete continuation envelope with durable keyed receipt metadata.
- `packages/runtime/src/mcp/human-response.ts`: Human response recording and ordered signal dispatch before view delivery.
- `docs/mcp-continuation.md`: Negotiated continuation response, retry and strict delivery contract.
- `packages/runtime/src/telemetry/server.ts`: Real-time telemetry server and SSE event streamer.

## CLI & Tests
- `apps/axi/src/cli/index.ts`: AXI CLI entry point (`reactive-skills-axi`).
- `skills/`: Synthetic test and verification fixtures (`_test_fsm_skill`, `_test_hitl_skill`, `_test_hsm_skill`, `_test_legacy_skill`).
- `tests/`: Automated unit and integration test suites.
