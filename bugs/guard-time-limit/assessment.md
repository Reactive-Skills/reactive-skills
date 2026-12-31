# Bug assessment: guard-time-limit

- **Slug:** guard-time-limit
- **Date:** 2026-12-30
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/171 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid
- **Severity:** high. A correct signal can be refused, and the agent is told that the guard failed.

## Report

> An inline `guard` gets 100 ms of wall-clock time.
> On a busy machine that time can pass while the process waits for the CPU, and the guard then counts as refused.
>
> **Wanted:** load on the machine does not refuse a valid signal. A guard that never ends is still stopped. If a guard runs out of time, the output says so and does not look like the agent's mistake.

## Symptom

A valid signal is refused with `Guard evaluation failed: Script execution timed out after 100ms`.

## Reproduction

Built runtime at 8d38f69, Windows 11, 32 logical cores, Node 24.16.
The guard `payload.count < context.limit` should always pass.

| Busy processes | Evaluations | Refused |
|---|---|---|
| 0 | 3,000 | 0 |
| 32 | 3,000 | 27 |
| 96 | 478 | 37 |

## Suspected Code Paths

- `packages/runtime/src/core/guard-evaluator.ts`, `evaluate`: inline guards.
- `packages/runtime/src/core/judgment-engine.ts`, line 191: executable criteria.
- `packages/runtime/src/core/runtime-actions.ts`, `evaluatePureRuntimeAction`: runtime action expressions.

## Root Cause Hypothesis

Confidence: high, from the code and the measurements.
The `timeout` option of `node:vm` counts wall-clock time, so time spent waiting for the CPU counts against the guard.

## Proposed Remediation

**Preferred**

1. One helper in `packages/runtime/src/core/` runs a sandboxed expression, and all three places use it.
2. After a timeout, it checks how much CPU time the process used. If that is well under the limit, the expression was waiting and not working, so it runs again with a fresh copy of its values. It stops when the expression has used its CPU time, or after 20 tries.
3. If an expression still runs out of time, the reason says: `The guard did not finish in time. It may never end, or this machine is overloaded. The signal itself was not judged.` The other two places say the same about their expression.

Candidates compared, taking turns in the same process:

| Busy processes | Today | Up to 3 tries | CPU time (preferred) |
|---|---|---|---|
| 0 | 0 of 3,000 refused | 0 of 3,000 | 0 of 3,000 |
| 32 | 2 of 2,396 | 0 of 2,396 | 0 of 2,395 |
| 64 | 15 of 125 | 0 of 125 | 0 of 124 |
| 96 | 34 of 1,164 | 0 of 1,164 | 0 of 1,163 |
| Endless guard, no load | about 110 ms | about 330 ms | about 110 ms |

**Alternatives**

- A higher limit. Rejected: with 160 busy processes and a limit of 1,000 ms, 3 of 72 were still refused.
- A fixed number of tries. Simpler, and it also refused none, but an endless guard takes three times as long to stop, on every machine.

**Files likely to change**

- A new file in `packages/runtime/src/core/`, and the three files above
- A new test file, plus `packages/runtime/tests/runtime-actions.test.ts` if its expected text changes
- `docs/vetting.md`, `docs/runtime-actions.md`, `context/architecture.md`, `PERFORMANCE-STANDARDS.md`: they describe the 100 ms limit
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- A timeout with almost no CPU time used is tried again, and the guard passes. The timeout is simulated, so the test does not depend on load.
- An endless guard is stopped, and its reason uses the new text.
- An endless guard does not use all 20 tries when it uses its CPU time.
- An expression that throws is not tried again.
- Executable criteria and runtime action expressions behave the same way.

## Risks

- Under heavy load an endless guard can take longer to stop. The longest seen was 3.8 seconds; 20 tries give a limit of about 2 seconds plus time spent waiting for the CPU.
- CPU time is counted for the whole process. Other work in the same process can end the retries early, and the result is then the same as today.
- Not measured on Linux or macOS.
- `guardFunction` files have no time limit today, and this does not add one.

## Open Questions

- None.
