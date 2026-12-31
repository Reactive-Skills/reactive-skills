# Test: guard-time-limit

- **Slug:** guard-time-limit
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified locally; merged only after CI passes on Node 22 and 24

## Checks Performed

| Check | Result |
| --- | --- |
| `expression-time-limit.test.ts` | 6 of 6 pass |
| A guard that should always pass, with 0, 32, 64 and 96 busy processes | 0 of 6,890 refused |
| An endless guard with no load | stopped in 107 to 111 ms |
| An endless guard under load | stopped in at most about 1 second |
| Full runtime suite on Windows | 124 failures, the same number per file as before the change |

## Residual Risks

- Under heavy load an endless guard can take longer to stop. The longest seen while comparing fixes was 3.8 seconds.
- The load test ran on Windows only.
