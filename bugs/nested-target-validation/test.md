# Test: nested-target-validation

- **Slug:** nested-target-validation
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified

## Summary

Both mistakes are reported by `validate`, and an unknown target no longer moves a run.

## Checks Performed

| Check | Command | Result | Note |
| --- | --- | --- | --- |
| Original reproduction, short name | built CLI, `validate` and `emit FAILED` | pass | The error names `UPGRADE.FIX`; the run stays in `UPGRADE.TEST` |
| Original reproduction, no `initial_substate` | built CLI, `validate` | pass | Reported as an error |
| Run still usable | built CLI, `emit PASSED` after the refusal | pass | Moves to `DONE` |
| Regression tests | `vitest run` on `hsm-bubbling.test.ts` and `validate.test.ts` | pass | 5 of 5 and 12 of 12; failed before the fix, see `fix.md` |
| Full suites, type-check and site build | GitHub CI on Node 22 and 24, Linux | pass | PR #164 |
| Full suites on Windows | `pnpm test` and `pnpm test:axi` | no new failures | 122 runtime and 67 AXI tests also fail on unmodified `main` |
| Existing skills | scan of 321 local manifests | pass | None affected |

## Output Excerpts

```
targets unknown state "FIX"; use the full name "UPGRADE.FIX"
refusal_reason: "Signal 'FAILED' refused: UPGRADE.TEST targets unknown state \"FIX\"..."
```

## Residual Risks

- A run that is already stuck still needs `reset`.

## Recommendation

Merge.
