# Test: workspace-run-selection

- **Slug:** workspace-run-selection
- **Date:** 2026-12-30
- **Attempt:** 1
- **Result:** verified

## Summary

An unnamed command no longer changes a run in another folder, and named jobs still work from anywhere.

## Checks Performed

| Check | Command | Result | Note |
| --- | --- | --- | --- |
| Original reproduction | built CLI, `emit demo PASSED` in a copied project | pass | Exit code 1; the first run did not move |
| Runs in two other folders | built CLI, `emit demo GO` in a third folder | pass | Current folder named first |
| Named job from another folder | built CLI, `emit demo FAILED --job shared` | pass | Still allowed, with the warning |
| Regression tests | `vitest run tests/commands/workspace-binding.test.ts` | pass | Failed before the fix, see `fix.md`; six known Windows failures remain |
| Full suites, type-check and site build | GitHub CI on Node 22 and 24, Linux | pass | PR #165 |
| Full AXI suite on Windows | `pnpm test:axi` | no regression found | 69 failures, as on unmodified `main`; one of them differs and passed three reruns |

## Output Excerpts

```
error: No run of 'demo' in <folder b>
code: NOT_FOUND
help[2]:
  Run `reactive-skills-axi invoke demo` to start one here
```

## Residual Risks

- Agents that send unnamed signals from another folder are now refused. This needs a line in the release notes.
- `emit-signal-args.test.ts` fails now and then on Windows under load, also on `main`.

## Recommendation

Merge.
