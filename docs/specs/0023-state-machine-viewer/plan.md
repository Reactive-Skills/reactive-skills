# Implementation Plan: State Machine Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer` | **Date**: 2026-12-04 | **Spec**: `docs/specs/0023-state-machine-viewer/spec.md`

**Input**: Feature specification from `docs/specs/0023-state-machine-viewer/spec.md`

## Summary

Replace the embedded zoom controls with an Expand action that opens the same rendered statechart in a near full viewport overlay.
The overlay opens readable first (at least actual size), then supports zoom, pan, pinch, fit, source view, and close.
The implementation uses the existing Radix dialog primitives, a small pointer driven pan and zoom controller, and pure geometry helpers that can be tested in the existing Node test environment.
No new runtime dependency is added.

## Technical Context

**Language/Version**: JavaScript with JSX, React 19, Next.js 16 static export.

**Primary Dependencies**: `@radix-ui/react-dialog` (already installed), `mermaid` (already installed), `lucide-react` (already installed), Tailwind CSS 3 with the existing phino tokens.

**Storage**: N/A. Overlay state is component state and is not persisted.

**Testing**: Vitest for pure geometry and SVG size helpers, existing site test suite, Next static build, and a manual browser matrix.

**Target Platform**: Static site served at `reactive-skills.com`, desktop and mobile browsers, light and dark themes.

**Project Type**: Web application package at `apps/site`.

**Performance Goals**: Open and close under 100ms on a mid range laptop, pan and zoom at 60 frames per second for charts up to 40 states, no new network requests, no new dependency bundle.

**Constraints**: Static export, no server rendering requirement, no horizontal page overflow at 390px, keyboard and screen reader operable, reduced motion respected, existing tests must pass.

**Scale/Scope**: 20 registry skills with charts from 6 to 40 or more states, viewports from 390px to 1440px and wider.

## Constitution Check

No `docs/specs/constitution.md` exists.
The constitution state was skipped with a recorded reason.
The following repository gates from `AGENTS.md` and `PERFORMANCE-STANDARDS.md` apply instead.

| Gate | Check | Pre-research | Post-design |
|------|-------|--------------|-------------|
| G1 Site verification | `pnpm --filter @reactive-skills/site test` and `pnpm --filter @reactive-skills/site build` pass | Pass, commands exist | Pass, plan adds tests and keeps build path |
| G2 Copy rules | No em dashes in changed UI copy | Pass, plan forbids them | Pass, copy list uses plain hyphens |
| G3 Accessibility | Keyboard, focus return, labels, reduced motion | Pass, covered by FR-008 and FR-011 | Pass, dialog and keyboard plan cover them |
| G4 Performance | No new dependency, 60fps interaction target, P2 budget for open and close | Pass, custom controller planned | Pass, pure helpers and transform only updates |
| G5 Disclosure | Viewer only, no runtime engine shipped in browser code | Pass, chart string only | Pass, no engine logic added |

## Project Structure

### Documentation (this feature)

```text
docs/specs/0023-state-machine-viewer/
├── plan.md              # This file
├── research.md          # Phase 0 output
├── data-model.md        # Phase 1 output
├── quickstart.md        # Phase 1 output
├── contracts/
│   └── mermaid-viewer.md
├── spec.md              # Approved specification
└── tasks.md             # TASKS state output (not created here)
```

### Source Code (repository root)

```text
apps/site/
├── src/
│   ├── components/
│   │   └── common/
│   │       ├── MermaidViewer.jsx           # modify: remove embedded zoom, add Expand trigger
│   │       └── MermaidExpandedView.jsx     # new: overlay content, controls, pointer handling
│   └── lib/
│       └── viewer/
│           ├── diagramViewport.js          # new: pure fit, clamp, zoom, pinch, size helpers
│           └── highlightActiveState.js     # new: shared active-state DOM highlight
└── tests/
    ├── diagramViewport.test.js             # new: geometry and SVG size tests
    └── noEmDash.test.js                    # existing: copy gate
```

**Structure Decision**: The site already separates shared presentation components under `src/components/common` and pure helpers under `src/lib`.
The feature follows that layout.
`MermaidViewer` stays the single entry point used by the registry and telemetry.
The overlay is a sibling component so the viewer keeps one responsibility per file.
Geometry lives in a pure module so it can be tested without a DOM.

## Phase 0 Research Summary

See `research.md`.
Key decisions: keep the existing dialog primitive, implement pan and zoom with pointer events and pure geometry helpers, read intrinsic size from the SVG `viewBox`, and share one active-state highlight helper between the embedded and expanded views.

## Phase 1 Design Summary

See `data-model.md`, `contracts/mermaid-viewer.md`, and `quickstart.md`.
The overlay state is a small finite set of values: closed, readable, fitted, panned, zoomed, and source view.
Transitions are deterministic and reset when the overlay closes.

## Complexity Tracking

No constitution violations.
No new dependency, route, service, or storage layer is introduced.
