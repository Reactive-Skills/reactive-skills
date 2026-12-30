# Fix: emit-refusal-output

- **Slug:** emit-refusal-output
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

Errors, refusals and accepted signals now have different exit codes.
An unknown signal gets a reason, and the help after a signal fits its outcome.

## Changes

| File | Change |
| --- | --- |
| `apps/axi/src/toon.ts` | `renderError` sets the process exit code, which covers every command |
| `apps/axi/src/errors.ts` | Exit code 3 for a signal that is not accepted |
| `apps/axi/src/commands/emit.ts` | Reason for an unknown signal in both output formats; a replay follows the recorded outcome |
| `apps/axi/src/suggestions.ts` | Help after a refusal and after a replay |
| `apps/axi/tests/commands/emit-outcome.test.ts` | New tests with the built CLI |
| `apps/axi/README.md` | Exit code table |

## Pre-fix Failure Evidence

All 6 new tests failed before the fix.

## Deviations from Assessment

- None.

## Follow-ups

- Add the new exit codes to the next release notes.
