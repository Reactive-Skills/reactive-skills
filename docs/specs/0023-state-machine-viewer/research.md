# Phase 0 Research: State Machine Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer` | **Date**: 2026-12-04

## Decision 1: Present the expanded view as an overlay built on the existing dialog primitive

**Decision**: Use `@radix-ui/react-dialog` through the existing `src/components/ui/dialog.jsx` wrapper.
Override the content width and height so the overlay fills the viewport minus a safe margin.
Keep the default close control and Radix focus and scroll behavior.

**Rationale**: The dependency is already installed and used.
Radix provides focus trapping, focus return, Escape handling, overlay click handling, and body scroll lock without custom code.
That directly covers most accessibility and page behavior requirements.

**Alternatives considered**:
- A dedicated page route. Rejected because it adds routing, navigation, and a second page, and the user chose an overlay.
- An inline full width panel. Rejected because it stays limited by page layout and scroll position.
- A custom fixed overlay. Rejected because it duplicates focus, scroll lock, and Escape behavior that Radix already provides.

## Decision 2: Implement pan and zoom with pointer events and pure geometry helpers

**Decision**: Add a small controller in `MermaidExpandedView.jsx` using Pointer Events for drag and two finger pinch, a non passive wheel listener for zoom, and buttons for zoom in, zoom out, and fit.
Put all geometry in `src/lib/viewer/diagramViewport.js` as pure functions.

**Rationale**: The feature needs only pan, wheel zoom, pinch zoom, fit, and reset.
A focused implementation avoids a new dependency and its bundle cost.
Pure functions are testable in the existing Node Vitest environment, which keeps the critical math covered.
Pointer Events unify mouse, touch, and pen and avoid separate mouse and touch code paths.

**Alternatives considered**:
- `react-zoom-pan-pinch`. Rejected because it adds a dependency for a small interaction surface and hides the math from tests.
- `d3-zoom`. Rejected because it is heavier than needed and brings DOM selection patterns the site does not use.
- Native scroll and CSS zoom only. Rejected because it cannot keep a point under the cursor or provide a true fit view.

## Decision 3: Read intrinsic diagram size from the SVG viewBox

**Decision**: Add `getSvgIntrinsicSize(svg)` to parse the `viewBox` attribute, then fall back to numeric `width` and `height` attributes.
Return `null` when neither is usable.

**Rationale**: Mermaid emits a `viewBox` with the diagram's natural coordinate size.
That size is stable across themes and viewport sizes.
Parsing it avoids layout reads before the overlay is visible and makes fit calculation deterministic.

**Alternatives considered**:
- Measure the rendered SVG after mount. Rejected as the primary source because the embedded SVG is constrained to container width, so its measured size is not the intrinsic size.
- Store size during registry sync. Rejected because it adds generated data and a sync change for a value the SVG already carries.

## Decision 4: Scale the SVG with a CSS transform

**Decision**: Render the SVG inside a fixed size layer and apply `translate(x, y) scale(k)` to that layer.
Set the layer size to the intrinsic SVG size.
Do not rewrite the Mermaid `viewBox` during interaction.

**Rationale**: CSS transforms are composited and keep pointer math simple.
SVG text and strokes stay vector based and crisp at any scale.
The Mermaid source and rendered markup remain untouched.

**Alternatives considered**:
- Rewrite the `viewBox` on every gesture. Rejected because it needs coordinate conversion in both directions and is easier to get wrong for pan.
- Rasterize to canvas. Rejected because it loses text sharpness and accessibility.

## Decision 5: Share one active-state highlight helper

**Decision**: Extract the current DOM highlight logic from `MermaidViewer` into `src/lib/viewer/highlightActiveState.js`.
Call it for the embedded container and the expanded container whenever `activeState` or the rendered SVG changes.

**Rationale**: Live telemetry must keep the same highlight after expansion and while events arrive.
One helper keeps matching rules identical and avoids two copies drifting.

**Alternatives considered**:
- Duplicate the effect in the overlay. Rejected because the matching rule would diverge.
- Re-render a second Mermaid chart with highlight classes in the source. Rejected because the chart source is generated and must stay unchanged.

## Decision 6: Remove embedded zoom controls

**Decision**: Delete the embedded scale state and buttons from `MermaidViewer`.
Add one Expand trigger in the same control area.
Keep the Diagram and Code toggle and the Copy Mermaid action.

**Rationale**: The embedded scale control clips content and cannot pan, which is the reported problem.
Keeping both models would leave a misleading control next to the new one.
The user chose replacement.

**Alternatives considered**:
- Keep both. Rejected because the old control remains broken and adds confusion.
- Keep zoom on desktop only. Rejected because it splits behavior by device for no user benefit.

## Decision 7: Keyboard model for the overlay

**Decision**: Make the diagram viewport focusable with an accessible name.
Arrow keys pan by a fixed step.
Plus and minus zoom around the viewport center.
Digit zero fits the diagram.
All controls also exist as buttons.

**Rationale**: Drag and pinch alone exclude keyboard users.
A focusable viewport with documented keys keeps the interaction operable without adding a toolbar for every direction.

**Alternatives considered**:
- Buttons only. Rejected because panning would be impossible by keyboard.
- Roving focus across states. Rejected because the overlay does not expose individual state nodes.

## Decision 8: Verification approach

**Decision**: Add unit tests for `diagramViewport.js`, run the existing site suite and static build, then run a manual browser matrix at 1440 by 900 and 390 by 844 in light and dark themes.
Check keyboard only operation and reduced motion.

**Rationale**: The site test environment is Node based and has no DOM harness.
Pure geometry covers the risky math without adding a browser test stack.
The remaining risks are visual and interaction based, so a browser matrix is the right evidence.

**Alternatives considered**:
- Add jsdom and React Testing Library. Rejected because it adds test dependencies for one component and still cannot verify real pointer capture or layout.
- Add Playwright. Rejected for this scope because the repository has no browser test harness and the feature is small.

## Performance Notes

Opening and closing the overlay is a P2 lifecycle operation with a target under 100ms.
Pointer move handling is a P0 style interaction path and must stay under 5ms per event for charts up to 40 states.
The implementation updates only one transform style per frame and never re-renders the Mermaid chart during a gesture.
No new network request is introduced.

## Open Questions

None.
