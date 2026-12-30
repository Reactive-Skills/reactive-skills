# Bug assessment: emit-refusal-output

- **Slug:** emit-refusal-output
- **Date:** 2026-12-30
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/159 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid
- **Severity:** medium. Scripts and agents read a refused signal as an accepted one.

## Report

> After a signal that is not accepted:
> - The exit code is 0, so a script cannot tell it from an accepted one. A `RUNTIME_ERROR` also exits with 0.
> - The help says "Read the new state prompt above", and there is no new prompt.
> - A signal that the state does not know gives `transitioned: "false"` with no reason. A guard's refusal has `refusal_reason`.
>
> **Wanted**
> - A reason in every case, with the signals the state accepts.
> - Help that fits: the state has not changed, and what to do next.
> - An exit code for errors, and a documented decision for refusals.
>
> Related: #32.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: medium.

## Symptom

A refused signal, an unknown signal and an error all exit with 0.
The help after a refusal points to a new prompt that does not exist, and an unknown signal has no reason.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, in a temporary folder.

1. `emit notes WRITTEN` with a guard that refuses: `transitioned: "false"` with `refusal_reason`, help "Read the new state prompt above", exit code 0.
2. `emit notes NOPE`, which no state declares: the same without `refusal_reason`, exit code 0. Compact output has no `refusal` either.
3. `emit notes WRITTEN --payload '{oops'`: `error: Invalid JSON payload`, exit code 0.
4. `state nope`, a skill that does not exist: `error: Skill 'nope' not found`, exit code 0. So the exit code problem is not limited to `emit`.

## Suspected Code Paths

- `apps/axi/src/cli/index.ts`, `main`: sets an exit code only when a command throws.
- `apps/axi/src/toon.ts`, `renderError`: 15 command files render an error with it and return the text, so `main` sees success.
- `apps/axi/src/commands/emit.ts`, `renderEmitOutput`, and `apps/axi/src/suggestions.ts`, case `emit`: the same help for every outcome.
- `packages/runtime/src/core/fsm-engine.ts`, `processSignal`: returns no reason for a signal that no active state declares. A test requires this ("keeps an unhandled signal a silent no-op").
- `packages/runtime/src/mcp/continuation-response.ts`, `refusalReceipt`: MCP already adds a reason for this case. The CLI does not.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction.
Commands return rendered errors instead of throwing them, and nothing records that the text is an error.
`emit` has one help text for all outcomes.

## Proposed Remediation

**Preferred**

1. An error rendered by any command sets the exit code from `exitCodeForError`: 1, or 2 for wrong usage. The text stays on stdout.
2. A signal that is not accepted exits with **3**, so a script can tell a refusal from an error. The README documents 0, 1, 2 and 3.
3. An unknown signal gets a `refusal_reason` that names the state and the signals it accepts, including those of its parent states. Compact output gets the same text in `refusal`.
4. After a refusal the help says that the state has not changed, to fix the payload or choose an accepted signal, and how to see the current prompt.
5. A replay with the same idempotency key follows the recorded outcome. If the signal was accepted the first time, it exits with 0.

The reason for an unknown signal is added in the CLI. The engine and the ledger do not change.

**Alternative:** let commands throw their errors. Rejected, because the text would move from stdout to stderr and lose the workspace header.

**Files likely to change**

- `apps/axi/src/toon.ts`, `apps/axi/src/commands/emit.ts`, `apps/axi/src/suggestions.ts`
- `apps/axi/tests/commands/emit.test.ts` and a test that runs the built CLI
- `apps/axi/README.md`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- The built CLI exits with 3 for a refused and an unknown signal, 1 for a bad payload and a missing skill, and 0 for an accepted signal.
- An unknown signal in a substate names the signals of the substate and its parent, in both output formats.
- The help after a refusal does not mention a new prompt.
- Replaying an accepted signal exits with 0.

## Risks

- **Behavior change.** Scripts with `set -e` now stop on errors and refusals that they passed over before. This needs a line in the release notes.
- `renderError` would set the process exit code, so tests that call commands directly must reset it. `validate.test.ts` already does this.

## Open Questions

- Should a refused signal have its own exit code? Recommended: yes, 3.
- Should the exit code fix cover every command, or only `emit`? Recommended: every command, since the cause is shared.
