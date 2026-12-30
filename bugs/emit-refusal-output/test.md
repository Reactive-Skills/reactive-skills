# Test: emit-refusal-output

- **Slug:** emit-refusal-output
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified locally; merged only after CI passes on Node 22 and 24

## Checks Performed

| Check | Result |
| --- | --- |
| New tests with the built CLI, `emit-outcome.test.ts` | 6 of 6 pass |
| `emit`, signal argument and CLI tests | pass |
| Full AXI suite on Windows | 66 failures, against 67 on unmodified `main`. Two of them were not in the `main` run; both pass when run alone. |

The first two CI runs failed in the transport benchmark. It did not expect exit code 3, and its recorded size of the refusal output was out of date. It now checks the expected code of each step.

## Residual Risks

- The research harness test is not part of CI and needs a Unix shell, so its change was not run.
- Scripts that stop on a failing command now also stop on errors and refusals.
