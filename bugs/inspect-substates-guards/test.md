# Test: inspect-substates-guards

- **Slug:** inspect-substates-guards
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified locally; merged only after CI passes on Node 22 and 24

## Checks Performed

| Check | Result |
| --- | --- |
| `inspect.test.ts` | 7 of 7 pass |
| Targeted inspection, judgment input, `init` and CLI tests | 19 of 19 pass |
| Full AXI suite on Windows | No failures from this change. Two tests that passed in the `main` run failed: one hit the 100 ms guard time limit under load, one could not delete a locked file on Windows. Both pass when run alone. |

## Residual Risks

- Anyone who reads `version` as the schema version must read `schema_version` instead.
