# Fix: nested-target-validation

- **Slug:** nested-target-validation
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

`validate` now accepts only names the engine can resolve, and the engine refuses a transition to an unknown state before recording it.

## Changes

| File | Change | Note |
| --- | --- | --- |
| `apps/axi/src/commands/validate.ts` | Accept full names only for targets and escalation targets | The error names the full target |
| `apps/axi/src/commands/validate.ts` | Report a parent without `initial_substate`, and a nested `initial_state` | New errors |
| `packages/runtime/src/core/fsm-engine.ts` | Refuse an unknown target or fallback target with `SIGNAL_REFUSED` | Checked before a child skill starts; state and context stay as they were |
| `context/progress-tracker.md` | Note on the change | |

## Tests Added or Updated

- `apps/axi/tests/commands/validate.test.ts`: short names, missing `initial_substate`, and nested `initial_state` (two cases).
- `packages/runtime/tests/hsm-bubbling.test.ts`: an unknown target is refused and the run stays usable.

## Pre-fix Failure Evidence

- `vitest run tests/hsm-bubbling.test.ts`: 1 failed, 4 passed. "expected true to be false" for `refused.transitioned`.
- `vitest run tests/commands/validate.test.ts`: 4 failed, 8 passed. The expected errors were missing.

## Local Verification

- The same two files pass after the change: 5 of 5 and 12 of 12.
- The built CLI rejects both sample skills. `emit FAILED` stays in `UPGRADE.TEST` with a `refusal_reason`, and `emit PASSED` then moves to `DONE`.

## Deviations from Assessment

- The private method `refuseContextWrite` is now `refuseSignal`, because it is used for a second kind of refusal.

## Follow-ups

- After a refusal, the `emit` help still says to read the new state prompt. That is #159.
