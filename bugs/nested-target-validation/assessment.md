# Bug assessment: nested-target-validation

- **Slug:** nested-target-validation
- **Date:** 2026-12-29
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/156 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid
- **Severity:** high. A skill that passes `validate` can put a run into a state it cannot leave.

## Report

> Two mistakes in a skill with substates pass `validate`, and then a run cannot go on.
>
> **1. The short name of a substate.** `target: FIX` instead of `target: UPGRADE.FIX`:
> ```
> error: Active state definition not found: FIX
> code: RUNTIME_ERROR
> ```
> The run now stands in a state that does not exist, and every later signal answers `transitioned: "false"`.
>
> **2. A parent without `initial_substate`.** The agent gets "Execute instructions for state: UPGRADE", and none of the signals of the substates work.
>
> **Wanted**
> - `validate` reports both, and for the first names the full target.
> - The runtime refuses a transition to an unknown state before it records it.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: high.

## Symptom

`validate` accepts a transition to a substate's short name, and a parent state without `initial_substate`.
At run time the first leaves the run in a state that does not exist, and the second leaves it in a parent whose substate signals do nothing.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, on two small skills in a temporary folder.

1. `target: FIX` instead of `UPGRADE.FIX`. `validate` reported nothing about the target. `emit FAILED` gave `Active state definition not found: FIX` with exit code 0. The ledger already held `STATE_TRANSITION` to `FIX`. After that, `emit RETRY` gave `transitioned: "false"` and `state` failed with the same error.
2. `UPGRADE` without `initial_substate`. `validate` reported nothing about it. `emit GO` moved to `UPGRADE` with the prompt "Execute instructions for state: UPGRADE". `emit PASSED`, a signal of its substate `TEST`, gave `transitioned: "false"`.

The test skills had no bootloader block, so `validate` did report that one unrelated error.

## Suspected Code Paths

- `apps/axi/src/commands/validate.ts`, `registerStates`: adds both the full name and the short name (`allStateNames.add(sName)`), so any substate's short name counts as a valid target.
- The same set checks `initial_state` and `judgment.escalate.target`, so they have the same gap.
- `apps/axi/src/commands/validate.ts`, `registerStates`: checks `initial_substate` only when it is present.
- `packages/runtime/src/core/fsm-engine.ts`, signal handling: splits the target, resolves it and calls `transitionBetweenPaths` without checking that the state exists.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction.
The validator and the engine disagree about names: the engine only resolves full paths from the root, while the validator also accepts short names.
The engine trusts the target and records the transition before anything looks the state up.

## Proposed Remediation

**Preferred**

1. In `validate`, accept only full names as transition and escalation targets. When a short name matches a substate, name the full target in the error.
2. In `validate`, require `initial_state` to be a top-level state, because the engine does not split it on dots.
3. In `validate`, report a parent that has substates and no `initial_substate` as an error.
4. In the engine, refuse a transition or fallback to an unknown state before invoking a child skill or recording `STATE_TRANSITION`. Use the existing `SIGNAL_REFUSED` path, so the run stays where it was and the output has a `refusal_reason`.

**Alternative:** let the engine resolve short names. Rejected, because two parents can have a substate with the same name.

**Files likely to change**

- `apps/axi/src/commands/validate.ts`
- `packages/runtime/src/core/fsm-engine.ts`
- `apps/axi/tests/commands/validate.test.ts`
- `packages/runtime/tests/hsm-bubbling.test.ts`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- `validate` rejects `FIX` and suggests `UPGRADE.FIX`, and does the same for an escalation target.
- `validate` rejects a parent without `initial_substate`, and a nested `initial_state`.
- The engine refuses an unknown target, keeps the state and context, and records no `STATE_TRANSITION`. A correct signal still works afterwards.

## Risks

- A skill that passed `validate` can now fail. A scan of 321 local manifests, 109 with substates and including installed copies, found none affected.
- The engine change is on the signal path. It adds one lookup in memory, and the performance gate has to stay green.

## Open Questions

- None that block the fix. A run that is already stuck still needs `reset`; repairing it is out of scope.
