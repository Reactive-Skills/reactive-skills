# Bug assessment: init-next-steps

- **Slug:** init-next-steps
- **Date:** 2026-12-30
- **Source:** https://github.com/Reactive-Skills/reactive-skills/issues/161 (host github.com, allowlisted, read with `gh`)
- **Verdict:** valid
- **Severity:** low

## Report

> - After `init`, nothing says to edit the description in `SKILL.md`. That is what an agent reads to decide when to use the skill.
> - `STATECHART.md` does not change when `skill.yaml` is edited, and `validate` does not mention it.
>
> **Wanted:** the next steps of `init` name the description, and `validate` warns when `STATECHART.md` no longer matches, or a command writes it again.
>
> Seen with @reactive-skills/axi 0.23.0. Suggested priority: low.

## Symptom

The next steps after `init` do not mention the description in `SKILL.md`.
`validate` does not notice that `STATECHART.md` is out of date.

## Reproduction

Run with `@reactive-skills/axi` 0.23.0 on Windows, in a temporary folder.

1. `init notes` printed three next steps: `inspect`, `events` and editing `skill.yaml`. The description in `SKILL.md` was the generated sentence.
2. `skill.yaml` was replaced with other states. `validate` printed warnings about unused prompt files, but none about `STATECHART.md`, which still showed the old states.

## Suspected Code Paths

- `apps/axi/src/suggestions.ts`, case `init`: the next steps.
- `apps/axi/src/commands/validate.ts`: never reads `STATECHART.md`.
- `apps/axi/src/commands/init.ts`, `createStatechartMarkdown`: the generated chart leaves out `BYPASS_DETECTED`, which the generated manifest declares.

## Root Cause Hypothesis

Confidence: high, from the code and the reproduction.
Both checks were never written.

## Proposed Remediation

**Preferred**

1. The first next step after `init` is to edit the description in `skills/<name>/SKILL.md`, and says that agents read it to decide when to use the skill. The step about `skill.yaml` also mentions `STATECHART.md`. `validate` does not check the description, so editing it is safe.
2. `validate` gives one warning when `STATECHART.md` exists and does not mention a state or signal from `skill.yaml`, and lists the missing names. `BYPASS_DETECTED` is left out of the check, because generated charts do not show it.

**Alternative:** a command that writes `STATECHART.md` again. Rejected for now, because it would overwrite charts that people arranged by hand.

**Files likely to change**

- `apps/axi/src/suggestions.ts`
- `apps/axi/src/commands/validate.ts`
- `apps/axi/tests/commands/validate.test.ts`, `apps/axi/tests/commands/init-cli.test.ts`
- `context/progress-tracker.md`

**Regression tests**, written first and seen failing

- The next steps after `init` name `SKILL.md` and its description.
- A skill fresh from `init` has no chart warning.
- Adding or renaming a state or signal gives a warning that lists it.
- A skill without `STATECHART.md` gets no warning.

## Risks

- New warnings for existing skills. In a scan of 83 local charts, 7 miss at least one name. Warnings do not fail `validate`.
- Limits: a removed state or a changed target is not noticed. Comparing the arrows would find them, but it reported 27 of the 83 charts, mostly because charts group or shorten transitions.

## Open Questions

- Is a check by name enough? Recommended: yes, given the scan.
