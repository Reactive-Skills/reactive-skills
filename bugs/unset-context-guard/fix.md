# Fix: unset-context-guard

- **Slug:** unset-context-guard
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

`validate` warns when a guard reads a context name that the skill does not declare.
A refusal names the context values that were missing.

## Changes

| File | Change |
| --- | --- |
| `packages/runtime/src/core/guard-evaluator.ts` | Finds the context names in an inline guard, and adds the missing ones to a refusal |
| `apps/axi/src/commands/validate.ts` | Warns about undeclared names and suggests a close match |
| `packages/runtime/src/core/context-write-policy.ts`, `packages/runtime/src/index.ts` | Exports the two names that the runtime sets itself |
| `packages/runtime/tests/guard-refusal-reasons.test.ts` | Four new cases |
| `apps/axi/tests/commands/validate.test.ts` | One new test with every way of declaring a name |

## Pre-fix Failure Evidence

Three refusal cases and the `validate` test failed before the fix.
The fourth case, where nothing is missing, passed before and after.

## Deviations from Assessment

- Names listed under a transition's `writes`, and `user_feedback` and `user_choice`, which the runtime sets, also count as declared.

## Follow-ups

- None.
