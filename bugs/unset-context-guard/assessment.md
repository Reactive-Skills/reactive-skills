# Bug assessment: unset-context-guard

- **Slug:** unset-context-guard
- **Date:** 2026-12-30
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/158 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid
- **Severity:** medium. A typo in a guard blocks the run and looks like the agent's mistake.

## Report

> `guard: payload.covered === context.lsited` (for `context.listed`) is reported as valid. At run time the guard refuses every time with its normal message, so the typo looks like the agent's mistake.
>
> **Wanted:** a warning in `validate` when a guard reads a `context` name that no earlier signal's payload or context update sets, as far as the skill declares them. At run time, a refusal says when a value the guard read was missing.
>
> Related: #29.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: medium.

## Symptom

`validate` accepts a guard that reads a context name the skill never declares.
The refusal at run time does not say that the value was missing.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, in a temporary folder.

1. The guard `payload.covered === context.lsited`, where the skill sets `listed`: `validate` printed `status: valid` and no warning about it.
2. `emit notes WRITTEN --payload '{"covered":4}'` with `listed` set to 4: `Guard refused: payload.covered === context.lsited`.

## Suspected Code Paths

- `apps/axi/src/commands/validate.ts`, `lintGuardExpression`: checks syntax and bare field names, not the names read from `context`.
- `packages/runtime/src/core/guard-evaluator.ts`, `evaluate`: a missing value is `undefined` and the comparison is false, so the refusal is the normal one.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction.
Nothing compares the names a guard reads with the names the skill can set.

## Proposed Remediation

**Preferred**

1. `validate` warns when an inline guard reads `context.<name>` and the skill does not declare that name. Declared means: in `context_keys` or `default_context`, set by a state's `set_context` or a runtime action's `record_as`, or written as `contextUpdates.<name>` somewhere in the manifest. The warning names a close match when there is one.
2. When an inline guard refuses or throws and a context value it reads is missing, the reason ends with `Not set in context: lsited.` This also applies when the skill has a `guard_message`.
3. Both use one helper that finds the names in a guard.

**Alternative:** make it an error. Rejected, because a signal may write any context name through `contextUpdates`, so the skill can still be correct.

**Files likely to change**

- `packages/runtime/src/core/guard-evaluator.ts`
- `apps/axi/src/commands/validate.ts`
- `packages/runtime/tests/guard-refusal-reasons.test.ts`, `apps/axi/tests/commands/validate.test.ts`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- `validate` warns about `context.lsited` and suggests `listed`.
- No warning for each way of declaring a name, or for `context.` inside a string.
- The refusal names the missing value, with and without `guard_message`, and when the guard throws.
- A refusal where nothing is missing keeps its exact text.

## Risks

- False warnings. In a scan of 91 local skills, 43 have guards that read context. The rule above warned about none of them. Without the `contextUpdates` part it would have warned wrongly about jsm-workflow.
- A guard that expects a value to be missing, such as `!context.done`, can get the extra sentence when it refuses. The sentence is still true.
- Limits: guard function files are not read, and the order of signals is not checked.

## Open Questions

- None.
