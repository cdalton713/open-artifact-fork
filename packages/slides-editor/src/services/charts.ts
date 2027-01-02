/** Adds a chart, changes the one selected on the stage, and opens its data. */

import {
  LIMITS,
  chartCellCount,
  chartLook,
  countSlideCells,
  isLocked,
  nodeAt,
  pinNode,
  sampleChart,
  updateNodeAt,
  CHART_TEXT_SIZE,
  type ChartDisplayKind,
  type ChartNode,
  type ChartSpec,
  type NodePath,
} from '@openartifactsai/slides-core';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { chartPaints } from '../lib/chart-colors.ts';
import { withoutPart } from '../lib/chart-parts.ts';
import { pickedPart, useChartFocus } from '../state/chart-focus.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { editChartData, sayChartTooLarge } from './chart-data.ts';
import { centeredRect, changeCurrent, currentSlide, editableEntry, insertPinned } from './commands.ts';
import { useComments } from './comments.ts';
import { deckFamilies } from './theme/analysis.ts';
import { stackFor } from './theme/restyle.ts';

export function changeChart(path: NodePath, label: string, edit: (chart: ChartSpec) => ChartSpec, coalesce?: string): void {
  changeCurrent(
    label,
    (slide) => updateNodeAt(slide, path, (node) => (node.kind === 'chart' ? { ...node, chart: edit(node.chart) } : node)),
    coalesce ? { coalesce } : {},
  );
}

/** Whether the chart at `path` of the slide on stage can be changed: the slide is open to edits and the chart is not locked. */
export function canWorkOnChart(path: NodePath): boolean {
  const slide = editableEntry(useView.getState().current)?.slide;
  return slide !== undefined && nodeAt(slide, path)?.kind === 'chart' && !isLocked(slide, path);
}

/** Shows the data table of the selected chart, over the comments if they are there, and types in it from here on. */
export function openChartData(): void {
  useComments.getState().setListOpen(false);
  useView.getState().toggle('showProperties', true);
  useChartFocus.setState({ dataAsked: true });
}

/** Has the chart's title typed on the canvas. */
export const askForChartTitle = (): void => useChartFocus.setState({ titleAsked: true });

/** The chart that is all that is selected on the stage. */
function selectedChart(): { path: NodePath; chart: ChartSpec } | null {
  const { selection } = useView.getState();
  const slide = currentSlide();
  const [path] = selection;
  const node = slide && path && selection.length === 1 ? nodeAt(slide, path) : undefined;
  return path && node?.kind === 'chart' ? { path, chart: node.chart } : null;
}

/** Opens the data of the selected chart. False when none is selected, or it cannot be changed. */
export function openSelectedChart(): boolean {
  const selected = selectedChart();
  if (!selected || !canWorkOnChart(selected.path)) return false;
  openChartData();
  return true;
}

export function hasPickedPart(): boolean {
  const selected = selectedChart();
  return selected !== null && pickedPart(selected.chart) !== null;
}

/** Goes back from a selected part to its whole chart. False when no part is selected. */
export function releasePart(): boolean {
  if (!hasPickedPart()) return false;
  useChartFocus.setState({ picked: null });
  return true;
}

/** Takes out the selected part of the selected chart. False when none is selected, or when the chart has nothing else. */
export function removePickedPart(): boolean {
  const selected = selectedChart();
  const part = selected && pickedPart(selected.chart);
  if (!selected || !part || !withoutPart(selected.chart, part)) return false;
  editChartData(selected.path, (chart) => withoutPart(chart, part));
  return true;
}

const SIZE = { w: 1120, h: 630 } as const;

/** Adds a chart with sample numbers in the deck's font and colors (`swatches`), its data open to be typed over. */
export function insertChart(kind: ChartDisplayKind, swatches: readonly string[]): void {
  // Typing elsewhere ends first: a text box left empty goes then, and the objects after it move up.
  if (useView.getState().textEdit) {
    useView.getState().endTextEdit();
    setTimeout(() => insertChart(kind, swatches), 0);
    return;
  }
  const slide = editableEntry(useView.getState().current)?.slide;
  if (!slide) return;
  const { colors } = chartPaints(swatches, chartLook([slide.style]));
  const chart = sampleChart(kind, { series: (n) => uiFormat`Series ${n}`, item: (n) => uiFormat`Item ${n}` }, colors);
  if (countSlideCells(slide) + chartCellCount(chart) > LIMITS.slideCells) {
    sayChartTooLarge(true);
    return;
  }
  const slides = Object.values(useDeck.getState().slides).map((entry) => entry.slide);
  const family = stackFor(slides, deckFamilies(slides).body);
  const node: ChartNode = { kind: 'chart', style: { 'font-size': `${CHART_TEXT_SIZE}px`, ...(family ? { 'font-family': family } : {}) }, chart };
  const [path] = insertPinned(uiText('Insert chart'), [pinNode(node, centeredRect(SIZE.w, SIZE.h))]);
  if (path) openChartData();
}
