# Fix: workspace-run-selection

- **Slug:** workspace-run-selection
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

Without `--job`, commands that can start or change a run no longer reach a run in another folder.
They refuse, change nothing, and say how to go on.

## Changes

| File | Change | Note |
| --- | --- | --- |
| `apps/axi/src/workspace-binding.ts` | Refuse `state`, `emit`, `approve`, `evidence` and `rebuild-sqlite` when only other folders hold runs and no job is named | Names the current folder first, then the others |
| `docs/workspace-binding.md` | Describe the new rule | |
| `context/progress-tracker.md` | Note on the change | |

## Tests Added or Updated

In `apps/axi/tests/commands/workspace-binding.test.ts`:

- New: unnamed commands refuse and the other run's events do not change; `events` still works.
- New: with runs in two other folders, the current folder is named first.
- Changed: the lone-store test now names its run with `--job`.

## Pre-fix Failure Evidence

`vitest run tests/commands/workspace-binding.test.ts`: both new tests failed.
The unnamed `emit` answered `transitioned: "true"` with `caller_directory_differs`, and the second case answered "Ambiguous workspace".
Six other tests in this file fail on Windows on unmodified `main` too, because they compare a path with escaped backslashes.

## Local Verification

- Both new tests and the changed one pass. The six Windows failures are unchanged.
- With the built CLI, an unnamed `emit` in a copied project exits with 1 and the first folder's run does not move. With `--job shared` it still works.

## Deviations from Assessment

- None. A named job found in several other folders keeps the "Ambiguous workspace" message, because `invoke` with that name would be ambiguous too.

## Follow-ups

- Add the behavior change to the next release notes.
