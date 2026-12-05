# Feature Specification: State Machine Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer`

**Created**: 2026-12-04

**Status**: Draft

**Input**: User description: "The state machines are hard to read even when you use the zoom feature. I think we should be able to open them up to make them easier to view. Let's discuss a plan."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read a dense statechart in an expanded view (Priority: P1)

A visitor opens a skill detail page and sees a statechart that is too small to read.
The visitor activates an "Expand" control on the diagram.
The diagram opens in a view that uses most of the screen, with labels large enough to read without browser zoom.

**Why this priority**: The core complaint is readability.
Without a larger viewing surface, the rest of the feature has no value.

**Independent Test**: Open any skill detail page at 1440 by 900, expand its statechart, and confirm every state label and transition label is readable without changing browser zoom.

**Acceptance Scenarios**:

1. **Given** a skill detail page with a rendered statechart, **When** the visitor activates the expand control, **Then** the statechart opens in a view that occupies at least 90 percent of the viewport width and height, minus safe margins.
2. **Given** the expanded view is open, **When** the visitor reads the diagram without changing browser zoom, **Then** state names and transition labels are legible for charts of up to 40 states.
3. **Given** the expanded view is open, **When** the visitor closes it, **Then** the page returns to the same scroll position and the expand control regains focus.

---

### User Story 2 - Control zoom and pan without losing the diagram (Priority: P1)

A visitor opens a large statechart in the expanded view.
The visitor zooms in to inspect one region and pans to another region.
The diagram is never clipped, and the visitor can always return to a fitted view.

**Why this priority**: The current zoom makes the diagram harder to use because scaled content is clipped and cannot be navigated.
Expanded viewing only works if the visitor can move around the diagram.

**Independent Test**: Expand a statechart with at least 30 states, zoom to the maximum, pan to every corner, then reset to fit and confirm the full diagram is visible.

**Acceptance Scenarios**:

1. **Given** the expanded view is open, **When** the visitor zooms in, **Then** the visible diagram grows and the visitor can pan to any part of it without content being cut off by the viewport.
2. **Given** the visitor has zoomed and panned, **When** the visitor activates "Fit" or "Reset", **Then** the full diagram returns to view at its initial scale.
3. **Given** the visitor zooms to the maximum or minimum, **When** the visitor tries to zoom further, **Then** the zoom stops at the defined limit and the control communicates the limit.

---

### User Story 3 - Reach the expanded view from any statechart, including mobile (Priority: P2)

A visitor on a phone or with a keyboard opens a skill page.
The visitor can discover and open the expanded view, navigate it, and close it without a mouse.

**Why this priority**: The registry is public, and a large share of visitors use small screens or assistive input.
A desktop-only expansion still leaves the main complaint unsolved for them.

**Independent Test**: At 390 pixels wide and with keyboard only, open a statechart, move focus into the expanded view, zoom, pan, and close it.

**Acceptance Scenarios**:

1. **Given** a narrow viewport, **When** the visitor opens the expanded view, **Then** the diagram uses the full available screen and the page does not scroll horizontally.
2. **Given** the expanded view is open, **When** the visitor presses Escape, **Then** the view closes and focus returns to the expand control.
3. **Given** the expanded view is open, **When** the visitor uses keyboard or touch input, **Then** all zoom, pan, and close controls are operable and labeled.

---

### User Story 4 - Keep live context in the expanded view (Priority: P3)

A visitor watching live telemetry expands the statechart.
The expanded diagram continues to highlight the active state and reflects new events.

**Why this priority**: The live deck already highlights the active state.
Expanding must not silently drop that context.

**Independent Test**: Open the live telemetry view, start a run or replay events, expand the diagram, and confirm the active state highlight follows the same state shown before expansion.

**Acceptance Scenarios**:

1. **Given** a live telemetry statechart with an active state, **When** the visitor expands it, **Then** the same state is highlighted in the expanded view.
2. **Given** the expanded live view is open, **When** the active state changes, **Then** the highlight moves to the new state.

---

### Edge Cases

- A statechart with a single state or fewer than five states must not open into an oversized, mostly empty view.
- A statechart wider than it is tall must fit to width first, and a taller chart must fit to height first.
- A chart that fails to render must still offer the source view and a clear error, and must not offer a broken expand control.
- The expanded view must respect the visitor's reduced-motion preference.
- The expanded view must work when JavaScript loads slowly or the chart renders after the page.
- The expanded view must not trap focus or leave the page behind scrollable.
- The expanded view must not break browser back navigation or add history entries that surprise the visitor.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every rendered statechart MUST expose a visible, labeled control that opens an expanded view.
- **FR-002**: The expanded view MUST use at least 90 percent of viewport width and height on desktop, minus safe margins, and the full available screen on mobile.
- **FR-003**: The expanded view MUST initially open at the larger of the fitted scale and actual size, so labels are never smaller than in the embedded view; Fit MUST still show the whole diagram.
- **FR-004**: Visitors MUST be able to zoom in, zoom out, and reset to the fitted view inside the expanded view.
- **FR-005**: Zoom MUST have defined minimum and maximum levels, and the current level MUST be discoverable as an actual-size percentage, so 100 percent equals the diagram's rendered size.
- **FR-006**: Visitors MUST be able to pan to every part of a zoomed diagram, and no diagram content may be permanently clipped.
- **FR-007**: The expanded view MUST close by explicit close control, Escape key, and pointer activation outside the diagram where the presentation allows it.
- **FR-008**: Closing the expanded view MUST return focus to the control that opened it and restore the previous page scroll position.
- **FR-009**: The page behind the expanded view MUST NOT scroll while the view is open.
- **FR-010**: The expanded view MUST preserve the diagram title and any active-state highlight shown in the embedded view.
- **FR-011**: The expanded view MUST be operable by keyboard and touch, with accessible names for all controls.
- **FR-012**: The expanded view MUST NOT introduce horizontal page overflow at 390 pixels wide.
- **FR-013**: The embedded diagram MUST remain available and keep its source view; its scale controls are replaced by the expand control.
- **FR-014**: The feature MUST work in both the static statechart section and the live telemetry section.
- **FR-015**: The expanded view MUST offer the same Mermaid source access as the embedded view.
- **FR-016**: The feature MUST preserve the site's existing light and dark themes.
- **FR-017**: The expanded view MUST be presented as an in-page overlay.
- **FR-018**: The expanded view MUST support pan and zoom only, with no state list or search in the first version.
- **FR-019**: On touch devices, the expanded view MUST support pan and pinch zoom, and MUST offer Fit to show the whole diagram.
- **FR-020**: The embedded diagram MUST NOT keep its own scale controls; the expand control becomes its primary viewing action.

### Key Entities

- **Statechart**: The Mermaid diagram source and its rendered visual for one skill.
- **Expanded view**: A temporary viewing surface for one statechart, with its own zoom, pan, and close state.
- **Active state**: The state currently highlighted by live telemetry, if any.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: At 1440 by 900, a reviewer can read every state and transition label in a 40-state chart without changing browser zoom.
- **SC-002**: A reviewer can open, zoom, pan to all four corners, reset, and close the expanded view in under 30 seconds without instructions.
- **SC-003**: No statechart content is clipped at any supported zoom level.
- **SC-004**: At 390 pixels wide, the page has zero horizontal overflow with the expanded view open or closed.
- **SC-005**: Keyboard-only and screen-reader reviewers can complete open, zoom, pan, and close with no focus traps.
- **SC-006**: Existing site tests for the registry and telemetry continue to pass.

## Assumptions

- The Mermaid source remains the single source of truth, and the feature does not rewrite chart content.
- The site stays a static export with no server-side rendering requirement.
- The existing interaction patterns and theme system are reused.
- The embedded diagram keeps its current placement; expansion is an additional viewing mode.
- Desktop and mobile share one expanded-view behavior, with size adapting to the viewport.
- Deep linking to an expanded chart is out of scope for the first version.

## Clarifications

### Session 2026-12-04

- Q: How should the expanded state machine appear when a visitor opens it? → A: In-page overlay.
- Q: Inside the expanded view, how should a visitor find a specific state? → A: Pan and zoom only.
- Q: On a phone, how should the expanded view handle a statechart that is wider than the screen? → A: Fit then pan and pinch.
- Q: What should happen to the existing zoom buttons on the embedded diagram? → A: Replace embedded zoom with Expand.
- Q: What should happen when fitting the whole diagram would shrink labels below their actual size? → A: Open at actual size, keep Fit available, and show zoom as actual-size percentage.
