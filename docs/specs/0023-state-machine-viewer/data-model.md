# Phase 1 Data Model: State Machine Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer` | **Date**: 2026-12-04

## Entities

### Statechart

The diagram being viewed.

| Field | Type | Rules |
|-------|------|-------|
| `chart` | string | Required for source view and copy. Never modified by the viewer. |
| `svg` | string | Required for diagram view. Produced by Mermaid from `chart`. |
| `title` | string | Required. Shown in the embedded header and the overlay header. |
| `activeState` | string or null | Optional. Matched against rendered node text and id. |
| `intrinsicSize` | `{ width, height }` or null | Derived from the SVG `viewBox` or numeric width and height attributes. |

Validation:
- A chart without `svg` shows the existing render error and offers the source view.
- A chart without `intrinsicSize` uses a fallback of 1000 by 700 for fit math.
- `intrinsicSize.width` and `intrinsicSize.height` must both be greater than zero.

### Viewport

The visible area inside the overlay.

| Field | Type | Rules |
|-------|------|-------|
| `width` | number | Measured client width, greater than zero. |
| `height` | number | Measured client height, greater than zero. |
| `padding` | number | Fixed safe padding, default 32 pixels. |

### Transform

The diagram position inside the viewport.

| Field | Type | Rules |
|-------|------|-------|
| `fitScale` | number | Computed once per viewport and content size. |
| `scale` | number | Between `min(fitScale, 0.5)` and `4`. |
| `x` | number | Translation in pixels. Clamped by `clampTranslation`. |
| `y` | number | Translation in pixels. Clamped by `clampTranslation`. |
| `percent` | number | Derived as `round(scale * 100)`. 100 percent equals actual size; fit may be below 100 percent. |

### Pointer Session

One active drag or pinch gesture.

| Field | Type | Rules |
|-------|------|-------|
| `pointers` | Map of pointer id to `{ x, y }` | At most two pointers are tracked for pinch. Extra pointers are ignored. |
| `mode` | `idle`, `pan`, or `pinch` | Derived from the number of tracked pointers. |
| `origin` | `{ x, y, tx, ty, distance, midpoint }` | Captured at gesture start or at the last pinch update. |

### Overlay State

| Field | Type | Rules |
|-------|------|-------|
| `open` | boolean | Controlled by the Expand trigger and dialog close events. |
| `view` | `diagram` or `source` | Defaults to `diagram` each time the overlay opens. |
| `transform` | Transform | Reset on each open to the larger of fitted scale and actual size. |
| `viewport` | Viewport | Measured after the overlay content mounts. |

## State Transitions

| From | Event | To | Effect |
|------|-------|----|--------|
| Closed | Expand activated | Open.Readable | Measure viewport, compute `fitScale`, apply the larger of `fitScale` and 1, anchored top-left when the chart is larger than the viewport, set percent to actual scale. |
| Open.Readable | Wheel, pinch, zoom in, or zoom out | Open.Zoomed | Change `scale` around the gesture point or viewport center, then clamp translation. |
| Open.Fitted | Wheel, pinch, zoom in, or zoom out | Open.Zoomed | Change `scale` around the gesture point or viewport center, then clamp translation. |
| Open.Zoomed | Drag, arrow key, or pinch move | Open.Panned | Update `x` and `y`, then clamp translation. |
| Open.Panned | Fit or digit zero | Open.Fitted | Restore `fitScale`, center the diagram, show the whole diagram. |
| Open.Zoomed | Fit or digit zero | Open.Fitted | Restore `fitScale`, center the diagram, show the whole diagram. |
| Open.Readable | Source toggle | Open.Source | Show the Mermaid source, keep the last transform. |
| Open.Fitted | Source toggle | Open.Source | Show the Mermaid source, keep the last transform. |
| Open.Zoomed | Source toggle | Open.Source | Show the Mermaid source, keep the last transform. |
| Open.Source | Diagram toggle | Open.Readable | Return to the diagram with the last transform. |
| Open.Readable | Close, Escape, or overlay activation | Closed | Return focus to the Expand trigger and restore page scroll. |
| Open.Fitted | Close, Escape, or overlay activation | Closed | Return focus to the Expand trigger and restore page scroll. |
| Open.Zoomed | Close, Escape, or overlay activation | Closed | Return focus to the Expand trigger and restore page scroll. |
| Open.Source | Close, Escape, or overlay activation | Closed | Return focus to the Expand trigger and restore page scroll. |
| Open.Fitted | Viewport resize | Open.Fitted | Recompute `fitScale`, keep the fitted view, clamp translation. |
| Open.Readable | Viewport resize | Open.Readable | Keep actual scale where possible, clamp to the new limits, clamp translation. |
| Open.Zoomed | Viewport resize | Open.Zoomed | Recompute `fitScale`, clamp `scale` to the new limits, clamp translation. |
| Open.Readable | Active state changes | Open.Readable | Reapply the highlight only, do not change the transform. |
| Open.Fitted | Active state changes | Open.Fitted | Reapply the highlight only, do not change the transform. |
| Open.Zoomed | Active state changes | Open.Zoomed | Reapply the highlight only, do not change the transform. |

## Invariants

- The overlay never renders without a title and a close path.
- The transform always satisfies `min(fitScale, 0.5) <= scale <= 4`.
- When the scaled content is smaller than the viewport on an axis, it is centered on that axis.
- When the scaled content is larger than the viewport on an axis, its edges cannot move inside the viewport.
- Opening the overlay never renders labels smaller than the embedded view.
- Opening the overlay shows the entry state at the top of a chart that is taller than the viewport.
- Closing the overlay resets the view to diagram and the transform to readable first.
- The active state highlight uses the same matching rule in the embedded and expanded views.
- The embedded view never applies a scale transform.
- The page body does not scroll while the overlay is open.
