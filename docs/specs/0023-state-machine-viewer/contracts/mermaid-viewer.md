# UI Contract: Mermaid Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer` | **Date**: 2026-12-04

## Component: `MermaidViewer`

Existing entry point used by the registry detail view and the live telemetry deck.

### Props

| Prop | Type | Required | Behavior |
|------|------|----------|----------|
| `chart` | string | Yes | Mermaid source. Used for rendering, source view, and copy. |
| `title` | string | No | Header label. Defaults to `Statechart Topology`. |
| `className` | string | No | Extra classes for the outer card. |
| `activeState` | string | No | State name to highlight in both embedded and expanded diagrams. |

### Visible controls

| Control | Accessible name | Behavior |
|---------|-----------------|----------|
| Diagram | `Show diagram` | Shows the rendered chart. |
| Code | `Show source` | Shows the Mermaid source. |
| Expand | `Expand statechart` | Opens the overlay at the larger of fitted scale and actual size. |
| Copy Mermaid | `Copy Mermaid` | Copies the source. |

The embedded view MUST NOT render zoom in, zoom out, or reset scale controls.

### States

- Loading: shows a progress indicator and the text `Rendering statechart`.
- Error: shows `Diagram preview unavailable`, the error text, and a control to show the source.
- Ready: shows the diagram or source, plus Expand and Copy.

## Component: `MermaidExpandedView`

Overlay content rendered inside the shared dialog root.

### Props

| Prop | Type | Required | Behavior |
|------|------|----------|----------|
| `chart` | string | Yes | Source for the source view and copy. |
| `svg` | string | Yes | Rendered SVG for the diagram view. |
| `title` | string | Yes | Dialog title and header label. |
| `activeState` | string | No | State name to highlight. |

### Dialog contract

- The overlay has `role="dialog"` and `aria-modal="true"` through the dialog primitive.
- The dialog title is the chart title.
- The overlay closes on the close control, Escape, and activation outside the content.
- Focus returns to the Expand trigger after close.
- The page body does not scroll while the overlay is open.
- The overlay uses the full viewport on mobile and the viewport minus a safe margin on larger screens.

### Visible controls

| Control | Accessible name | Behavior |
|---------|-----------------|----------|
| Zoom in | `Zoom in` | Multiplies scale by 1.25, clamped to the maximum. |
| Zoom out | `Zoom out` | Divides scale by 1.25, clamped to the minimum. |
| Fit | `Fit diagram` | Restores `fitScale` and centers the diagram. |
| Diagram | `Show diagram` | Shows the rendered chart. |
| Source | `Show source` | Shows the Mermaid source. |
| Copy Mermaid | `Copy Mermaid` | Copies the source. |
| Close | `Close` | Closes the overlay. |

The zoom percentage is visible text and reflects actual size: 100% equals the diagram's rendered size.
The fitted view is available at any time and shows its own percentage, which may be below 100%.
The percentage and controls never report a scale outside the clamp limits.

### Viewport contract

- The diagram viewport is focusable and has the accessible name `Statechart viewport`.
- Arrow keys pan by 40 pixels.
- Plus and minus keys zoom around the viewport center.
- Digit zero fits the diagram.
- Wheel zoom is centered on the pointer.
- Drag pans with one pointer.
- Two pointers pinch to zoom and move together to pan.
- The cursor is `grab` when idle and `grabbing` while panning.
- The viewport uses `touch-action: none` so touch gestures do not scroll the page.
- Reduced motion removes overlay entrance and exit animation.

## Module: `src/lib/viewer/diagramViewport.js`

Pure functions with no DOM access.

| Export | Signature | Contract |
|--------|-----------|----------|
| `MIN_ZOOM_RATIO` | number | `0.5`. Preferred minimum actual scale; fit below 0.5 remains reachable. |
| `MAX_ZOOM_RATIO` | number | `4`. Maximum actual scale. |
| `ZOOM_STEP` | number | `1.25`. Multiplier per button or key press. |
| `PAN_STEP` | number | `40`. Pixels per arrow key press. |
| `FIT_PADDING` | number | `32`. Pixels reserved around the fitted diagram. |
| `getSvgIntrinsicSize` | `(svg) => {width, height} or null` | Parses `viewBox` first, then numeric `width` and `height`. Returns null when neither is valid. |
| `fitScale` | `(content, viewport, padding) => number` | Returns the scale that fits the content inside the viewport minus padding, capped at 2 so small charts do not stay tiny. Never returns zero or a negative number. |
| `clampScale` | `(scale, fit) => number` | Clamps between `min(fit, MIN_ZOOM_RATIO)` and `MAX_ZOOM_RATIO`. |
| `clampTranslation` | `(transform, content, viewport) => {x, y}` | Centers an axis when the scaled content is smaller than the viewport, otherwise prevents gaps at the edges. |
| `zoomAtPoint` | `(transform, nextScale, point, content, viewport) => Transform` | Changes scale while keeping the content point under `point` fixed, then clamps scale and translation. |
| `panBy` | `(transform, delta, content, viewport) => Transform` | Adds a delta and clamps translation. |
| `pinchTransform` | `(transform, gesture, content, viewport) => Transform` | Applies distance ratio zoom around the midpoint and midpoint movement, then clamps. |
| `fitTransform` | `(content, viewport, padding) => Transform` | Returns the fitted, centered transform; percent is the actual fitted scale. |
| `initialTransform` | `(content, viewport, padding) => Transform` | Returns a transform at `max(fitScale, 1)` so labels never open smaller than actual size, anchored at the top-left when the chart is larger than the viewport. |

## Module: `src/lib/viewer/highlightActiveState.js`

| Export | Signature | Contract |
|--------|-----------|----------|
| `highlightActiveState` | `(container, activeState) => void` | Adds the active class and stroke styles to matching state nodes and removes them from other nodes. Does nothing when `container` or `activeState` is missing. Never throws on unexpected SVG markup. |
| `clearActiveState` | `(container) => void` | Removes the active class and inline stroke styles from all state nodes. |

## Accessibility contract

- Every icon only control has an accessible name.
- The overlay title is announced when it opens.
- Focus stays inside the overlay while it is open and returns to the trigger when it closes.
- The source view is readable as text and does not rely on color.
- The zoom percentage is exposed as text, not only as a visual bar.
- All controls meet the site's existing focus ring treatment.

## Failure contract

- A render error keeps the source view available and does not show Expand.
- A missing intrinsic size falls back to 1000 by 700 and does not block the overlay.
- A gesture with more than two pointers ignores extra pointers.
- Losing pointer capture ends the gesture without changing the transform further.
