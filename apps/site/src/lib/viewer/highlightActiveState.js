// Shared active-state highlighting for the embedded and expanded statecharts.
const ACTIVE_STATE_CLASS = 'active-hsm-state';
const STATE_SELECTOR = 'g.node, g.state, g[id*="state"]';
const SHAPE_SELECTOR = 'rect, polygon, circle, path';

function matchesState(element, activeState) {
  const textContent = element.textContent?.trim() || '';
  const id = element.id || '';
  return textContent.includes(activeState) || id.toLowerCase().includes(activeState.toLowerCase());
}

function styleShapes(element, active) {
  const shapes = element.querySelectorAll(SHAPE_SELECTOR);
  shapes.forEach((shape) => {
    if (active) {
      shape.style.stroke = 'var(--phino-signal)';
      shape.style.strokeWidth = '3px';
      shape.style.filter =
        'drop-shadow(0 0 8px color-mix(in srgb, var(--phino-signal) 70%, transparent))';
    } else {
      shape.style.stroke = '';
      shape.style.strokeWidth = '';
      shape.style.filter = '';
    }
  });
}

/**
 * Removes the active highlight from every state node in a container.
 *
 * # Performance & Risk Budget
 * - Tier: P1 (< 50ms)
 * - Complexity: O(n) over state nodes in one diagram
 * - Cyclomatic Complexity (CC): 3
 * - Branch Coverage: simple guard and loop
 * - CRAP Score: low, DOM decoration only
 */
export function clearActiveState(container) {
  if (!container?.querySelectorAll) return;

  try {
    container.querySelectorAll(STATE_SELECTOR).forEach((element) => {
      element.classList?.remove(ACTIVE_STATE_CLASS);
      styleShapes(element, false);
    });
  } catch {
    // Never let decoration break the viewer.
  }
}

/**
 * Highlights the state node that matches the active state name.
 *
 * # Performance & Risk Budget
 * - Tier: P1 (< 50ms)
 * - Complexity: O(n) over state nodes in one diagram
 * - Cyclomatic Complexity (CC): 4
 * - Branch Coverage: simple guards and loop
 * - CRAP Score: low, DOM decoration only
 */
export function highlightActiveState(container, activeState) {
  if (!container?.querySelectorAll || !activeState) return;

  try {
    container.querySelectorAll(STATE_SELECTOR).forEach((element) => {
      const active = matchesState(element, activeState);
      if (active) {
        element.classList?.add(ACTIVE_STATE_CLASS);
      } else {
        element.classList?.remove(ACTIVE_STATE_CLASS);
      }
      styleShapes(element, active);
    });
  } catch {
    // Never let decoration break the viewer.
  }
}
