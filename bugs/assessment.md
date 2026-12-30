# Bug assessment: workspace-run-selection

- **Slug:** workspace-run-selection
- **Date:** 2026-12-29
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/157 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid, as a change to documented behavior
- **Severity:** high. A command in one project can change another project's run.

## Report

> Start a run of a skill in one folder, copy the project to another, and `emit` there. The signal goes to the first folder's run. The output only has `workspace_warning: "caller_directory_differs"`.
>
> After runs in two folders, `emit` in a third fails with "Ambiguous workspace" and lists the other two folders, but not the current one.
>
> **Wanted:** the folder the command is called in comes first. A run elsewhere is used only when it is named, with `--job` for example. The ambiguity message also offers the current folder.
>
> Related: #14, #45, #79.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: high.

## Symptom

An unnamed `emit` in a folder without a run goes to a run in another folder, with only a warning.
With runs in two other folders, it fails and does not mention the current folder.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, with a separate workspace catalog in a temporary folder.

1. In folder `a`, start `demo` and move it to `UPGRADE.TEST`.
2. Copy only `skills/` to folder `b`, and run `emit demo PASSED` there. The run in `a` moved to `DONE`. The output had `workspace_warning: "caller_directory_differs"` and exit code 0. Nothing was written in `b`.
3. Start a run in `b`, then run `emit demo GO` in folder `c`. It failed with "Ambiguous workspace for 'demo'", listing `b` and `a` but not `c`.

## Suspected Code Paths

- `apps/axi/src/workspace-binding.ts`, `selectRoot`: when no store contains the caller, `matches` falls back to every known store. With one match it is used, and with several the error lists only those.
- `docs/workspace-binding.md`, "Later commands": documents this fallback.
- `apps/axi/tests/commands/workspace-binding.test.ts`, "emits to a lone cataloged store from outside it but refuses reset without --workspace": tests it.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction.
This was a deliberate choice, so that a run started in a project can be continued from another folder (#14).
The rule makes no difference between a run named with `--job` and an unnamed one, so an unnamed command can reach a run the caller did not mean.
`reset` already refuses this case.

## Proposed Remediation

**Preferred**

1. Without `--job`, `--workspace` or `WORKSPACE_DIR`, commands that can change a run (`state`, `emit`, `approve`, `evidence`, `rebuild-sqlite`) use only a store that contains the caller's folder. `state` is included because it can start a run.
2. When there is none and runs exist elsewhere, refuse and change nothing. The message names the current folder first, says how to start a run there with `invoke`, then lists the other folders with their `--workspace` flag.
3. Use the same message when several other folders match.
4. A run named with `--job` is still found from any folder, as #14 needs.
5. Read-only commands (`events`, `jobs`, `view`, `watch`) keep today's behavior and warning.

**Alternative:** start a new run in the current folder. Rejected, because an agent that changed folders would silently get a second run at the first state, which is the problem in #14 and #26.

**Files likely to change**

- `apps/axi/src/workspace-binding.ts`
- `apps/axi/tests/commands/workspace-binding.test.ts`
- `docs/workspace-binding.md`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- An unnamed `emit` and `state` in a copied project refuse, and the first folder's events do not change.
- With runs in two other folders, the message names the current folder first.
- A run named with `--job` still works from another folder.
- The existing lone-store test changes to expect a refusal without `--job` or `--workspace`.

## Risks

- **Behavior change.** An agent that starts a run with `--workspace`, then sends unnamed signals from another folder, will be refused. The message gives the flag to add. This needs a line in the release notes.
- `--job` with a common name can still match a run in another folder. That is explicit, so it stays.

## Open Questions

- Should read-only commands also stay in the current folder? Recommended: no, since they change nothing and already warn.
