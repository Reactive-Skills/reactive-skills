# Fix: guard-time-limit

- **Slug:** guard-time-limit
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

A guard that timed out while waiting for the CPU is run again.
Judgment criteria and runtime action expressions use the same code.

## Changes

| File | Change |
| --- | --- |
| `packages/runtime/src/core/expression-sandbox.ts` | New helper that runs an expression and counts CPU time |
| `packages/runtime/src/core/guard-evaluator.ts` | Uses the helper, and says when the signal was not judged |
| `packages/runtime/src/core/judgment-engine.ts` | Uses the helper |
| `packages/runtime/src/core/runtime-actions.ts` | Uses the helper |
| `packages/runtime/tests/expression-time-limit.test.ts` | Six new tests |
| `docs/vetting.md` | Describes the new limit, as do `docs/runtime-actions.md`, `context/architecture.md` and `PERFORMANCE-STANDARDS.md` |
| `.agents/references/repository-map.md` | Lists the new file |

## Pre-fix Failure Evidence

Four of the six new tests failed before the fix.
The other two check behavior that must stay the same: one try when the CPU time is used up, and one try when the expression throws.

## Deviations from Assessment

- The shared message is `timed out. The expression may never end, or this machine is overloaded.` Only a guard adds `The signal itself was not judged.`
- `.agents/references/repository-map.md` also changed.

## Follow-ups

- None.
