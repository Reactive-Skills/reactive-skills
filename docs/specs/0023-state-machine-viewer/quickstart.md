# Quickstart: State Machine Viewer

**Feature Directory**: `docs/specs/0023-state-machine-viewer` | **Date**: 2026-12-04

## Prerequisites

- Node.js 22.13.0 or newer.
- pnpm 11.24.0 through Corepack.
- A Chromium or Firefox browser with device emulation for the mobile scenario.

## Setup

```powershell
pnpm install
```

## Automated validation

```powershell
pnpm test:site
pnpm build:site
```

Expected outcomes:
- `pnpm test:site` passes, including the new `diagramViewport` tests.
- `pnpm build:site` completes the static export with no type or lint failure.
- No new dependency appears in `apps/site/package.json`.

## Run the site

```powershell
pnpm dev:site
```

Open `http://localhost:3001/registry/tdd-refactor/` for a medium chart.
Open `http://localhost:3001/registry/jsm-workflow/` for a dense chart.

## Scenario 1: Desktop readability

1. Set the browser viewport to 1440 by 900.
2. Open the `tdd-refactor` registry page.
3. Activate `Expand statechart`.
4. Confirm the overlay covers at least 90 percent of the viewport width and height.
5. Confirm every state name and transition label is readable at the initial actual size without browser zoom.
6. Activate `Fit diagram` and confirm the whole diagram is visible and the percentage drops below 100 percent if needed.
7. Scroll the wheel up over the diagram and confirm the diagram zooms toward the pointer.
8. Drag the diagram and confirm every corner can be reached.
9. Activate `Fit diagram` and confirm the whole diagram is visible again.
10. Activate `Close` and confirm the page returns to the same scroll position and focus returns to `Expand statechart`.

## Scenario 2: Mobile

1. Set the browser viewport to 390 by 844 with touch emulation.
2. Open the `jsm-workflow` registry page.
3. Confirm the page has no horizontal scrollbar before expanding.
4. Activate `Expand statechart`.
5. Confirm the overlay uses the full screen and the page behind does not scroll.
6. Confirm the diagram opens readable and `Fit diagram` shows the whole diagram.
7. Pinch to zoom and drag with one finger to pan.
8. Confirm the page still has no horizontal scrollbar after closing.
9. Confirm the close control is reachable with a thumb.

## Scenario 3: Keyboard and screen reader

1. Reload the page and use Tab only.
2. Reach `Expand statechart` and press Enter.
3. Confirm the dialog title is announced.
4. Tab through `Zoom in`, `Zoom out`, `Fit diagram`, `Show source`, `Copy Mermaid`, and `Close`.
5. Focus `Statechart viewport`, press arrow keys, plus, minus, and zero.
6. Confirm the view pans, zooms, and fits.
7. Press Escape.
8. Confirm focus returns to `Expand statechart` and no focus remains inside the closed overlay.

## Scenario 4: Source and copy

1. Expand a chart.
2. Activate `Show source`.
3. Confirm the Mermaid source is visible and scrollable.
4. Activate `Copy Mermaid` and confirm the clipboard holds the same source as the embedded view.
5. Activate `Show diagram` and confirm the diagram returns at the same view.

## Scenario 5: Live highlight

1. Open `http://localhost:3001/registry/tdd-refactor/`.
2. Switch to `Live Telemetry`.
3. Confirm the initial state is highlighted in the embedded diagram.
4. Activate `Expand statechart`.
5. Confirm the same state is highlighted in the overlay.
6. If a local broker is running on `http://127.0.0.1:4242`, start or step a run and confirm the highlight follows the new state while the overlay stays open.

## Scenario 6: Theme and reduced motion

1. Toggle the site theme and repeat the expand and close steps in both light and dark themes.
2. Enable the operating system reduced motion setting.
3. Confirm the overlay opens and closes without entrance or exit animation.
4. Confirm zoom, pan, and fit still work.

## Scenario 7: Failure path

1. Temporarily use a chart that Mermaid cannot render.
2. Confirm the embedded view shows `Diagram preview unavailable` and offers `Show source`.
3. Confirm no `Expand statechart` control is shown for the failed chart.
4. Restore the chart and confirm the normal path returns.

## Evidence to capture

- A desktop screenshot of the expanded dense chart at 1440 by 900.
- A mobile screenshot of the expanded chart at 390 by 844.
- A keyboard only pass with focus visible on each control.
- The `pnpm test:site` summary.
- The `pnpm build:site` summary.
