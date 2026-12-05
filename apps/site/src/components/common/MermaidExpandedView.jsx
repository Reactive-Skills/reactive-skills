'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Code2,
  Eye,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CopyButton } from './CopyButton';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import {
  FIT_PADDING,
  MAX_ZOOM_RATIO,
  MIN_ZOOM_RATIO,
  PAN_STEP,
  ZOOM_STEP,
  fitTransform,
  getSvgIntrinsicSize,
  initialTransform,
  panBy,
  pinchTransform,
  resizeTransform,
  zoomAtPoint,
} from '@/lib/viewer/diagramViewport';
import { clearActiveState, highlightActiveState } from '@/lib/viewer/highlightActiveState';

const FALLBACK_CONTENT = { width: 1000, height: 700 };
const FALLBACK_VIEWPORT = { width: 1200, height: 800 };
const WHEEL_ZOOM_RATE = 0.0015;

// Layout size, not getBoundingClientRect size, so the dialog entrance transform
// cannot shrink the measured viewport.
/**
 * Reads the viewport in layout pixels plus its visual origin.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(1)
 * - Cyclomatic Complexity (CC): 1
 * - Branch Coverage: exercised by open, resize, wheel, and pointer tests
 * - CRAP Score: low, two DOM reads
 */
function readViewportRect(node) {
  const rect = node.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: node.clientWidth,
    height: node.clientHeight,
  };
}

function ToolButton({ label, onClick, disabled, children, className }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex h-8 w-8 items-center justify-center rounded-md border border-phino-border bg-phino-surface text-phino-text-muted transition-colors hover:border-phino-border-strong hover:text-phino-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-phino-focus disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * Near full viewport statechart overlay with fit, zoom, pan, pinch, and source view.
 *
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms) per pointer or wheel event; P2 (< 200ms) on open and resize
 * - Complexity: O(1) per gesture; only the transform changes during interaction
 * - Cyclomatic Complexity (CC): 12
 * - Branch Coverage: geometry is unit tested; interaction is browser tested
 * - CRAP Score: moderate, covered by unit tests and the browser matrix
 */
export function MermaidExpandedView({ chart, svg, title, activeState }) {
  const [view, setView] = useState('diagram');
  const contentSize = useMemo(() => getSvgIntrinsicSize(svg) ?? FALLBACK_CONTENT, [svg]);
  const [transform, setTransform] = useState(() =>
    initialTransform(contentSize, FALLBACK_VIEWPORT, FIT_PADDING),
  );
  const [cursor, setCursor] = useState('grab');
  const [viewportNode, setViewportNode] = useState(null);
  const [diagramNode, setDiagramNode] = useState(null);
  const pointersRef = useRef(new Map());
  const gestureRef = useRef(null);
  const interactedRef = useRef(false);
  const fittedViewRef = useRef(false);
  const helpId = useId();

  const measureViewport = useCallback(() => {
    if (!viewportNode) return null;
    const rect = readViewportRect(viewportNode);
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }, [viewportNode]);

  const fitDiagram = useCallback(() => {
    const rect = measureViewport();
    if (!rect) return;
    interactedRef.current = true;
    fittedViewRef.current = true;
    setTransform(fitTransform(contentSize, rect, FIT_PADDING));
  }, [contentSize, measureViewport]);

  const zoomBy = useCallback(
    (factor) => {
      const rect = measureViewport();
      if (!rect) return;
      interactedRef.current = true;
      fittedViewRef.current = false;
      const center = { x: rect.width / 2, y: rect.height / 2 };
      setTransform((current) =>
        zoomAtPoint(current, current.scale * factor, center, contentSize, rect),
      );
    },
    [contentSize, measureViewport],
  );

  const pan = useCallback(
    (x, y) => {
      const rect = measureViewport();
      if (!rect) return;
      interactedRef.current = true;
      fittedViewRef.current = false;
      setTransform((current) => panBy(current, { x, y }, contentSize, rect));
    },
    [contentSize, measureViewport],
  );

  useEffect(() => {
    if (view !== 'diagram' || !viewportNode) return undefined;

    let frame = 0;
    const measure = () => {
      const rect = readViewportRect(viewportNode);
      if (rect.width < 1 || rect.height < 1) return;
      setTransform((current) => {
        if (!interactedRef.current) return initialTransform(contentSize, rect, FIT_PADDING);
        if (fittedViewRef.current) return fitTransform(contentSize, rect, FIT_PADDING);
        return resizeTransform(current, contentSize, rect, FIT_PADDING);
      });
    };

    measure();

    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(viewportNode);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [contentSize, view, viewportNode]);

  useEffect(() => {
    if (view !== 'diagram' || !viewportNode) return undefined;

    // Hot path: one O(1) zoom update per wheel event.
    const onWheel = (event) => {
      event.preventDefault();
      interactedRef.current = true;
      fittedViewRef.current = false;
      const rect = readViewportRect(viewportNode);
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = Math.min(1.5, Math.max(1 / 1.5, Math.exp(-event.deltaY * WHEEL_ZOOM_RATE)));
      setTransform((current) =>
        zoomAtPoint(current, current.scale * factor, point, contentSize, rect),
      );
    };

    viewportNode.addEventListener('wheel', onWheel, { passive: false });
    return () => viewportNode.removeEventListener('wheel', onWheel);
  }, [contentSize, view, viewportNode]);

  useEffect(() => {
    if (!diagramNode) return;
    if (activeState) {
      highlightActiveState(diagramNode, activeState);
    } else {
      clearActiveState(diagramNode);
    }
  }, [activeState, svg, view, diagramNode]);

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    if (!viewportNode) return;
    if (pointersRef.current.size >= 2) return;

    try {
      viewportNode.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best effort; the gesture still works without it.
    }

    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointersRef.current.size === 1) {
      gestureRef.current = {
        mode: 'pan',
        last: { x: event.clientX, y: event.clientY },
      };
      setCursor('grabbing');
      return;
    }

    const rect = viewportNode.getBoundingClientRect();
    const [first, second] = [...pointersRef.current.values()];
    gestureRef.current = {
      mode: 'pinch',
      distance: Math.hypot(first.x - second.x, first.y - second.y),
      midpoint: {
        x: (first.x + second.x) / 2 - rect.left,
        y: (first.y + second.y) / 2 - rect.top,
      },
    };
  };

  // Hot path: one O(1) transform update per pointer event.
  const onPointerMove = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    const node = viewportNode;
    const gesture = gestureRef.current;
    if (!node || !gesture) return;
    const rect = node.getBoundingClientRect();

    if (gesture.mode === 'pan' && pointersRef.current.size === 1) {
      const delta = {
        x: event.clientX - gesture.last.x,
        y: event.clientY - gesture.last.y,
      };
      gesture.last = { x: event.clientX, y: event.clientY };
      interactedRef.current = true;
      fittedViewRef.current = false;
      setTransform((current) => panBy(current, delta, contentSize, rect));
      return;
    }

    if (gesture.mode === 'pinch' && pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()];
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (gesture.distance <= 0 || distance <= 0) return;

      const midpoint = {
        x: (first.x + second.x) / 2 - rect.left,
        y: (first.y + second.y) / 2 - rect.top,
      };
      const previousMidpoint = gesture.midpoint;
      const scaleRatio = distance / gesture.distance;
      gesture.distance = distance;
      gesture.midpoint = midpoint;

      interactedRef.current = true;
      fittedViewRef.current = false;
      setTransform((current) =>
        pinchTransform(
          current,
          { scaleRatio, midpoint, previousMidpoint },
          contentSize,
          rect,
        ),
      );
    }
  };

  const endPointer = (event) => {
    const node = viewportNode;
    if (node?.hasPointerCapture?.(event.pointerId)) {
      node.releasePointerCapture(event.pointerId);
    }
    pointersRef.current.delete(event.pointerId);

    if (pointersRef.current.size === 1) {
      const [remaining] = [...pointersRef.current.values()];
      gestureRef.current = { mode: 'pan', last: { ...remaining } };
      return;
    }

    if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      setCursor('grab');
    }
  };

  const onKeyDown = (event) => {
    const rect = measureViewport();
    if (!rect) return;

    const center = { x: rect.width / 2, y: rect.height / 2 };
    const zoomKey = (factor) => {
      interactedRef.current = true;
      fittedViewRef.current = false;
      setTransform((current) =>
        zoomAtPoint(current, current.scale * factor, center, contentSize, rect),
      );
    };

    switch (event.key) {
      case 'ArrowUp':
        pan(0, PAN_STEP);
        break;
      case 'ArrowDown':
        pan(0, -PAN_STEP);
        break;
      case 'ArrowLeft':
        pan(PAN_STEP, 0);
        break;
      case 'ArrowRight':
        pan(-PAN_STEP, 0);
        break;
      case '+':
      case '=':
        zoomKey(ZOOM_STEP);
        break;
      case '-':
      case '_':
        zoomKey(1 / ZOOM_STEP);
        break;
      case '0':
        fitDiagram();
        break;
      default:
        return;
    }

    event.preventDefault();
  };

  const minimumScale = Math.min(transform.fitScale, MIN_ZOOM_RATIO);
  const atMin = transform.scale <= minimumScale + 1e-6;
  const atMax = transform.scale >= MAX_ZOOM_RATIO - 1e-6;
  const canPan = transform.scale > transform.fitScale + 1e-6;

  return (
    <DialogContent
      hideClose
      className="flex h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 bg-phino-surface p-0 sm:h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:rounded-xl sm:border"
    >
      <div className="border-b border-phino-border bg-phino-surface-raised/50">
        <div className="flex items-start justify-between gap-2 px-3 py-2 sm:px-4">
          <div className="min-w-0">
            <DialogTitle className="truncate font-display text-sm font-semibold text-phino-text">
              {title}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-phino-text-muted">
              Drag to pan. Scroll or pinch to zoom.
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <button
              type="button"
              aria-label="Close"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-phino-border bg-phino-surface text-phino-text-muted transition-colors hover:border-phino-border-strong hover:text-phino-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-phino-focus"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </DialogClose>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2 sm:px-4">
          <div className="flex items-center rounded-lg border border-phino-border bg-phino-canvas p-0.5">
            <ToolButton
              label="Zoom out"
              onClick={() => zoomBy(1 / ZOOM_STEP)}
              disabled={atMin}
              className="border-0 bg-transparent"
            >
              <ZoomOut className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
            <span
              aria-live="polite"
              className="min-w-[3.5ch] text-center text-xs font-medium tabular-nums text-phino-text"
            >
              {transform.percent}%
            </span>
            <ToolButton
              label="Zoom in"
              onClick={() => zoomBy(ZOOM_STEP)}
              disabled={atMax}
              className="border-0 bg-transparent"
            >
              <ZoomIn className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
            <ToolButton
              label="Fit diagram"
              onClick={fitDiagram}
              className="ml-0.5 border-0 bg-transparent"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
          </div>

          <div className="flex items-center rounded-lg border border-phino-border bg-phino-canvas p-0.5">
            <button
              type="button"
              onClick={() => setView('diagram')}
              aria-label="Show diagram"
              aria-pressed={view === 'diagram'}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-phino-focus',
                view === 'diagram'
                  ? 'bg-phino-surface-raised text-phino-text shadow-sm'
                  : 'text-phino-text-muted hover:text-phino-text',
              )}
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Diagram</span>
            </button>
            <button
              type="button"
              onClick={() => setView('source')}
              aria-label="Show source"
              aria-pressed={view === 'source'}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-phino-focus',
                view === 'source'
                  ? 'bg-phino-surface-raised text-phino-text shadow-sm'
                  : 'text-phino-text-muted hover:text-phino-text',
              )}
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Source</span>
            </button>
          </div>

          <CopyButton value={chart} label="Copy Mermaid" size="sm" />
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-phino-canvas/60">
        {view === 'diagram' ? (
          <>
            <div
              ref={setViewportNode}
              role="region"
              aria-label="Statechart viewport"
              aria-describedby={helpId}
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endPointer}
              onPointerCancel={endPointer}
              onLostPointerCapture={endPointer}
              onKeyDown={onKeyDown}
              className="absolute inset-0 touch-none overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-phino-focus"
              style={{ cursor }}
            >
              <div
                ref={setDiagramNode}
                className="absolute left-0 top-0 origin-top-left"
                style={{
                  width: `${contentSize.width}px`,
                  height: `${contentSize.height}px`,
                  transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
                }}
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>

            <p id={helpId} className="sr-only">
              Use arrow keys to pan, plus and minus to zoom, and zero to fit. Drag or pinch to move
              the diagram.
            </p>

            <div className="absolute bottom-3 left-3 z-10 grid grid-cols-3 grid-rows-3 gap-1 rounded-lg border border-phino-border bg-phino-surface/95 p-1 shadow-sm backdrop-blur">
              <span aria-hidden="true" />
              <ToolButton
                label="Pan up"
                onClick={() => pan(0, PAN_STEP)}
                disabled={!canPan}
                className="h-9 w-9"
              >
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              </ToolButton>
              <span aria-hidden="true" />
              <ToolButton
                label="Pan left"
                onClick={() => pan(PAN_STEP, 0)}
                disabled={!canPan}
                className="h-9 w-9"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </ToolButton>
              <span
                aria-hidden="true"
                className="flex items-center justify-center text-[10px] font-medium uppercase tracking-wide text-phino-text-subtle"
              >
                Pan
              </span>
              <ToolButton
                label="Pan right"
                onClick={() => pan(-PAN_STEP, 0)}
                disabled={!canPan}
                className="h-9 w-9"
              >
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </ToolButton>
              <span aria-hidden="true" />
              <ToolButton
                label="Pan down"
                onClick={() => pan(0, -PAN_STEP)}
                disabled={!canPan}
                className="h-9 w-9"
              >
                <ArrowDown className="h-4 w-4" aria-hidden="true" />
              </ToolButton>
              <span aria-hidden="true" />
            </div>
          </>
        ) : (
          <pre className="h-full overflow-auto whitespace-pre p-4 font-mono text-xs leading-relaxed text-phino-code-text">
            {chart}
          </pre>
        )}
      </div>
    </DialogContent>
  );
}
