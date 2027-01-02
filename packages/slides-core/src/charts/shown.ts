/** What of a chart is drawn, and in which form, as its settings and its data decide together. */

import {
  CHART_PALETTE,
  formatChartValue,
  seriesColor,
  type ChartKind,
  type ChartLabelPlace,
  type ChartLegendPosition,
  type ChartSeriesSpec,
  type ChartSpec,
} from './model.ts';
import { DAY_MS, FIRST_DAY } from './number-format.ts';
import { sum } from './sheet.ts';

/** Past these a chart is drawn without the details nobody could read: labels, totals, its table. */
const DETAILED = { rows: 400, cells: 1200 } as const;

export const isRound = (chart: ChartSpec): boolean => chart.kind === 'pie' || chart.kind === 'doughnut';
const mixesKinds = (chart: ChartSpec): boolean => chart.kind === 'column' || chart.kind === 'line' || chart.kind === 'area';

/** Whether a chart holds too much data for labels, a table, or a pie. */
export function isDense(chart: ChartSpec): boolean {
  const rows = chart.categories.length;
  return rows > DETAILED.rows || rows * chart.series.length > DETAILED.cells;
}

export const seriesKind = (chart: ChartSpec, series: ChartSeriesSpec): ChartKind => (mixesKinds(chart) && series.kind) || chart.kind;

/** Whether a series is measured by the axis on the right. One axis has to stay on the left. */
export const onRight = (chart: ChartSpec, series: ChartSeriesSpec): boolean =>
  mixesKinds(chart) && series.axis === 'right' && chart.series.some((other) => other.axis !== 'right');

const holdsSizes = (chart: ChartSpec, index: number): boolean => chart.kind === 'scatter' && index > 0 && chart.series[index]?.sizes === true;

/** The column with the bubble sizes of a scatter series. */
export const bubbleSizes = (chart: ChartSpec, index: number): ChartSeriesSpec | undefined =>
  holdsSizes(chart, index + 1) ? chart.series[index + 1] : undefined;

/** The series that are drawn, as places in `chart.series`: a pie shows its first, bubble sizes are none of their own. */
export function drawnSeries(chart: ChartSpec): number[] {
  if (chart.kind === 'pie') return chart.series.length > 0 ? [0] : [];
  return chart.series.flatMap((_, i) => (holdsSizes(chart, i) ? [] : [i]));
}

const isBarred = (chart: ChartSpec): boolean => chart.kind === 'column' || chart.kind === 'bar';
export const isWaterfall = (chart: ChartSpec): boolean => chart.waterfall !== undefined && chart.stack !== 'percent' && isBarred(chart);
export const isFunnel = (chart: ChartSpec): boolean => chart.funnel === true && chart.kind === 'bar' && chart.series.length === 1;

const allLeftLines = (chart: ChartSpec): boolean =>
  chart.series.every((series) => seriesKind(chart, series) === 'line' && !onRight(chart, series));
export const isRadar = (chart: ChartSpec): boolean =>
  chart.radar !== undefined && chart.categories.length > 2 && !isDense(chart) && allLeftLines(chart);

/** Whether a series stands on the ones before it. */
export const isStacked = (chart: ChartSpec, series: ChartSeriesSpec): boolean =>
  (chart.stack !== undefined || isWaterfall(chart)) &&
  chart.kind !== 'scatter' &&
  seriesKind(chart, series) === chart.kind &&
  !onRight(chart, series);

export const hasTable = (chart: ChartSpec): boolean => chart.table === true && mixesKinds(chart) && !isDense(chart);

/** Whether each stack ends with its sum. */
export const hasTotals = (chart: ChartSpec): boolean =>
  chart.totals === true && chart.stack === 'stacked' && isBarred(chart) && !isWaterfall(chart) && !isDense(chart);

/** Whether the first and the last row stand on the edges of the plot instead of half a slot inside it. */
export function touchesEdges(chart: ChartSpec): boolean {
  if (!mixesKinds(chart) || hasTable(chart)) return false;
  const kinds = chart.series.map((series) => seriesKind(chart, series));
  return !kinds.includes('column') && (chart.xEdge ?? kinds.every((kind) => kind === 'area'));
}

export const drawsLine = (chart: ChartSpec, series: ChartSeriesSpec): boolean => series.line ?? chart.kind !== 'scatter';
export const drawsMarkers = (chart: ChartSpec, series: ChartSeriesSpec): boolean => series.markers ?? chart.kind === 'scatter';
export const drawsTrend = (chart: ChartSpec, series: ChartSeriesSpec): boolean => series.trend === true && !isRound(chart) && chart.kind !== 'bar';

/** Where the legend goes; `end` writes each line's name at its end. */
export function legendPlace(chart: ChartSpec): ChartLegendPosition {
  const byLines = chart.radar === undefined && allLeftLines(chart);
  if (isRound(chart)) {
    if (isDense(chart)) return 'none';
    if (chart.legend === undefined) return chart.labels?.startsWith('name') ? 'none' : 'right';
  }
  const several = drawnSeries(chart).length > 1;
  const usual = !several ? 'none' : chart.align !== 'center' && chart.series.length <= 6 ? 'end' : 'top';
  const place = chart.legend ?? usual;
  return place === 'end' && !byLines ? 'top' : place;
}

/** Whether the legend lists a series. One drawn in no color has nothing to be known by. */
export const isListed = (series: ChartSeriesSpec): boolean =>
  series.key !== false && (series.edgeColor !== undefined || !/^#[\da-f]{6}00$/i.test(series.color ?? ''));

/** The color of one value: its own, a slice's, or its series'. */
export function pointColor(chart: ChartSpec, series: number, row: number): string {
  const own = chart.series[series]?.points?.[row]?.color;
  if (own !== undefined) return own;
  if (!isRound(chart)) return seriesColor(chart, series);
  return chart.series[0]?.points?.[row]?.color ?? CHART_PALETTE[row % CHART_PALETTE.length]!;
}

/** How a day is written when the chart does not say. */
export const DAY_FORMAT = 'd mmm';

/** The day, counted from 1970, that a name like `2026-01-31` stands for; not a number for any other name. */
export const dayNamed = (name: string): number => (/^\d{4}(-\d\d){2}$/.test(name) ? Date.parse(name) / DAY_MS : NaN);

/** A row's name as it is written. */
export function rowName(chart: ChartSpec, row: number, locale: string): string {
  const name = chart.categories[row] ?? '';
  if (!chart.xDates) return name;
  const written = (serial: number): string => formatChartValue(serial, chart.xFormat ?? DAY_FORMAT, locale);
  if (/^\d+(?:\.\d+)?$/.test(name)) return written(Number(name));
  const day = mixesKinds(chart) && !isRadar(chart) ? dayNamed(name) : NaN;
  return Number.isNaN(day) ? name : written(day + FIRST_DAY);
}

export const asksShare = (mode: string | undefined): boolean => mode?.endsWith('percent') === true;

/** The one format several series use, decimals aside, with the most decimals any of them has. */
export function formatInCommon(formats: readonly (string | undefined)[]): string | undefined {
  const roughly = new Set(formats.map((format) => format?.replace(/\.0+/, '')));
  if (roughly.size !== 1 || formats[0] === undefined) return undefined;
  return formats.reduce((best, format) => ((format?.length ?? 0) > best!.length ? format : best), formats[0]);
}

/** The number format on an axis: its own, the chart's, or the one all its series use for their labels. */
export function axisFormat(chart: ChartSpec, right: boolean): string | undefined {
  const asked = right ? chart.y2Format : (chart.yFormat ?? (chart.stack === 'percent' && chart.kind !== 'scatter' ? '0%' : chart.format));
  if (asked !== undefined) return asked;
  const formats = chart.series
    .filter((series) => onRight(chart, series) === right)
    .map((series) => (asksShare(series.labels) ? undefined : series.labelsFormat));
  return formatInCommon(formats);
}

/** The number format of a series' values where its labels name none. */
export const valueFormat = (chart: ChartSpec, series: ChartSeriesSpec): string | undefined =>
  onRight(chart, series) ? chart.y2Format : (chart.format ?? (chart.stack === 'percent' ? undefined : chart.yFormat));

/** What a value's label takes the whole for: its pie, or the other values of its row on the same axis. */
function wholeOf(chart: ChartSpec, series: ChartSeriesSpec, row: number): number {
  const amount = (value: number | null | undefined): number => Math.abs(value ?? 0);
  if (isRound(chart)) return series.values.reduce<number>((total, value) => total + amount(value), 0);
  const stands = (one: ChartSeriesSpec): string => `${isStacked(chart, one)} ${onRight(chart, one)}`;
  return chart.series.reduce((total, other) => (stands(other) === stands(series) ? total + amount(other.values[row]) : total), 0);
}

const saysShare = (format: string | undefined): boolean => format?.replace(/"[^"]*"/g, '').includes('%') === true;

/** The number format of a series' labels: of shares when they show those, else of its values. */
export function labelFormat(chart: ChartSpec, series: ChartSeriesSpec): string | undefined {
  if (asksShare(series.labels ?? chart.labels)) return [asksShare(series.labels) ? series.labelsFormat : undefined, chart.labelsFormat].find(saysShare) ?? '0%';
  return series.labelsFormat ?? (asksShare(chart.labels) ? undefined : chart.labelsFormat) ?? valueFormat(chart, series);
}

/** The words of a value's label, in lines; undefined when it has none. */
export function labelWords(chart: ChartSpec, index: number, row: number, locale: string): string[] | undefined {
  const series = chart.series[index]!;
  const value = series.values[row];
  const written = series.points?.[row]?.label;
  const usual = series.labels ?? chart.labels ?? 'none';
  if (value === null || value === undefined || written === null || isDense(chart)) return undefined;
  if (written) return written.split('\n');
  const mode = written === '' && usual === 'none' ? 'value' : usual;
  if (mode === 'none') return undefined;
  const words: string[] = [];
  if (mode.startsWith('name')) words.push(isRound(chart) || chart.kind === 'scatter' ? rowName(chart, row, locale) : series.name);
  if (asksShare(mode)) words.push(formatChartValue(Math.abs(value) / (wholeOf(chart, series, row) || 1), labelFormat(chart, series), locale));
  else if (mode.endsWith('value')) words.push(formatChartValue(value, labelFormat(chart, series), locale));
  const shown = words.filter((word) => word !== '');
  if (chart.labelsJoin === undefined) return shown.flatMap((word) => word.split('\n'));
  return shown.join(`${chart.labelsJoin === 'space' ? '' : chart.labelsJoin} `).split('\n');
}

/** Where a value's label sits. A place its kind of chart does not have becomes the usual one. */
export function labelPlace(chart: ChartSpec, series: ChartSeriesSpec | undefined, row = -1): ChartLabelPlace {
  const asked = series?.points?.[row]?.labelAt ?? series?.labelsAt ?? chart.labelsAt;
  const inStack = series !== undefined && isStacked(chart, series) && chart.kind !== 'line' && !isWaterfall(chart);
  if (chart.kind === 'doughnut') return 'center';
  if (inStack) return asked === 'inside' || asked === 'below' ? asked : 'center';
  const kind = series ? seriesKind(chart, series) : chart.kind;
  const beside = asked === 'left' || asked === 'right';
  if (asked === 'fit' && kind !== 'pie') return 'outside';
  if (beside && kind !== 'line' && kind !== 'scatter') return 'outside';
  if (asked !== undefined) return asked;
  return kind === 'pie' && !(series?.labels ?? chart.labels)?.startsWith('name') ? 'center' : 'outside';
}

/** What stands above each stack: the sum of its parts. */
export function totalWords(chart: ChartSpec, row: number, locale: string): string {
  const total = chart.series.reduce((all, series) => (isStacked(chart, series) ? all + (series.values[row] ?? 0) : all), 0);
  const asShare = asksShare(chart.labels);
  return formatChartValue(total, (asShare ? undefined : chart.labelsFormat) ?? chart.format ?? chart.yFormat, locale);
}

export interface Span {
  from: number;
  to: number;
}

/** From where to where each value of each series is drawn along its axis; null where it has none. */
export function valueSpans(chart: ChartSpec): (Span | null)[][] {
  const drawn = new Set(drawnSeries(chart));
  const stacked = chart.series.map((series) => isStacked(chart, series));
  const barred = chart.series.map((series) => /column|bar/.test(seriesKind(chart, series)));
  const asZero = chart.blanks === 'zero' && chart.kind !== 'scatter' && !isWaterfall(chart);
  const spans: (Span | null)[][] = chart.series.map(() => []);
  let running = 0;
  chart.categories.forEach((_, row) => {
    const whole = sum(chart.series.map((series, i) => (stacked[i] ? Math.abs(series.values[row] ?? 0) : 0))) || 1;
    let up = 0;
    let down = 0;
    chart.series.forEach((series, i) => {
      const blank = asZero || (stacked[i] && !barred[i]) ? 0 : null;
      const value = drawn.has(i) ? (series.values[row] ?? blank) : null;
      const put = (from: number, to: number): void => void (spans[i]![row] = { from, to });
      spans[i]![row] = null;
      if (value === null) return;
      if (isFunnel(chart)) put(-Math.abs(value) / 2, Math.abs(value) / 2);
      else if (!stacked[i]) put(onRight(chart, series) ? 0 : (chart.yCross ?? 0), value);
      else if (isWaterfall(chart)) {
        const from = series.total ? 0 : running;
        running = from + value;
        put(from, running);
      } else {
        const part = chart.stack === 'percent' ? value / whole : value;
        if (value < 0 && barred[i]) put(down, (down += part));
        else put(up, (up += part));
      }
    });
  });
  return spans;
}

/** How far a value may be off, below and above it. */
export function errorOf(chart: ChartSpec, series: ChartSeriesSpec, row: number): [number, number] {
  const whole =
    chart.stack === 'percent' && isStacked(chart, series)
      ? sum(chart.series.map((other) => (isStacked(chart, other) ? Math.abs(other.values[row] ?? 0) : 0))) || 1
      : 1;
  const own = series.points?.[row]?.error?.split(' ').map(Number);
  if (own?.length === 2) return [own[0]!, own[1]!];
  if (series.error === undefined) return [0, 0];
  const size = parseFloat(series.error);
  const off = series.error.endsWith('%') ? (size / 100) * Math.abs((series.values[row] ?? 0) / whole) : size;
  return [off, off];
}

