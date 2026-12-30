# Bug assessment: inspect-substates-guards

- **Slug:** inspect-substates-guards
- **Date:** 2026-12-30
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/160 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid, with one more defect found
- **Severity:** high, raised from medium. `inspect` also starts a run, which can lead a later command to the wrong one.

## Report

> - A skill with substates lists only the parent. The README says that `inspect` prints substates.
> - A transition with `guardFunction` shows an empty guard, so it looks unguarded.
> - For a new skill `inspect` prints `version: 2.1.0`, which is the schema version, while `validate` prints `version: unknown`.
>
> **Wanted:** substates with their transitions, the name of the guard function, and one answer for the version in both commands.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: medium.

## Symptom

`inspect` leaves out substates and their transitions, shows an empty guard for guard functions, and prints the schema version as the version.
It also creates a run in the current folder.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, in a temporary folder.

With a skill that has a parent `WORK`, a substate `WORK.WRITE`, one guard function and no `version`:

1. `inspect` printed 3 states and 2 transitions. `validate` counted 4 and 4.
2. `inspect` printed `version: 2.1.0`, and `validate` printed `version: unknown`.
3. After `inspect` in a folder without runs, `.reactive/skills/notes/` held a ledger and an active run.
4. An unnamed `emit` in that folder was then accepted by the run that `inspect` had created, while the real run was in another folder.

## Suspected Code Paths

- `apps/axi/src/commands/inspect.ts`, `inspectCommand`: reads only the top level of `states`, prints only `guard`, uses `schema_version` as `version`, and opens an `FSMEngine` to read the manifest. Opening the engine creates the run.
- `apps/axi/src/commands/guard-inspection.ts`: reads the manifest with `SkillManifestSchema` and starts no run.
- `apps/axi/src/workspace-binding.ts`, `selectRoot`: a folder counts as having a run when the store folder exists, so step 4 also gets past the refusal added in #157.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction. Step 4 was run on 0.23.0, and the same code is on `main`.
`inspect` was written before substates and guard functions, and uses the engine as a manifest reader.

## Proposed Remediation

**Preferred**

1. Read the manifest with `SkillManifestSchema`, as targeted inspection does. `inspect` then writes nothing.
2. List substates with their full names, such as `WORK.WRITE`, and count as `validate` does.
3. Show the guard function's path. A transition decided only by a judgment also shows an empty guard today, so show `judgment:<type>`. A transition with several checks shows all of them.
4. Print `version` from the manifest, or `unknown`, and `schema_version` as its own field, as `validate` does.

**Alternative:** keep the engine and point it at a temporary folder. Rejected, because reading a manifest needs no engine.

**Files likely to change**

- `apps/axi/src/commands/inspect.ts`
- `apps/axi/tests/commands/inspect.test.ts`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- `inspect` on a skill with substates lists full names, and its counts match `validate`.
- Guard function and judgment transitions do not show an empty guard.
- `version` matches `validate` when the manifest has one and when it does not.
- `inspect` leaves the folder unchanged.

## Risks

- The output changes for anyone who reads `version` as the schema version, or counts only top-level states.
- `reactive_inspect` over MCP returns the whole manifest, so it does not have the display gaps. It still opens the run, which is not changed here.

## Open Questions

- `init` also writes the schema version as `version` in `skill-release.json`. Recommended: leave it for a separate issue.
