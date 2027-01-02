/** Changing the type of a chart that already holds data. */

import { chartNumberFormat, withAutoLabels, withPartsUnplaced } from './cells.ts';
import {
  CHART_PALETTE,
  normalizeChartSpec,
  setChartDisplayKind,
  type ChartComboKind,
  type ChartDisplayKind,
  type ChartPointSpec,
  type ChartSeriesSpec,
  type ChartSpec,
} from './model.ts';
import { asksShare, formatInCommon, isRound, onRight, seriesKind } from './shown.ts';

/** Fills in the colors a chart leaves open, first with those of the palette it does not use yet. */
export function withColorsFilled(chart: ChartSpec, palette: readonly string[] = CHART_PALETTE): ChartSpec {
  const complete = (own: readonly (string | undefined)[]): string[] => {
    const unused = palette.filter((color) => !own.includes(color));
    return own.map((color, i) => color ?? unused.shift() ?? palette[i % palette.length]!);
  };
  if (!isRound(chart)) {
    const colors = complete(chart.series.map((one) => one.color));
    return { ...chart, series: chart.series.map((one, i) => ({ ...one, color: colors[i] })) };
  }
  const [first, ...rest] = chart.series;
  if (!first) return chart;
  const colors = complete(chart.categories.map((_, row) => first.points?.[row]?.color));
  const points = Object.fromEntries(colors.map((color, row) => [row, { ...first.points?.[row], color }]));
  return { ...chart, series: [{ ...first, points }, ...rest] };
}

/** The labels of every point back where the chart's own setting puts them. */
export function withLabelsUnmoved(series: ChartSeriesSpec): ChartSeriesSpec {
  if (!series.points) return series;
  const points = Object.entries(series.points).map(([row, { shift: _shift, labelAt: _at, ...point }]): [string, ChartPointSpec] => [row, point]);
  return { ...series, points: Object.fromEntries(points) };
}

/**
 * Keeps every number written as it was once series are measured by another axis:
 * each axis takes the format its series share, and a series that differs keeps its own.
 */
function withFormatsKept(before: ChartSpec, after: ChartSpec): ChartSpec {
  const wasRight = before.series.map((series) => onRight(before, series));
  const right = after.series.map((series) => onRight(after, series));
  if (right.every((side, i) => side === wasRight[i])) return after;
  const written = before.series.map((series) => chartNumberFormat(before, series));
  const [format, y2Format] = [false, true].map((side) => formatInCommon(written.filter((_, i) => right[i] === side)));
  const axisHolds = before.stack === 'percent' || format === written[Math.max(0, wasRight.indexOf(false))];
  const series = after.series.map((one, i): ChartSeriesSpec => {
    if (asksShare(one.labels)) return one;
    return { ...one, labelsFormat: written[i] === (right[i] ? y2Format : format) ? undefined : written[i] };
  });
  return {
    ...after,
    format,
    y2Format,
    yFormat: axisHolds ? before.yFormat : undefined,
    labelsFormat: asksShare(before.labels) ? before.labelsFormat : undefined,
    series,
  };
}

/** The chart with one series measured by the right axis, or by the left one again. */
export function withSeriesOnAxis(chart: ChartSpec, index: number, side: 'left' | 'right'): ChartSpec {
  const axis = side === 'right' ? 'right' : undefined;
  return withFormatsKept(chart, { ...chart, series: chart.series.map((one, i) => (i === index ? { ...one, axis } : one)) });
}

/** The chart with one series drawn as bars, a line or an area among the others. A line's width does not outlast it. */
export function withSeriesKind(chart: ChartSpec, index: number, kind: ChartComboKind): ChartSpec {
  const series = chart.series.map((one, i): ChartSeriesSpec => {
    if (i !== index) return one;
    const drawn = { ...one, kind: kind === chart.kind ? undefined : kind };
    return isStroked(chart, one) === isStroked(chart, drawn) ? drawn : { ...drawn, width: undefined };
  });
  return { ...chart, series };
}

const isBars = (kind: ChartDisplayKind): boolean => /column|bar/.test(kind);
const isStroked = (chart: ChartSpec, series: ChartSeriesSpec): boolean => /line|scatter/.test(seriesKind(chart, series));

/**
 * A chart shown as another type. Its labels, legend and grid start afresh for
 * the new type, except from bars to bars; what was placed by hand does not fit
 * the new drawing and goes back to its usual place.
 */
export function switchChartKind(chart: ChartSpec, from: ChartDisplayKind, to: ChartDisplayKind, palette?: readonly string[]): ChartSpec {
  const switched = setChartDisplayKind(chart, to);
  const leavesPie = isRound(chart) && !isRound(switched);
  const last = switched.series.length - 1;
  const series = switched.series.map(({ axis: _axis, total: _total, points, ...one }, i): ChartSeriesSpec => {
    const drawn: ChartSeriesSpec = { ...one, ...(points && !leavesPie ? { points } : {}), ...(to === 'combo' && i > 0 && i === last ? { axis: 'right' } : {}) };
    const strokeKept = isStroked(chart, chart.series[i]!) === isStroked(switched, drawn);
    return withLabelsUnmoved(strokeKept ? drawn : { ...drawn, width: undefined });
  });
  const next = withFormatsKept(chart, { ...switched, series, labelsAt: undefined, tilt: undefined });
  if (next.stack && chart.stack) next.stack = chart.stack;
  if (next.kind === 'scatter' && chart.xDates) Object.assign(next, { xDates: undefined, xFormat: undefined });
  const colored = withColorsFilled(next, palette);
  if (!isBars(from) || !isBars(to)) return normalizeChartSpec(withAutoLabels(colored));
  return normalizeChartSpec(next.kind === chart.kind ? colored : withPartsUnplaced(colored));
}
