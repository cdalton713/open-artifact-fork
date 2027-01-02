/** What the chart controls of the panel and the toolbar offer, and what each of them changes. */

import {
  DEFAULT_CHART_GAP,
  DEFAULT_CHART_HOLE,
  asksChartShare,
  axisNumberFormat,
  chartHasTable,
  chartHasTotals,
  chartIsDense,
  chartIsFunnel,
  chartIsRadar,
  chartIsRound,
  chartIsWaterfall,
  chartLabelPlace,
  chartLegendPlace,
  chartSeriesKind,
  chartSeriesOnRight,
  formatChartValue,
  withLabelsUnmoved,
  withPartsUnplaced,
  type ChartLabelMode,
  type ChartLabelPlace,
  type ChartLegendPosition,
  type ChartSeriesSpec,
  type ChartSpec,
} from '@openartifactsai/slides-core';
import { partLabelled, withoutWrittenLabels } from './chart-parts.ts';

const isShare = (format: string | undefined): boolean => format?.replace(/"[^"]*"/g, '').includes('%') === true;

// Which controls a chart has

/** Whether each series can be bars, a line or an area of its own, on either axis. */
export const seriesCombine = (chart: ChartSpec): boolean =>
  (chart.kind === 'column' || chart.kind === 'line' || chart.kind === 'area') && chart.series.length > 1 && !chartIsRadar(chart);

export const drawnAsLine = (chart: ChartSpec, series: ChartSeriesSpec): boolean => chartSeriesKind(chart, series) === 'line';

/** Whether a series can go over to the right axis: one has to stay on the left. */
export const canGoRight = (chart: ChartSpec, index: number): boolean =>
  chart.series[index]?.axis === 'right' || chart.series.some((series, i) => i !== index && series.axis !== 'right');

/** Whether the values of the series can stand on one another. */
export const canStack = (chart: ChartSpec): boolean =>
  !chartIsRound(chart) && chart.kind !== 'scatter' && !chartIsRadar(chart) && chart.series.length > 1;

/** The share of a bar's room that is left empty, or of a ring's middle, where the chart has one. */
export function spareRoom(chart: ChartSpec): { key: 'hole' | 'gap'; percent: number; min: number; max: number } | null {
  if (chart.kind === 'doughnut') return { key: 'hole', percent: chart.hole ?? DEFAULT_CHART_HOLE, min: 10, max: 90 };
  const bars = chart.kind === 'bar' || chart.series.some((series) => chartSeriesKind(chart, series) === 'column');
  return bars ? { key: 'gap', percent: chart.gap ?? DEFAULT_CHART_GAP, min: 0, max: 500 } : null;
}

// Parts shown or hidden at a press

export type ChartExtra = 'title' | 'legend' | 'labels' | 'axis' | 'gridlines';

/** The parts of a chart that can be shown and hidden, and which of them are there. */
export function chartExtras(chart: ChartSpec): { extra: ChartExtra; shown: boolean }[] {
  const round = chartIsRound(chart);
  const extras: { extra: ChartExtra; shown: boolean; offered?: boolean }[] = [
    { extra: 'title', shown: chart.title !== undefined },
    { extra: 'legend', shown: chartLegendPlace(chart) !== 'none' },
    { extra: 'labels', shown: labelMode(chart) !== 'none', offered: !chartIsDense(chart) },
    { extra: 'axis', shown: chart.yLabels !== false, offered: !round && !chartIsFunnel(chart) },
    { extra: 'gridlines', shown: chart.yGrid !== false, offered: !round },
  ];
  return extras.filter(({ offered }) => offered !== false).map(({ extra, shown }) => ({ extra, shown }));
}

/** The chart with one of those parts shown or hidden; `title` is the title it gets back. */
export function withExtra(chart: ChartSpec, extra: ChartExtra, on: boolean, title: string): ChartSpec {
  const shown = on ? undefined : false;
  switch (extra) {
    case 'title':
      return { ...chart, title: on ? title : undefined };
    case 'legend':
      return withLegendShown(chart, on);
    case 'labels':
      return withLabelMode(chart, on ? (chartIsRound(chart) ? 'percent' : 'value') : undefined);
    case 'axis':
      return { ...chart, yLabels: shown };
    case 'gridlines':
      return { ...chart, yGrid: shown };
  }
}

// Labels

/** What the labels of a chart can show: shares only where the values make up a whole. */
export function labelModes(chart: ChartSpec): ChartLabelMode[] {
  const whole = chartIsRound(chart) || chart.stack !== undefined;
  return (['none', 'value', 'percent', 'name', 'name value', 'name percent'] as const).filter((mode) => whole || !asksChartShare(mode));
}

/** What the labels of a chart show, those of single series and values included. */
export function labelMode(chart: ChartSpec): ChartLabelMode {
  for (const mode of [chart.labels, ...chart.series.map((series) => series.labels)]) if (mode !== undefined && mode !== 'none') return mode;
  return chart.series.some((_, series) => partLabelled(chart, { series })) ? 'value' : 'none';
}

/** Every label of the chart in one mode. The format of shares does not outlast them. */
export function withLabelMode(chart: ChartSpec, mode: ChartLabelMode | undefined): ChartSpec {
  const hadShares = asksChartShare(chart.labels);
  const shares = asksChartShare(mode);
  return {
    ...chart,
    labels: mode,
    format: chart.format ?? (shares && !hadShares ? chart.labelsFormat : undefined),
    labelsFormat: hadShares && !shares && isShare(chart.labelsFormat) ? undefined : chart.labelsFormat,
    series: chart.series.map((series) => ({
      ...withoutWrittenLabels(series),
      labels: undefined,
      labelsFormat: asksChartShare(series.labels) ? undefined : series.labelsFormat,
    })),
  };
}

const PLACES: readonly ChartLabelPlace[] = ['outside', 'inside', 'center', 'below'];

function hasPlace(chart: ChartSpec, place: ChartLabelPlace): boolean {
  if (chart.stack !== undefined && !chartIsWaterfall(chart)) return place !== 'outside';
  if (chart.kind === 'pie') return place !== 'below';
  return chart.kind === 'column' || chart.kind === 'bar' || place !== 'inside';
}

/** The places the labels of a chart can take, and the one those of `series` have; null when they have no say in it. */
export function labelPlaces(chart: ChartSpec, series = 0): { value: ChartLabelPlace; options: ChartLabelPlace[] } | null {
  if (labelMode(chart) === 'none' || chartIsDense(chart) || chartIsRadar(chart) || chart.kind === 'doughnut') return null;
  const options = PLACES.filter((place) => hasPlace(chart, place));
  const now = chartLabelPlace(chart, chart.series[series]);
  if (options.includes(now)) return { value: now, options };
  return PLACES.includes(now) ? { value: 'outside', options } : { value: now, options: [now, ...options] };
}

/** Every label in one place, those moved by hand too. */
export function withLabelPlace(chart: ChartSpec, place: ChartLabelPlace): ChartSpec {
  return { ...chart, labelsAt: place, series: chart.series.map((series) => ({ ...withLabelsUnmoved(series), labelsAt: undefined })) };
}

// Legend and data table

/** Where a legend can stand: at the ends of the lines only when there is nothing but lines. */
export function legendPlaces(chart: ChartSpec): ChartLegendPosition[] {
  const lines = chart.series.every((series) => drawnAsLine(chart, series));
  return (['none', 'top', 'bottom', 'left', 'right', 'end'] as const).filter((place) => lines || place !== 'end');
}

/** The legend at `place`; everything placed by hand goes back to where the chart puts it. */
export const withLegend = (chart: ChartSpec, place: ChartLegendPosition | undefined): ChartSpec => ({ ...withPartsUnplaced(chart), legend: place });

/** The legend shown again stands where the chart puts it, or beside a pie and above the rest where that is nowhere. */
export function withLegendShown(chart: ChartSpec, on: boolean): ChartSpec {
  if (!on) return withLegend(chart, 'none');
  const usual = withLegend(chart, undefined);
  if (chartLegendPlace(usual) !== 'none') return usual;
  return withLegend(chart, chartIsRound(chart) ? 'right' : 'top');
}

export const canHaveTable = (chart: ChartSpec): boolean => chartHasTable({ ...chart, table: true }) && !chartIsRadar(chart);

export const canHaveTotals = (chart: ChartSpec): boolean => chartHasTotals({ ...chart, totals: true });

/** The data table takes room from the plot, whose place by hand no longer fits; the legend keeps its own. */
export const withDataTable = (chart: ChartSpec, on: boolean): ChartSpec => ({ ...withPartsUnplaced(chart, true), table: on ? true : undefined });

// Numbers

const NUMBER_FORMATS = ['#,##0', '#,##0.0', '#,##0.00', '0"%"', '0%', '0.0%', '$#,##0', '$#,##0.00', '\u20ac#,##0', '\u00a3#,##0', '\u00a5#,##0', '0.0,"K"', '0.0,,"M"'];

/** The formats on offer, each shown by a number of the chart. Of those that write it alike only the first counts. */
export function numberFormats(current: string | undefined, sample: number): { value: string; label: string }[] {
  const written = new Map<string, string>();
  for (const format of [...(current === undefined ? [] : [current]), ...NUMBER_FORMATS]) {
    const label = formatChartValue(sample, format);
    const value = written.get(label) ?? format;
    written.delete(label);
    written.set(label, value);
  }
  return [...written].map(([label, value]) => ({ value, label }));
}

/** The number a chart's formats are shown by. */
export const sampleNumber = (chart: ChartSpec, series = 0): number => chart.series[series]?.values.find((value) => value !== null) ?? 1200;
export const rightSampleNumber = (chart: ChartSpec): number =>
  chart.series.find((series) => chartSeriesOnRight(chart, series))?.values.find((value) => value !== null) ?? 1;

/** The numbers of the chart in one format, on the axis and on every label. */
export function withNumberFormat(chart: ChartSpec, format: string | undefined): ChartSpec {
  return { ...chart, format, yFormat: undefined, labelsFormat: undefined, series: chart.series.map((series) => ({ ...series, labelsFormat: undefined })) };
}

export type ChartAxisName = 'x' | 'y' | 'y2';

/** How much larger an axis writes its limits than they are: a hundredfold where it counts in percent. */
export const axisFactor = (chart: ChartSpec, axis: ChartAxisName): 1 | 100 =>
  isShare(axis === 'x' ? chart.xFormat : axisNumberFormat(chart, axis === 'y2')) ? 100 : 1;
