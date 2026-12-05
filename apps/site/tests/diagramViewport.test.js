import { describe, expect, it } from 'vitest';
import {
  FIT_PADDING,
  MAX_ZOOM_RATIO,
  MIN_ZOOM_RATIO,
  PAN_STEP,
  ZOOM_STEP,
  clampScale,
  clampTranslation,
  fitScale,
  fitTransform,
  getSvgIntrinsicSize,
  initialTransform,
  panBy,
  pinchTransform,
  resizeTransform,
  zoomAtPoint,
} from '@/lib/viewer/diagramViewport';

const content = { width: 1000, height: 700 };
const viewport = { width: 1440, height: 900 };

describe('viewer constants', () => {
  it('match the viewer contract', () => {
    expect(MIN_ZOOM_RATIO).toBe(0.5);
    expect(MAX_ZOOM_RATIO).toBe(4);
    expect(ZOOM_STEP).toBe(1.25);
    expect(PAN_STEP).toBe(40);
    expect(FIT_PADDING).toBe(32);
  });
});

describe('getSvgIntrinsicSize', () => {
  it('parses the viewBox width and height', () => {
    expect(getSvgIntrinsicSize('<svg viewBox="0 0 800 600"></svg>')).toEqual({ width: 800, height: 600 });
  });

  it('handles negative origins and decimal sizes', () => {
    expect(getSvgIntrinsicSize('<svg viewBox="-10 -20 1024.5 768.25"></svg>')).toEqual({
      width: 1024.5,
      height: 768.25,
    });
  });

  it('prefers the viewBox over numeric width and height', () => {
    expect(getSvgIntrinsicSize('<svg width="640" height="480" viewBox="0 0 800 600"></svg>')).toEqual({
      width: 800,
      height: 600,
    });
  });

  it('falls back to numeric width and height attributes', () => {
    expect(getSvgIntrinsicSize('<svg width="640" height="480"></svg>')).toEqual({ width: 640, height: 480 });
  });

  it('ignores percentage sizes and invalid markup', () => {
    expect(getSvgIntrinsicSize('<svg width="100%" height="100%"></svg>')).toBeNull();
    expect(getSvgIntrinsicSize('<svg viewBox="0 0 0 600"></svg>')).toBeNull();
    expect(getSvgIntrinsicSize('<div></div>')).toBeNull();
    expect(getSvgIntrinsicSize(null)).toBeNull();
  });
});

describe('fitScale', () => {
  it('fits by the tighter axis', () => {
    expect(fitScale(content, viewport, FIT_PADDING)).toBeCloseTo(836 / 700, 6);
  });

  it('fits a wide chart by width', () => {
    expect(fitScale({ width: 2000, height: 500 }, { width: 1000, height: 1000 }, 0)).toBeCloseTo(0.5, 6);
  });

  it('fits a tall chart by height', () => {
    expect(fitScale({ width: 500, height: 2000 }, { width: 1000, height: 1000 }, 0)).toBeCloseTo(0.5, 6);
  });

  it('caps small charts so they do not over-scale', () => {
    expect(fitScale({ width: 100, height: 100 }, viewport, FIT_PADDING)).toBe(2);
  });

  it('never returns zero for invalid content', () => {
    expect(fitScale({ width: 0, height: 0 }, viewport)).toBe(1);
    expect(fitScale(content, { width: 0, height: 0 })).toBe(1);
  });
});

describe('clampScale', () => {
  it('clamps to actual-size limits', () => {
    expect(clampScale(0.1, 1)).toBe(0.5);
    expect(clampScale(10, 1)).toBe(4);
    expect(clampScale(1.5, 1)).toBe(1.5);
  });

  it('keeps a fit below the preferred minimum reachable', () => {
    expect(clampScale(0.05, 0.12)).toBe(0.12);
    expect(clampScale(0.3, 0.12)).toBe(0.3);
    expect(clampScale(0.1, 0.12)).toBe(0.12);
  });
});

describe('fitTransform', () => {
  it('centers the fitted diagram', () => {
    const transform = fitTransform(content, viewport, FIT_PADDING);
    expect(transform.scale).toBeCloseTo(836 / 700, 6);
    expect(transform.fitScale).toBeCloseTo(836 / 700, 6);
    expect(transform.x).toBeCloseTo((1440 - 1000 * (836 / 700)) / 2, 6);
    expect(transform.y).toBeCloseTo(32, 6);
    expect(transform.percent).toBe(119);
  });
});

describe('initialTransform', () => {
  it('opens dense charts at actual size from the top-left', () => {
    const transform = initialTransform({ width: 2000, height: 3000 }, viewport, FIT_PADDING);
    expect(transform.scale).toBe(1);
    expect(transform.fitScale).toBeCloseTo(836 / 3000, 6);
    expect(transform.x).toBe(0);
    expect(transform.y).toBe(0);
    expect(transform.percent).toBe(100);
  });

  it('uses the fitted scale when it is larger than actual size', () => {
    const transform = initialTransform({ width: 100, height: 100 }, viewport, FIT_PADDING);
    expect(transform.scale).toBe(2);
    expect(transform.fitScale).toBe(2);
    expect(transform.x).toBeCloseTo((1440 - 200) / 2, 6);
    expect(transform.y).toBeCloseTo((900 - 200) / 2, 6);
    expect(transform.percent).toBe(200);
  });

  it('falls back to centered actual size without a viewport', () => {
    expect(initialTransform(content, null)).toMatchObject({ scale: 1, x: 0, y: 0, percent: 100 });
  });
});

describe('clampTranslation', () => {
  it('centers an axis when the scaled content is smaller', () => {
    expect(clampTranslation({ scale: 0.5, x: 900, y: 900 }, content, { width: 1000, height: 800 })).toEqual({
      x: 250,
      y: 225,
    });
  });

  it('prevents gaps at the edges of a zoomed diagram', () => {
    expect(clampTranslation({ scale: 2, x: -1200, y: 100 }, content, { width: 1000, height: 800 })).toEqual({
      x: -1000,
      y: 0,
    });
  });

  it('handles one axis at a time', () => {
    expect(clampTranslation({ scale: 2, x: 50, y: 900 }, content, { width: 3000, height: 800 })).toEqual({
      x: 500,
      y: 0,
    });
  });
});

describe('zoomAtPoint', () => {
  const fitted = fitTransform(content, viewport, FIT_PADDING);

  it('keeps the content point under the pointer fixed', () => {
    const next = zoomAtPoint(fitted, fitted.scale * 2, { x: 720, y: 450 }, content, viewport);
    expect(next.scale).toBeCloseTo(fitted.scale * 2, 6);
    expect(next.x).toBeCloseTo(-474.285714, 4);
    expect(next.y).toBeCloseTo(-386, 4);
    expect(next.percent).toBe(239);
  });

  it('clamps the zoom to the maximum', () => {
    const next = zoomAtPoint(fitted, fitted.scale * 100, { x: 720, y: 450 }, content, viewport);
    expect(next.scale).toBe(MAX_ZOOM_RATIO);
    expect(next.percent).toBe(400);
  });

  it('clamps the zoom to the minimum', () => {
    const next = zoomAtPoint(fitted, fitted.scale * 0.01, { x: 720, y: 450 }, content, viewport);
    expect(next.scale).toBe(MIN_ZOOM_RATIO);
    expect(next.percent).toBe(50);
  });
});

describe('panBy', () => {
  const fitted = fitTransform(content, viewport, FIT_PADDING);

  it('does not move a fitted diagram that already fits', () => {
    expect(panBy(fitted, { x: 100, y: 100 }, content, viewport)).toMatchObject({ x: fitted.x, y: fitted.y });
  });

  it('moves a zoomed diagram and clamps at the edge', () => {
    const zoomed = zoomAtPoint(fitted, fitted.scale * 2, { x: 720, y: 450 }, content, viewport);
    expect(panBy(zoomed, { x: 100, y: 100 }, content, viewport)).toMatchObject({
      x: zoomed.x + 100,
      y: zoomed.y + 100,
    });
    expect(panBy(zoomed, { x: 10000, y: 10000 }, content, viewport)).toMatchObject({ x: 0, y: 0 });
  });
});

describe('resizeTransform', () => {
  const fitted = fitTransform(content, viewport, FIT_PADDING);
  const zoomed = zoomAtPoint(fitted, fitted.scale * 2, { x: 720, y: 450 }, content, viewport);

  it('keeps the zoom ratio and clamps translation on a smaller viewport', () => {
    const next = resizeTransform(zoomed, content, { width: 800, height: 600 }, FIT_PADDING);
    expect(next.scale).toBeCloseTo(zoomed.scale, 6);
    expect(next.percent).toBe(239);
    expect(next.x).toBeGreaterThanOrEqual(800 - content.width * next.scale);
    expect(next.x).toBeLessThanOrEqual(0);
    expect(next.y).toBeGreaterThanOrEqual(600 - content.height * next.scale);
    expect(next.y).toBeLessThanOrEqual(0);
  });

  it('clamps to the new maximum scale', () => {
    const maximum = zoomAtPoint(fitted, fitted.scale * 100, { x: 720, y: 450 }, content, viewport);
    const next = resizeTransform(maximum, content, { width: 800, height: 600 }, FIT_PADDING);
    expect(next.scale).toBe(MAX_ZOOM_RATIO);
    expect(next.percent).toBe(400);
  });

  it('centers when the new viewport is larger than the scaled content', () => {
    const next = resizeTransform(zoomed, content, { width: 3000, height: 2000 }, FIT_PADDING);
    expect(next.scale).toBeCloseTo(zoomed.scale, 6);
    expect(next.x).toBeCloseTo((3000 - content.width * next.scale) / 2, 6);
    expect(next.y).toBeCloseTo((2000 - content.height * next.scale) / 2, 6);
  });
});

describe('pinchTransform', () => {
  const fitted = fitTransform(content, viewport, FIT_PADDING);

  it('zooms around the midpoint when the midpoint does not move', () => {
    const next = pinchTransform(
      fitted,
      { scaleRatio: 2, midpoint: { x: 720, y: 450 }, previousMidpoint: { x: 720, y: 450 } },
      content,
      viewport,
    );
    const zoomed = zoomAtPoint(fitted, fitted.scale * 2, { x: 720, y: 450 }, content, viewport);
    expect(next.x).toBeCloseTo(zoomed.x, 6);
    expect(next.y).toBeCloseTo(zoomed.y, 6);
    expect(next.scale).toBeCloseTo(zoomed.scale, 6);
  });

  it('pans by the midpoint movement', () => {
    const zoomed = zoomAtPoint(fitted, fitted.scale * 2, { x: 720, y: 450 }, content, viewport);
    const next = pinchTransform(
      zoomed,
      { scaleRatio: 1, midpoint: { x: 770, y: 500 }, previousMidpoint: { x: 720, y: 450 } },
      content,
      viewport,
    );
    expect(next.x).toBeCloseTo(zoomed.x + 50, 6);
    expect(next.y).toBeCloseTo(zoomed.y + 50, 6);
  });

  it('combines zoom and midpoint movement', () => {
    const next = pinchTransform(
      fitted,
      { scaleRatio: 2, midpoint: { x: 770, y: 500 }, previousMidpoint: { x: 720, y: 450 } },
      content,
      viewport,
    );
    expect(next.scale).toBeCloseTo(fitted.scale * 2, 6);
    expect(next.x).toBeCloseTo(-474.285714, 4);
    expect(next.y).toBeCloseTo(-386, 4);
  });
});
