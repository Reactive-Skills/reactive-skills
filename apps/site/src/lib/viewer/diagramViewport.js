// Pure geometry for the statechart viewer.
// No DOM access, so the fit, zoom, pan, and pinch math runs under Vitest.

export const MIN_ZOOM_RATIO = 0.5;
export const MAX_ZOOM_RATIO = 4;
export const ZOOM_STEP = 1.25;
export const PAN_STEP = 40;
export const FIT_PADDING = 32;

// Caps how much a small chart grows so the overlay does not over-scale it.
const MAX_FIT_SCALE = 2;
const FALLBACK_SCALE = 1;

const SVG_VIEWBOX = /<svg\b[^>]*\sviewBox\s*=\s*["']([^"']+)["']/i;
const SVG_WIDTH = /<svg\b[^>]*\swidth\s*=\s*["']([^"']+)["']/i;
const SVG_HEIGHT = /<svg\b[^>]*\sheight\s*=\s*["']([^"']+)["']/i;
const NUMERIC_SIZE = /^\d+(\.\d+)?(px)?$/i;

const isPositive = (value) => Number.isFinite(value) && value > 0;
const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

function readViewBox(svg) {
  const match = svg.match(SVG_VIEWBOX);
  if (!match) return null;
  const parts = match[1].trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4) return null;
  const width = parts[2];
  const height = parts[3];
  return isPositive(width) && isPositive(height) ? { width, height } : null;
}

function readNumericSize(svg, pattern) {
  const match = svg.match(pattern);
  if (!match) return null;
  const raw = match[1].trim();
  if (!NUMERIC_SIZE.test(raw)) return null;
  const value = Number.parseFloat(raw);
  return isPositive(value) ? value : null;
}

/**
 * Reads the diagram's natural size from the SVG viewBox, then from numeric width
 * and height attributes. Returns null when neither source is usable.
 *
 * # Performance & Risk Budget
 * - Tier: P1 (< 50ms)
 * - Complexity: O(n) over the SVG opening tag
 * - Cyclomatic Complexity (CC): 5
 * - Branch Coverage: covered by unit tests; no coverage collector in apps/site
 * - CRAP Score: low, string parsing only
 */
export function getSvgIntrinsicSize(svg) {
  if (typeof svg !== 'string' || svg.length === 0) return null;

  const viewBox = readViewBox(svg);
  if (viewBox) return viewBox;

  const width = readNumericSize(svg, SVG_WIDTH);
  const height = readNumericSize(svg, SVG_HEIGHT);
  if (width && height) return { width, height };

  return null;
}

/**
 * Returns the scale that fits the content inside the viewport minus padding.
 * Caps growth at 2 so a small chart does not become an oversized view.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 6
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function fitScale(content, viewport, padding = FIT_PADDING) {
  if (!isPositive(content?.width) || !isPositive(content?.height)) return FALLBACK_SCALE;
  if (!isPositive(viewport?.width) || !isPositive(viewport?.height)) return FALLBACK_SCALE;

  const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : FIT_PADDING;
  const availableWidth = Math.max(1, viewport.width - safePadding * 2);
  const availableHeight = Math.max(1, viewport.height - safePadding * 2);
  const scale = Math.min(
    availableWidth / content.width,
    availableHeight / content.height,
    MAX_FIT_SCALE,
  );

  return isPositive(scale) ? scale : FALLBACK_SCALE;
}

/**
 * Clamps a scale to the actual-size zoom limits. Fit below the preferred
 * minimum stays reachable so every diagram can show its whole view.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 4
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function clampScale(scale, fit) {
  if (!isPositive(fit)) return FALLBACK_SCALE;
  if (!Number.isFinite(scale)) return fit;
  const minimum = Math.min(fit, MIN_ZOOM_RATIO);
  return Math.min(MAX_ZOOM_RATIO, Math.max(minimum, scale));
}

function percentFromScale(scale) {
  if (!isPositive(scale)) return 100;
  return Math.round(scale * 100);
}

function clampAxis(value, scaledSize, viewportSize) {
  if (scaledSize <= viewportSize) return (viewportSize - scaledSize) / 2;
  return Math.min(0, Math.max(viewportSize - scaledSize, value));
}

/**
 * Centers an axis when the scaled content is smaller than the viewport, and
 * prevents gaps at the edges when it is larger.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 5
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function clampTranslation(transform, content, viewport) {
  const scale = isPositive(transform?.scale) ? transform.scale : FALLBACK_SCALE;
  const x = finiteOr(transform?.x, 0);
  const y = finiteOr(transform?.y, 0);

  if (
    !isPositive(content?.width) ||
    !isPositive(content?.height) ||
    !isPositive(viewport?.width) ||
    !isPositive(viewport?.height)
  ) {
    return { x, y };
  }

  const scaledWidth = content.width * scale;
  const scaledHeight = content.height * scale;

  return {
    x: clampAxis(x, scaledWidth, viewport.width),
    y: clampAxis(y, scaledHeight, viewport.height),
  };
}

/**
 * Builds the fitted, centered transform for a content and viewport.
 *
 * # Performance & Risk Budget
 * - Tier: P2 (< 200ms), runs on open and resize
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 2
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function fitTransform(content, viewport, padding = FIT_PADDING) {
  const scale = fitScale(content, viewport, padding);
  const fitted = clampTranslation({ scale, x: 0, y: 0 }, content, viewport);

  return {
    scale,
    fitScale: scale,
    x: fitted.x,
    y: fitted.y,
    percent: percentFromScale(scale),
  };
}

/**
 * Builds the readable initial transform: fitted for charts that fit at or
 * above actual size, actual size for dense charts that would otherwise shrink.
 * Dense charts open at the top-left so the entry state is visible; charts that
 * fit are centered.
 *
 * # Performance & Risk Budget
 * - Tier: P2 (< 200ms), runs on open
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 2
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function initialTransform(content, viewport, padding = FIT_PADDING) {
  const fit = fitScale(content, viewport, padding);
  const scale = Math.max(fit, FALLBACK_SCALE);
  const anchored = clampTranslation({ scale, x: 0, y: 0 }, content, viewport);

  return {
    scale,
    fitScale: fit,
    x: anchored.x,
    y: anchored.y,
    percent: percentFromScale(scale),
  };
}

/**
 * Recomputes the fitted scale for a new viewport and keeps the current zoom
 * ratio where possible, clamping scale and translation to the new limits.
 *
 * # Performance & Risk Budget
 * - Tier: P2 (< 200ms), runs on resize
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 3
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function resizeTransform(transform, content, viewport, padding = FIT_PADDING) {
  const fit = fitScale(content, viewport, padding);
  const scale = clampScale(isPositive(transform?.scale) ? transform.scale : fit, fit);
  const translated = clampTranslation(
    { scale, x: finiteOr(transform?.x, 0), y: finiteOr(transform?.y, 0) },
    content,
    viewport,
  );

  return {
    scale,
    fitScale: fit,
    x: translated.x,
    y: translated.y,
    percent: percentFromScale(scale),
  };
}

/**
 * Changes scale while keeping the content point under the pointer fixed.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 8
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function zoomAtPoint(transform, nextScale, point, content, viewport) {
  const fit = isPositive(transform?.fitScale)
    ? transform.fitScale
    : fitScale(content, viewport);
  const currentScale = isPositive(transform?.scale) ? transform.scale : fit;
  const scale = clampScale(nextScale, fit);
  const x = finiteOr(transform?.x, 0);
  const y = finiteOr(transform?.y, 0);
  const anchorX = finiteOr(point?.x, 0);
  const anchorY = finiteOr(point?.y, 0);

  const worldX = (anchorX - x) / currentScale;
  const worldY = (anchorY - y) / currentScale;
  const translated = clampTranslation(
    { scale, x: anchorX - worldX * scale, y: anchorY - worldY * scale },
    content,
    viewport,
  );

  return {
    scale,
    fitScale: fit,
    x: translated.x,
    y: translated.y,
    percent: percentFromScale(scale),
  };
}

/**
 * Adds a translation delta and clamps the result.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 4
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function panBy(transform, delta, content, viewport) {
  const scale = isPositive(transform?.scale) ? transform.scale : FALLBACK_SCALE;
  const fit = isPositive(transform?.fitScale) ? transform.fitScale : scale;
  const translated = clampTranslation(
    {
      scale,
      x: finiteOr(transform?.x, 0) + finiteOr(delta?.x, 0),
      y: finiteOr(transform?.y, 0) + finiteOr(delta?.y, 0),
    },
    content,
    viewport,
  );

  return {
    scale,
    fitScale: fit,
    x: translated.x,
    y: translated.y,
    percent: percentFromScale(scale),
  };
}

/**
 * Applies a pinch distance ratio around the current midpoint, then pans by the
 * midpoint movement since the previous update.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 4
 * - Branch Coverage: covered by unit tests
 * - CRAP Score: low, math only
 */
export function pinchTransform(transform, gesture, content, viewport) {
  const ratio = isPositive(gesture?.scaleRatio) ? gesture.scaleRatio : 1;
  const midpoint = {
    x: finiteOr(gesture?.midpoint?.x, 0),
    y: finiteOr(gesture?.midpoint?.y, 0),
  };
  const previousMidpoint = {
    x: finiteOr(gesture?.previousMidpoint?.x, midpoint.x),
    y: finiteOr(gesture?.previousMidpoint?.y, midpoint.y),
  };
  const fit = isPositive(transform?.fitScale)
    ? transform.fitScale
    : fitScale(content, viewport);
  const currentScale = isPositive(transform?.scale) ? transform.scale : fit;
  const zoomed = zoomAtPoint(transform, currentScale * ratio, midpoint, content, viewport);

  return panBy(
    zoomed,
    { x: midpoint.x - previousMidpoint.x, y: midpoint.y - previousMidpoint.y },
    content,
    viewport,
  );
}
