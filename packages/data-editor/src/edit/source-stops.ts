/** Which marks of the page are keyboard stops while it shows its sources. */

import { getMarkedSourceIds, MARK_SOURCE_ATTRIBUTE } from '../page/sources.ts';
import { LINED_RULE_ATTRIBUTE } from './pieces.ts';

export const SOURCE_STOP_ATTRIBUTE = 'data-dash-stop';
export const CONTROL_SELECTOR = 'button, select, input, textarea, a[href], label, summary, [role="button"], [role="tab"], [role="option"]';
export const INTERACTIVE_SELECTOR = `${CONTROL_SELECTOR}, [contenteditable]`;

const LINK_TAGS = 'span, b, i, em, strong, small, sup, sub, time, data, mark';
const MIN_CHART_HEIGHT = 40;

export interface SourceStopKinds {
  /** Marks found through a drawn chart. */
  charts: readonly Element[];
  /** The attribute on outlined blocks. */
  outlined: string;
}

/** The marks behind drawn charts: those stay keyboard stops even when they hold parts that take focus. */
export function collectSourceChartTargets(root: Element, known: (id: string) => boolean, interactive: string): Element[] {
  return [...root.querySelectorAll('svg, canvas')].flatMap((chart) => {
    if (chart.closest('table') !== null || chart.closest(interactive) !== null) return [];
    if (chart.getBoundingClientRect().height < MIN_CHART_HEIGHT) return [];
    const mark = chart.closest(`[${MARK_SOURCE_ATTRIBUTE}]`);
    return mark !== null && root.contains(mark) && getMarkedSourceIds(mark).some(known) ? [mark] : [];
  });
}

/** Makes each marked target a keyboard stop (inline text a link) that says where it comes from; clears the rest. */
export function updateSourceStops(
  root: Element,
  targets: readonly Element[],
  describe: (element: Element) => string | null,
  { charts, outlined }: SourceStopKinds,
): void {
  // A parent stop of these kinds already speaks for what is inside it.
  const covering = [LINED_RULE_ATTRIBUTE, outlined].map((kind) => `[${SOURCE_STOP_ATTRIBUTE}][${kind}]`).join(', ');
  const wanted = new Set(targets);
  for (const element of root.querySelectorAll(`[${SOURCE_STOP_ATTRIBUTE}]`)) {
    if (wanted.has(element)) continue;
    if (element.getAttribute(SOURCE_STOP_ATTRIBUTE) === 'link') element.removeAttribute('role');
    for (const name of [SOURCE_STOP_ATTRIBUTE, 'tabindex', 'aria-description']) element.removeAttribute(name);
  }
  for (const element of targets) {
    const description = describe(element);
    if (element.hasAttribute(SOURCE_STOP_ATTRIBUTE)) {
      if (description !== null) element.setAttribute('aria-description', description);
      continue;
    }
    if (
      !element.hasAttribute(MARK_SOURCE_ATTRIBUTE) ||
      element.hasAttribute('tabindex') ||
      element.hasAttribute('role') ||
      element.hasAttribute('aria-description') ||
      element.parentElement?.closest(covering) != null ||
      element.closest('[aria-hidden="true"]') !== null ||
      (!charts.includes(element) && element.querySelector(INTERACTIVE_SELECTOR) !== null)
    )
      continue;
    const asLink = element.hasAttribute(LINED_RULE_ATTRIBUTE) && element.matches(LINK_TAGS);
    element.setAttribute(SOURCE_STOP_ATTRIBUTE, asLink ? 'link' : '');
    element.setAttribute('tabindex', '0');
    if (asLink) element.setAttribute('role', 'link');
    if (description !== null) element.setAttribute('aria-description', description);
  }
}
