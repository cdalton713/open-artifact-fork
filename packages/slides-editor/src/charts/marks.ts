/** Finds what a pointer is on in a drawn chart. */

import type { ChartLabelHit } from '@openartifactsai/slides-core';
import type { ChartPart } from '../lib/chart-parts.ts';

/** How far beside a thin line or a small dot it is still hit, in px. */
const REACH = 6;

function firstNear<T>(x: number, y: number, find: (x: number, y: number) => T | undefined): T | undefined {
  const upDown = [y, y - REACH, y + REACH];
  const leftRight = [x - REACH, x + REACH];
  for (const tryY of upDown) {
    const found = find(x, tryY);
    if (found !== undefined) return found;
  }
  for (const tryX of leftRight) {
    const found = find(tryX, y);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The mark, or the label of a value, at a point of the screen. */
export function chartMarkAt(chart: Element, x: number, y: number): SVGElement | undefined {
  return firstNear(x, y, (atX, atY) => {
    for (const element of chart.ownerDocument.elementsFromPoint(atX, atY)) {
      const mark = element.closest<SVGElement>('[data-chart-series]');
      if (mark && chart.contains(mark)) return mark;
    }
    return undefined;
  });
}

export function partOfMark(mark: SVGElement): ChartPart {
  const { chartSeries, chartPoint } = mark.dataset;
  return { series: Number(chartSeries), ...(chartPoint === undefined ? {} : { row: Number(chartPoint) }) };
}

/** What can be typed over at a point of the screen: the words there, else the value whose mark is there. */
export function chartLabelAt(chart: Element, hits: readonly ChartLabelHit[], drawn: { width: number; height: number }, x: number, y: number): ChartLabelHit | undefined {
  const box = chart.getBoundingClientRect();
  const across = drawn.width / (box.width || 1);
  const down = drawn.height / (box.height || 1);
  const words = firstNear(x, y, (atX, atY) => {
    const [px, py] = [(atX - box.left) * across, (atY - box.top) * down];
    return hits.find((hit) => px >= hit.x && px <= hit.x + hit.w && py >= hit.y && py <= hit.y + hit.h);
  });
  if (words) return words;
  const mark = chartMarkAt(chart, x, y);
  const part = mark && partOfMark(mark);
  if (!mark || part?.row === undefined) return undefined;
  const at = mark.getBoundingClientRect();
  return {
    target: { part: 'value', series: part.series, index: part.row },
    text: '',
    x: (at.left - box.left) * across,
    y: (at.top - box.top) * down,
    w: at.width * across,
    h: 0,
  };
}
