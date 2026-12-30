# Fix: init-next-steps

- **Slug:** init-next-steps
- **Date:** 2026-12-30
- **Attempt:** 1
- **Status:** applied

## Summary

The first next step after `init` is to edit the description in `SKILL.md`.
`validate` warns when `STATECHART.md` does not mention a state or signal.

## Changes

| File | Change |
| --- | --- |
| `apps/axi/src/suggestions.ts` | New next steps after `init` |
| `apps/axi/src/commands/validate.ts` | One warning that lists the missing names, at most five |
| `apps/axi/tests/commands/init-cli.test.ts` | Next steps, and no chart warning for a fresh skill |
| `apps/axi/tests/commands/validate.test.ts` | Missing chart, matching chart and outdated chart |
| `apps/axi/README.md` | Describes the next step, and this warning and the one from #158 |

## Pre-fix Failure Evidence

The two new tests failed before the fix.

## Deviations from Assessment

- None.

## Follow-ups

- None.
