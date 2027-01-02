/** Changes a chart's data on the slide on stage, and says when it would be too much. */

import { LIMITS, chartEditFits, countSlideCells, nodeAt, updateNodeAt, type ChartSpec, type NodePath } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { changeCurrent, currentSlide } from './commands.ts';

/** An edit of a chart's data; null when the chart would hold too much. */
export type ChartDataEdit = (chart: ChartSpec) => ChartSpec | null;

/**
 * Pasting or inserting is one act, and `each` refusal gets its own notice. Typing and
 * dragging refuse again and again, so there one notice stands for all of them.
 */
export function sayChartTooLarge(each: boolean): void {
  toast.add({ title: uiText('Too much data. Use fewer rows or columns.'), ...(each ? {} : { id: 'chart-too-large' }) });
}

/** Applies an edit as one undo step. False when it was refused for its size, which the person is told. */
export function editChartData(path: NodePath, edit: ChartDataEdit, pasted = false): boolean {
  const slide = currentSlide();
  const node = slide && nodeAt(slide, path);
  if (!slide || node?.kind !== 'chart') return true;
  const next = edit(node.chart);
  if (!next || !chartEditFits(node.chart, next, LIMITS.slideCells - countSlideCells(slide))) {
    sayChartTooLarge(pasted);
    return false;
  }
  if (next !== node.chart) {
    changeCurrent(uiText('Chart data'), (current) => updateNodeAt(current, path, (at) => (at.kind === 'chart' ? { ...at, chart: next } : at)));
  }
  return true;
}
