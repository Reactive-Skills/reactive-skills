# Tasks: State Machine Viewer

**Input**: Design documents from `docs/specs/0023-state-machine-viewer/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/mermaid-viewer.md`, `quickstart.md`

**Tests**: Included because the plan requires unit coverage for the geometry helpers and a build gate for the site.

**Organization**: Tasks are grouped by user story so each story can be implemented and verified independently.

## Phase 1: Setup

**Purpose**: Confirm the existing site scripts and baseline before changes.

- [X] T001 Confirm the `dev`, `test`, and `build` scripts in `apps/site/package.json` and run the baseline `pnpm test:site`.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared helpers every story depends on.

**CRITICAL**: No user story work can begin until this phase is complete.

- [X] T002 [P] Implement `getSvgIntrinsicSize`, `fitScale`, `clampScale`, and `fitTransform` in `apps/site/src/lib/viewer/diagramViewport.js` (data-model.md Statechart.intrinsicSize, Viewport.width, Viewport.height, Viewport.padding, Transform.fitScale, Transform.scale, Transform.percent).
- [X] T003 [P] Implement `clampTranslation`, `zoomAtPoint`, `panBy`, and `pinchTransform` in `apps/site/src/lib/viewer/diagramViewport.js` (data-model.md Transform.x, Transform.y).
- [X] T004 [P] Add unit tests for size parsing, fit, clamping, zoom, pan, and pinch in `apps/site/tests/diagramViewport.test.js`.
- [X] T005 [P] Extract the state node matching and stroke styling into `apps/site/src/lib/viewer/highlightActiveState.js` (data-model.md Statechart.activeState).

**Checkpoint**: Geometry and highlight helpers are covered by tests and ready for the overlay.

---

## Phase 3: User Story 1 - Read a dense statechart in an expanded view (Priority: P1) (MVP)

**Goal**: A visitor can expand any rendered statechart into a near full viewport overlay that opens readable, with Fit one action away.

**Independent Test**: Open `http://localhost:3001/registry/tdd-refactor/` at 1440 by 900, expand the chart, and read every label at actual size without browser zoom, then use Fit to see the whole chart.

- [X] T006 [US1] Create `apps/site/src/components/common/MermaidExpandedView.jsx` with the dialog content, title, close path, diagram area, and readable initial transform (data-model.md Statechart.chart, Statechart.svg, Statechart.title, OverlayState.open, OverlayState.view, OverlayState.transform, OverlayState.viewport).
- [X] T007 [US1] Modify `apps/site/src/components/common/MermaidViewer.jsx` to remove the embedded zoom state and buttons, add the `Expand statechart` trigger inside a dialog root, and keep Diagram, Code, and Copy (data-model.md Statechart.svg, Statechart.title, OverlayState.open, OverlayState.view).
- [X] T008 [US1] Wire the `MermaidExpandedView` readable initial transform to the measured viewport and the parsed SVG size in `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Viewport.width, Viewport.height, OverlayState.viewport, Transform.fitScale).
- [X] T009 [US1] Run `pnpm test:site` and `pnpm build:site` and fix failures in `apps/site/src/components/common/MermaidExpandedView.jsx` and `apps/site/src/components/common/MermaidViewer.jsx`.

**Checkpoint**: User Story 1 is the MVP. The chart opens large, readable, and Fit shows the whole diagram.

---

## Phase 4: User Story 2 - Control zoom and pan without losing the diagram (Priority: P1)

**Goal**: A visitor can zoom, pan to every region, and reset to fit without clipping or losing the diagram.

**Independent Test**: Expand a chart with at least 30 states, zoom to 400 percent, pan to all four corners, and fit again.

- [X] T010 [P] [US2] Add zoom in, zoom out, fit buttons, wheel zoom, and the visible actual-size zoom percentage to `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Transform.scale, Transform.fitScale, Transform.percent).
- [X] T011 [P] [US2] Add one pointer drag pan and two pointer pinch handling with pointer capture to `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md PointerSession.pointers, PointerSession.mode, PointerSession.origin, OverlayState.transform).
- [X] T012 [US2] Apply `clampTranslation` after every gesture and on viewport resize in `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Transform.x, Transform.y, Viewport.width, Viewport.height).
- [X] T013 [US2] Extend `apps/site/tests/diagramViewport.test.js` with readable initial transform, actual percent, pinch midpoint, pointer zoom anchor, edge clamp, and resize cases.

**Checkpoint**: User Story 2 works with mouse, touch, and the zoom buttons, and no content is permanently clipped.

---

## Phase 5: User Story 3 - Reach the expanded view from any statechart, including mobile (Priority: P2)

**Goal**: A phone or keyboard visitor can open, navigate, and close the overlay without a mouse.

**Independent Test**: At 390 by 844 and with keyboard only, open a chart, pan, zoom, fit, and close with focus returning to the trigger.

- [X] T014 [P] [US3] Make the overlay full screen on mobile and viewport minus a safe margin on larger screens with no horizontal page overflow in `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Viewport.width, Viewport.height).
- [X] T015 [P] [US3] Add the focusable `Statechart viewport`, arrow key pan, plus and minus zoom, digit zero fit, and accessible names in `apps/site/src/components/common/MermaidExpandedView.jsx`.
- [X] T016 [US3] Verify and adjust focus return, Escape, overlay activation, body scroll lock, and reduced motion behavior in `apps/site/src/components/common/MermaidViewer.jsx` and `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md OverlayState.open).

**Checkpoint**: User Story 3 passes the mobile and keyboard scenarios in `quickstart.md`.

---

## Phase 6: User Story 4 - Keep live context in the expanded view (Priority: P3)

**Goal**: The expanded diagram keeps the same active-state highlight and follows live changes.

**Independent Test**: Open a live telemetry chart, expand it, and confirm the same state is highlighted and follows events.

- [X] T017 [P] [US4] Apply `highlightActiveState` to the expanded container whenever the SVG or active state changes in `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Statechart.activeState).
- [X] T018 [P] [US4] Pass the current live state from `apps/site/src/features/telemetry/LiveTelemetryDeck.jsx` through `MermaidViewer` into the overlay (data-model.md Statechart.activeState, OverlayState.open).

**Checkpoint**: User Story 4 keeps the live context after expansion and during new events.

---

## Phase 7: Polish and Cross-Cutting Concerns

**Purpose**: Finish source parity, performance notes, and full validation.

- [X] T019 [P] Add source view and Copy Mermaid parity inside the overlay in `apps/site/src/components/common/MermaidExpandedView.jsx` (data-model.md Statechart.chart).
- [X] T020 [P] Add performance and risk annotations to every new or materially changed function in `apps/site/src/lib/viewer/diagramViewport.js`, `apps/site/src/lib/viewer/highlightActiveState.js`, `apps/site/src/components/common/MermaidExpandedView.jsx`, and `apps/site/src/components/common/MermaidViewer.jsx` per `PERFORMANCE-STANDARDS.md`.
- [X] T021 Run `pnpm test:site` and `pnpm build:site` and resolve every failure.
- [X] T024 [US1] [US2] Open at the larger of fitted scale and actual size, switch the percentage to actual scale, clamp zoom so Fit and 400 percent actual are always reachable, and update the geometry tests and overlay.
- [X] T022 Run the scenarios in `docs/specs/0023-state-machine-viewer/quickstart.md` and capture the desktop, mobile, keyboard, live, theme, and failure evidence.
- [X] T023 Update `context/progress-tracker.md` with the delivered viewer change.

---

## Dependencies and Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies.
- **Foundational (Phase 2)**: Depends on Setup and blocks every user story.
- **User Stories (Phase 3 to 6)**: Depend on Foundational. US1 is the MVP. US2, US3, and US4 can follow in priority order or in parallel with care around shared files.
- **Polish (Phase 7)**: Depends on the desired user stories.

### User Story Dependencies

- **US1 (P1)**: No dependency on other stories.
- **US2 (P1)**: Builds on the overlay from US1 but its zoom and pan behavior is independently testable.
- **US3 (P2)**: Builds on the overlay from US1 and uses the controls from US2 for its keyboard path.
- **US4 (P3)**: Builds on the overlay from US1 and the shared highlight helper.

### Within Each User Story

- Foundational helpers before overlay integration.
- Fit before zoom and pan.
- Zoom and pan before keyboard and touch polish.
- Highlight helper before live integration.

### Parallel Opportunities

- T002, T003, T004, and T005 touch separate files or separate pure functions and can start together.
- T010 and T011 both edit `MermaidExpandedView.jsx`, so they are not parallel despite different concerns.
- T014, T015, and T019 touch the same overlay file and should run in sequence or be combined by one worker.
- T017 and T018 touch different files and can run together.
- T020, T021, T022, and T023 can run after the story work settles.
- T024 follows T021 and blocks T022.

## Parallel Example: Foundational

```text
T002: Implement fit and size helpers in apps/site/src/lib/viewer/diagramViewport.js
T005: Extract highlight helper in apps/site/src/lib/viewer/highlightActiveState.js
```

## Parallel Example: User Story 4

```text
T017: Apply highlight in apps/site/src/components/common/MermaidExpandedView.jsx
T018: Pass live state in apps/site/src/features/telemetry/LiveTelemetryDeck.jsx
```

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 and Phase 2.
2. Complete Phase 3.
3. Run `pnpm test:site` and `pnpm build:site`.
4. Validate the desktop readability scenario.
5. Demo the expanded fitted chart before adding gestures.

### Incremental Delivery

1. Foundational helpers and tests.
2. US1 gives the readable expanded view.
3. US2 gives zoom and pan.
4. US3 gives mobile and keyboard access.
5. US4 gives live highlight parity.
6. Polish gives source parity, performance notes, and full evidence.

## Notes

- `[P]` means different files and no incomplete dependency.
- Story labels map each task to its acceptance scenarios.
- Every task names an exact file path.
- Run the site test suite after each story checkpoint.
- Keep the Mermaid source unchanged.
