# Test: unset-context-guard

- **Slug:** unset-context-guard
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified locally; merged only after CI passes on Node 22 and 24

## Checks Performed

| Check | Result |
| --- | --- |
| `guard-refusal-reasons.test.ts` | 10 of 10 pass |
| `validate.test.ts` | 13 of 13 pass |
| Six related runtime test files on Windows | 39 failures, all also on unmodified `main` |
| `validate` on 95 local skills | no context warnings, so no false ones |

## Residual Risks

- Guard function files are not read, and the order of signals is not checked.
- A guard that expects a value to be missing can get the extra sentence when it refuses. The sentence is still true.
