# Fix: inspect-substates-guards

- **Slug:** inspect-substates-guards
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

`inspect` lists substates, shows what decides each transition, and prints the same version and counts as `validate`.
It no longer starts a run.

## Changes

| File | Change |
| --- | --- |
| `apps/axi/src/commands/inspect.ts` | Reads the manifest instead of opening an engine; lists substates by full name; shows guard functions and judgments; separate `version` and `schema_version` |
| `apps/axi/tests/commands/inspect.test.ts` | Uses the real runtime instead of a mock; three new tests |
| `apps/axi/README.md` | Describes the output |

## Pre-fix Failure Evidence

The new tests failed before the fix: no `WORK.WRITE` in the output, an empty guard, and a `.reactive` folder after `inspect`.

## Deviations from Assessment

- None. The old tests replaced the whole runtime with a mock that had no substates, so they could not notice these gaps.

## Follow-ups

- `init` writes the schema version as `version` in `skill-release.json`. Not changed here.
