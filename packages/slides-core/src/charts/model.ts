/**
 * Native slide chart model (`<x-chart>`): normalization, Excel serial dates, and
 * the options a chart, a series and a point take as attributes. Pure TypeScript
 * with zero UI dependencies.
 */

import { LIMITS } from '../limits.ts';
import { CHART_VALUE_LIMIT, readAmountColumns, thousandsIn } from './amounts.ts';
import { cutText, oneLine } from '../text.ts';

export { formatChartValue } from './number-format.ts';

export const DEFAULT_CHART_GAP = 60;
export const DEFAULT_CHART_HOLE = 60;

export type ChartKind = 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter';
export type ChartComboKind = 'column' | 'line' | 'area';
export type ChartLabelMode = 'none' | 'value' | 'percent' | 'name' | 'name value' | 'name percent';
export type ChartLabelPlace = 'outside' | 'inside' | 'center' | 'below' | 'left' | 'right' | 'fit';
export type ChartLegendPosition = 'none' | 'top' | 'bottom' | 'left' | 'right' | 'end';
export type ChartSymbolKind = 'square' | 'diamond' | 'triangle' | 'plus' | 'x' | 'star' | 'dash';
export type ChartTrendKind = 'exp' | 'log' | 'power' | 'poly' | 'average';

export const CHART_KINDS: readonly ChartKind[] = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter'];
export const CHART_COMBO_KINDS: readonly ChartComboKind[] = ['column', 'line', 'area'];
export const CHART_LABEL_MODES: readonly ChartLabelMode[] = ['none', 'value', 'percent', 'name', 'name value', 'name percent'];
export const CHART_LABEL_PLACES: readonly ChartLabelPlace[] = ['outside', 'inside', 'center', 'below', 'left', 'right', 'fit'];
export const CHART_LEGEND_POSITIONS: readonly ChartLegendPosition[] = ['none', 'top', 'bottom', 'left', 'right', 'end'];

/** Default 8-swatch series cycle used when a series omits an explicit color. */
export const CHART_PALETTE: readonly string[] = Object.freeze([
  '#257de0', '#f47230', '#00b894', '#f2a600',
  '#ee7fac', '#008a17', '#6a4ce2', '#ec4647',
]);

export interface ChartPointSpec {
  color?: string;
  pull?: number;
  edgeColor?: string;
  labelColor?: string;
  labelBackColor?: string;
  labelSize?: number;
  labelBold?: boolean;
  labelRoom?: number;
  labelAt?: ChartLabelPlace;
  shift?: string;
  error?: string;
  /** What stands at the value instead of its label; empty shows the usual label, `null` none. */
  label?: string | null;
}

export interface ChartSeriesSpec {
  name: string;
  values: Array<number | null>;
  color?: string;
  kind?: ChartComboKind;
  axis?: 'right';
  labels?: ChartLabelMode;
  labelsAt?: ChartLabelPlace;
  labelsColor?: string;
  labelsBackColor?: string;
  labelsEdgeColor?: string;
  labelsFormat?: string;
  line?: boolean;
  width?: number;
  dashed?: boolean;
  dotted?: boolean;
  smooth?: boolean;
  markers?: boolean;
  markerSize?: number;
  symbol?: ChartSymbolKind;
  markerColor?: string;
  leaderColor?: string;
  edgeColor?: string;
  fadeColor?: string;
  fadeAcross?: boolean;
  key?: boolean;
  total?: boolean;
  sizes?: boolean;
  trend?: boolean;
  trendKind?: ChartTrendKind;
  trendOrder?: number;
  trendBefore?: number;
  trendAfter?: number;
  trendFrom?: number;
  trendName?: string;
  trendColor?: string;
  trendWidth?: number;
  trendDashed?: boolean;
  error?: string;
  errorColor?: string;
  errorWidth?: number;
  points?: Record<number, ChartPointSpec>;
}

export interface ChartSpec {
  kind: ChartKind;
  title?: string;
  corner?: string;
  categories: string[];
  /** Names over runs of rows, each under the row it starts at. */
  groups?: Record<number, string>;
  series: ChartSeriesSpec[];
  stack?: 'stacked' | 'percent';
  totals?: boolean;
  waterfall?: 'joined' | 'apart';
  funnel?: boolean;
  radar?: 'lines' | 'filled';
  legend?: ChartLegendPosition;
  align?: 'center';
  format?: string;
  labels?: ChartLabelMode;
  labelsAt?: ChartLabelPlace;
  labelsColor?: string;
  labelsBackColor?: string;
  labelsEdgeColor?: string;
  labelsFormat?: string;
  labelsSize?: number;
  labelsBold?: boolean;
  labelsUpright?: boolean;
  labelsJoin?: ',' | ';' | '.' | 'space';
  legendSize?: number;
  legendOver?: boolean;
  legendColor?: string;
  legendBold?: boolean;
  legendBackColor?: string;
  legendEdgeColor?: string;
  ySize?: number;
  yColor?: string;
  yBold?: boolean;
  y2Color?: string;
  y2TitleColor?: string;
  axisTitlesSize?: number;
  axisTitlesColor?: string;
  plotColor?: string;
  plotEdgeColor?: string;
  minorGridColor?: string;
  xMinorGridColor?: string;
  minorSteps?: number;
  xAt?: 'axis' | 'far';
  yCross?: number;
  titleSize?: number;
  titleColor?: string;
  titleBold?: boolean;
  xTitle?: string;
  xTitleAt?: string;
  xMin?: number;
  xMax?: number;
  xStep?: number;
  xFormat?: string;
  xLabels?: boolean;
  xGrid?: boolean;
  xReverse?: boolean;
  xLog?: boolean;
  yTitle?: string;
  yTitleAt?: string;
  yMin?: number;
  yMax?: number;
  yStep?: number;
  yFormat?: string;
  yLabels?: boolean;
  yGrid?: boolean;
  yReverse?: boolean;
  yLog?: boolean;
  y2Title?: string;
  y2TitleAt?: string;
  y2Min?: number;
  y2Max?: number;
  y2Step?: number;
  y2Format?: string;
  y2Labels?: boolean;
  y2Grid?: boolean;
  y2Reverse?: boolean;
  y2Log?: boolean;
  gridColor?: string;
  axisColor?: string;
  gridWidth?: number;
  axisWidth?: number;
  ticks?: boolean;
  axisTitlesBold?: boolean;
  xTurn?: boolean;
  xUpright?: boolean;
  xEdge?: boolean;
  xEvery?: number;
  plot?: string;
  titleAt?: string;
  legendAt?: string;
  table?: boolean;
  xDates?: boolean;
  buildWipe?: 'left' | 'right' | 'top' | 'bottom';
  yLine?: boolean;
  y2Line?: boolean;
  yLineColor?: string;
  ySide?: 'far';
  edges?: boolean;
  gap?: number;
  overlap?: number;
  hole?: number;
  angle?: number;
  tilt?: number;
  bubbleScale?: number;
  /** The widest bubble in px; without it the chart's size and `bubbleScale` decide. */
  bubbleDiameter?: number;
  bubbleBy?: 'width';
  blanks?: 'zero' | 'join';
  build?: 'series' | 'category';
  buildAxes?: 'shown';
}

export type ChartDisplayKind =
  | 'column'
  | 'stacked-column'
  | 'bar'
  | 'stacked-bar'
  | 'line'
  | 'area'
  | 'combo'
  | 'pie'
  | 'doughnut'
  | 'scatter'
  | 'bubble'
  | 'radar'
  | 'waterfall'
  | 'funnel';

const MAX_CELLS = LIMITS.chartKb * 200;
const MAX_SERIES = 200;
const MAX_TEXT = 200;
const MAX_LINES = 6;
/** Rows' worth of room kept free for the headings and the options. */
const SPARE_ROWS = 20;
const MAX_NUM = CHART_VALUE_LIMIT;
/** `bubble-diameter`, in px. */
const BUBBLE_DIAMETER_RANGE = [1, 2000] as const;

function isHexDigits(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ok = (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
    if (!ok) return false;
  }
  return true;
}

export function normalizeChartColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('#')) return undefined;
  const digits = trimmed.slice(1);
  if (!isHexDigits(digits)) return undefined;
  if (digits.length === 6 || digits.length === 8) return `#${digits.toLowerCase()}`;
  if (digits.length === 3) {
    const [r, g, b] = digits.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return undefined;
}

/** A title or a name: up to six lines, each with single spaces. */
function chartLines(text: string): string {
  const lines = text.split(/\r\n?|\n/).slice(0, MAX_LINES);
  return lines.map((line) => oneLine(cutText(line, MAX_TEXT))).join('\n').trim();
}

const lineOption = (raw: unknown): string | undefined =>
  typeof raw === 'string' ? oneLine(cutText(raw, MAX_TEXT)) || undefined : undefined;

const boolOption = (raw: unknown): boolean | undefined => {
  if (raw === true || raw === 'on' || raw === 'true' || raw === '') return true;
  if (raw === false || raw === 'off' || raw === 'false') return false;
  return undefined;
};

const numOption = (lo: number, hi: number) => (raw: unknown): number | undefined => {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(/px$/, '')) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
};

const enumOption = <T extends string>(allowed: readonly T[]) => (raw: unknown): T | undefined =>
  typeof raw === 'string' ? allowed.find((item) => item === raw) : undefined;

const coordsOption = (...lengths: number[]) => (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const parts = raw.trim().split(/\s+/);
  return lengths.includes(parts.length) && parts.every((p) => /^(?:0(?:\.\d{1,6})?|1)$/.test(p)) ? parts.join(' ') : undefined;
};

type OptionParser = (raw: unknown) => unknown;

function axisOptionParsers(prefix: 'x' | 'y' | 'y2'): Record<string, OptionParser> {
  return {
    [`${prefix}Title`]: lineOption,
    [`${prefix}TitleAt`]: coordsOption(2),
    [`${prefix}Min`]: numOption(-MAX_NUM, MAX_NUM),
    [`${prefix}Max`]: numOption(-MAX_NUM, MAX_NUM),
    [`${prefix}Step`]: numOption(1e-12, MAX_NUM),
    [`${prefix}Format`]: lineOption,
    [`${prefix}Labels`]: boolOption,
    [`${prefix}Grid`]: boolOption,
    [`${prefix}Reverse`]: boolOption,
    [`${prefix}Log`]: boolOption,
  };
}

const LABEL_OPTION_PARSERS: Record<string, OptionParser> = {
  labels: (v) => (v === '' ? 'value' : enumOption(CHART_LABEL_MODES)(v)),
  labelsAt: enumOption(CHART_LABEL_PLACES),
  labelsColor: normalizeChartColor,
  labelsBackColor: normalizeChartColor,
  labelsEdgeColor: normalizeChartColor,
  labelsFormat: lineOption,
};

export const CHART_OPTION_PARSERS: Readonly<Record<string, OptionParser>> = {
  stack: enumOption(['stacked', 'percent'] as const),
  totals: boolOption,
  waterfall: enumOption(['joined', 'apart'] as const),
  funnel: boolOption,
  radar: enumOption(['lines', 'filled'] as const),
  legend: enumOption(CHART_LEGEND_POSITIONS),
  align: enumOption(['center'] as const),
  format: lineOption,
  ...LABEL_OPTION_PARSERS,
  labelsSize: numOption(4, 200),
  labelsBold: boolOption,
  labelsUpright: boolOption,
  labelsJoin: enumOption([',', ';', '.', 'space'] as const),
  legendSize: numOption(4, 200),
  legendOver: boolOption,
  legendColor: normalizeChartColor,
  legendBold: boolOption,
  legendBackColor: normalizeChartColor,
  legendEdgeColor: normalizeChartColor,
  ySize: numOption(4, 200),
  yColor: normalizeChartColor,
  yBold: boolOption,
  y2Color: normalizeChartColor,
  y2TitleColor: normalizeChartColor,
  axisTitlesSize: numOption(4, 200),
  axisTitlesColor: normalizeChartColor,
  plotColor: normalizeChartColor,
  plotEdgeColor: normalizeChartColor,
  minorGridColor: normalizeChartColor,
  xMinorGridColor: normalizeChartColor,
  minorSteps: numOption(2, 50),
  xAt: enumOption(['axis', 'far'] as const),
  yCross: numOption(-MAX_NUM, MAX_NUM),
  titleSize: numOption(4, 200),
  titleColor: normalizeChartColor,
  titleBold: boolOption,
  ...axisOptionParsers('x'),
  ...axisOptionParsers('y'),
  ...axisOptionParsers('y2'),
  gridColor: normalizeChartColor,
  axisColor: normalizeChartColor,
  gridWidth: numOption(0.5, 32),
  axisWidth: numOption(0.5, 32),
  ticks: boolOption,
  axisTitlesBold: boolOption,
  xTurn: boolOption,
  xUpright: boolOption,
  xEdge: boolOption,
  xEvery: numOption(1, MAX_CELLS),
  plot: coordsOption(4),
  titleAt: coordsOption(2),
  legendAt: coordsOption(2, 4),
  table: boolOption,
  xDates: boolOption,
  buildWipe: enumOption(['left', 'right', 'top', 'bottom'] as const),
  yLine: boolOption,
  y2Line: boolOption,
  yLineColor: normalizeChartColor,
  ySide: enumOption(['far'] as const),
  edges: boolOption,
  gap: numOption(0, 500),
  overlap: numOption(-100, 100),
  hole: numOption(10, 90),
  angle: numOption(0, 360),
  tilt: numOption(10, 90),
  bubbleScale: numOption(0, 300),
  bubbleDiameter: numOption(...BUBBLE_DIAMETER_RANGE),
  bubbleBy: enumOption(['width'] as const),
  blanks: enumOption(['zero', 'join'] as const),
  build: enumOption(['series', 'category'] as const),
  buildAxes: enumOption(['shown'] as const),
};

export const CHART_SERIES_PARSERS: Readonly<Record<string, OptionParser>> = {
  kind: enumOption(CHART_COMBO_KINDS),
  axis: enumOption(['right'] as const),
  ...LABEL_OPTION_PARSERS,
  line: boolOption,
  width: numOption(0.5, 32),
  dashed: boolOption,
  dotted: boolOption,
  smooth: boolOption,
  markers: boolOption,
  markerSize: numOption(2, 64),
  symbol: enumOption(['square', 'diamond', 'triangle', 'plus', 'x', 'star', 'dash'] as const),
  markerColor: normalizeChartColor,
  leaderColor: normalizeChartColor,
  edgeColor: normalizeChartColor,
  fadeColor: normalizeChartColor,
  fadeAcross: boolOption,
  key: boolOption,
  total: boolOption,
  sizes: boolOption,
  trend: boolOption,
  trendKind: enumOption(['exp', 'log', 'power', 'poly', 'average'] as const),
  trendOrder: numOption(2, 255),
  trendBefore: numOption(0, MAX_NUM),
  trendAfter: numOption(0, MAX_NUM),
  trendFrom: numOption(-MAX_NUM, MAX_NUM),
  trendName: lineOption,
  trendColor: normalizeChartColor,
  trendWidth: numOption(0.5, 32),
  trendDashed: boolOption,
  error: (v) => (typeof v === 'string' && /^\d{1,15}(?:\.\d{1,15})?%?$/.test(v) ? v : undefined),
  errorColor: normalizeChartColor,
  errorWidth: numOption(0.5, 32),
};

export const CHART_POINT_PARSERS: Readonly<Record<string, OptionParser>> = {
  pull: numOption(1, 100),
  edgeColor: normalizeChartColor,
  labelColor: normalizeChartColor,
  labelBackColor: normalizeChartColor,
  labelSize: numOption(4, 200),
  labelBold: boolOption,
  labelRoom: numOption(0.01, 1),
  labelAt: enumOption(CHART_LABEL_PLACES),
  shift: (raw) => {
    if (typeof raw !== 'string') return undefined;
    const p = raw.trim().split(/\s+/);
    return p.length === 2 && p.every((s) => /^-?(?:0(?:\.\d{1,6})?|1)$/.test(s)) ? p.join(' ') : undefined;
  },
  error: (raw) => {
    if (typeof raw !== 'string') return undefined;
    const p = raw.trim().split(/\s+/);
    return p.length === 2 && p.every((s) => /^\d{1,15}(?:\.\d{1,15})?$/.test(s)) ? p.join(' ') : undefined;
  },
  label: (raw) => (raw === null || raw === 'none' ? null : typeof raw === 'string' ? chartLines(raw) : undefined),
};

/** The attribute an option is written in. */
export function toKebab(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

export function parseChartOptionAttrs(read: (attrName: string) => unknown): Partial<ChartSpec> {
  const out: Record<string, unknown> = {};
  for (const [key, parse] of Object.entries(CHART_OPTION_PARSERS)) {
    const val = parse(read(toKebab(key)));
    if (val !== undefined) out[key] = val;
  }
  return out as Partial<ChartSpec>;
}

export function serializeChartOptionAttrs(spec: ChartSpec): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const src = spec as unknown as Record<string, unknown>;
  for (const key of Object.keys(CHART_OPTION_PARSERS)) {
    const val = src[key];
    if (val === undefined) continue;
    out.push([toKebab(key), typeof val === 'boolean' ? (val ? 'on' : 'off') : String(val)]);
  }
  return out;
}

export function parseChartSeriesAttrs(read: (attrName: string) => unknown): Partial<ChartSeriesSpec> {
  const out: Record<string, unknown> = {};
  for (const [key, parse] of Object.entries(CHART_SERIES_PARSERS)) {
    const val = parse(read(`data-${toKebab(key)}`));
    if (val !== undefined) out[key] = val;
  }
  return out as Partial<ChartSeriesSpec>;
}

export function serializeChartSeriesAttrs(series: ChartSeriesSpec): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const src = series as unknown as Record<string, unknown>;
  for (const key of Object.keys(CHART_SERIES_PARSERS)) {
    const val = src[key];
    if (val === undefined) continue;
    out.push([`data-${toKebab(key)}`, typeof val === 'boolean' ? (val ? 'on' : 'off') : String(val)]);
  }
  return out;
}

export function parseChartPointAttrs(read: (attrName: string) => unknown): ChartPointSpec {
  const out: Record<string, unknown> = {};
  for (const [key, parse] of Object.entries(CHART_POINT_PARSERS)) {
    const val = parse(read(`data-${toKebab(key)}`) ?? undefined);
    if (val !== undefined) out[key] = val;
  }
  return out as ChartPointSpec;
}

export function serializeChartPointAttrs(point: ChartPointSpec | undefined): Array<[string, string]> {
  if (!point) return [];
  const out: Array<[string, string]> = [];
  const src = point as unknown as Record<string, unknown>;
  for (const key of Object.keys(CHART_POINT_PARSERS)) {
    const val = src[key];
    if (val === undefined) continue;
    out.push([`data-${toKebab(key)}`, typeof val === 'boolean' ? (val ? 'on' : 'off') : String(val ?? 'none')]);
  }
  return out;
}

/** Whether a chart of this many rows and series is within the size a chart may have. */
export function chartFitsLimits(rowCount: number, seriesCount: number): boolean {
  if (seriesCount < 1 || seriesCount > MAX_SERIES || rowCount < 1) return false;
  return rowCount <= Math.floor(MAX_CELLS / (seriesCount + 1)) - SPARE_ROWS;
}

/** The settings of `raw` that `parsers` accept; keys they do not know stay as they are. */
function acceptedOptions(raw: object, parsers: Readonly<Record<string, OptionParser>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const parse = parsers[key];
    const accepted: unknown = parse ? parse(value) : value;
    if (accepted !== undefined) out[key] = accepted;
  }
  return out;
}

const tidyPoint = (point: ChartPointSpec): ChartPointSpec =>
  acceptedOptions({ ...point, color: normalizeChartColor(point.color) }, CHART_POINT_PARSERS) as ChartPointSpec;

/** Where a scatter chart's rows sit along the x axis: the number in the row's name, or its place in the table. */
export function scatterPositions(chart: ChartSpec): number[] {
  const [names = []] = readAmountColumns([chart.categories]);
  return names.map((name, row) => {
    if (!name) return row + 1;
    return Math.max(-MAX_NUM, Math.min(MAX_NUM, name.value * 1000 ** thousandsIn(name.suffix)));
  });
}

/** Entries kept by row number, tidied; rows the chart does not have and empty entries are left out. */
function rowEntries<T extends string | object>(raw: Readonly<Record<number, T>> | undefined, rows: number, tidy: (entry: T) => T): Record<number, T> | undefined {
  const kept = Object.entries(raw ?? {})
    .filter(([row]) => Number.isInteger(Number(row)) && Number(row) >= 0 && Number(row) < rows)
    .map(([row, entry]) => [row, tidy(entry)] as const)
    .filter(([, entry]) => Object.keys(entry).length > 0);
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/** Normalizes any chart spec into a clean, bounded {@link ChartSpec}. */
export function normalizeChartSpec(raw: Partial<ChartSpec>): ChartSpec {
  const categories = (raw.categories ?? []).slice(0, MAX_CELLS).map((name) => chartLines(String(name ?? '')));
  const rows = categories.length;
  const series = (raw.series ?? []).slice(0, MAX_SERIES).map((one, index): ChartSeriesSpec => {
    const look = { ...one, color: normalizeChartColor(one.color), points: rowEntries(one.points, rows, tidyPoint) };
    return {
      ...(acceptedOptions(look, CHART_SERIES_PARSERS) as Partial<ChartSeriesSpec>),
      name: chartLines(String(one.name ?? `Series ${index + 1}`)),
      values: categories.map((_, row) => {
        const value = one.values[row];
        return typeof value === 'number' && Math.abs(value) <= MAX_NUM ? value : null;
      }),
    };
  });
  const words = {
    title: chartLines(raw.title ?? '') || undefined,
    corner: lineOption(raw.corner),
    groups: rowEntries(raw.groups, rows, (name) => lineOption(name) ?? ''),
  };
  return {
    ...(acceptedOptions({ ...raw, ...words }, CHART_OPTION_PARSERS) as Partial<ChartSpec>),
    kind: CHART_KINDS.find((kind) => kind === raw.kind) ?? 'column',
    categories: rows > 0 ? categories : ['Category 1'],
    series: series.length > 0 ? series : [{ name: 'Series 1', values: [0] }],
  };
}

/** Resolves the high-level display chart kind (combining kind + stack/waterfall/funnel/radar/bubble/combo). */
export function chartDisplayKind(chart: ChartSpec): ChartDisplayKind {
  if (chart.waterfall) return 'waterfall';
  if (chart.funnel) return 'funnel';
  if (chart.radar) return 'radar';
  if (chart.kind === 'scatter' && chart.series.some((s) => s.sizes)) return 'bubble';
  if (chart.kind === 'column' && chart.series.some((s) => s.kind && s.kind !== 'column')) return 'combo';
  if (chart.kind === 'column' && chart.stack) return 'stacked-column';
  if (chart.kind === 'bar' && chart.stack) return 'stacked-bar';
  return chart.kind;
}

/** Returns a new chart spec switched to the requested high-level display kind. */
export function setChartDisplayKind(chart: ChartSpec, next: ChartDisplayKind): ChartSpec {
  const base: ChartSpec = { ...chart };
  delete base.stack;
  delete base.waterfall;
  delete base.funnel;
  delete base.radar;
  base.series = base.series.map((s) => {
    const copy = { ...s };
    delete copy.kind;
    delete copy.sizes;
    return copy;
  });

  switch (next) {
    case 'column':
      return { ...base, kind: 'column' };
    case 'stacked-column':
      return { ...base, kind: 'column', stack: 'stacked' };
    case 'bar':
      return { ...base, kind: 'bar' };
    case 'stacked-bar':
      return { ...base, kind: 'bar', stack: 'stacked' };
    case 'line':
      return { ...base, kind: 'line' };
    case 'area':
      return { ...base, kind: 'area' };
    case 'combo':
      return {
        ...base,
        kind: 'column',
        series: base.series.map((s, i) => (i === base.series.length - 1 && base.series.length > 1 ? { ...s, kind: 'line' } : s)),
      };
    case 'pie':
      return { ...base, kind: 'pie' };
    case 'doughnut':
      return { ...base, kind: 'doughnut', hole: base.hole ?? DEFAULT_CHART_HOLE };
    case 'scatter':
      return { ...base, kind: 'scatter' };
    case 'bubble':
      return {
        ...base,
        kind: 'scatter',
        series: base.series.map((s, i) => (i === base.series.length - 1 && base.series.length > 1 ? { ...s, sizes: true } : s)),
      };
    case 'radar':
      return { ...base, kind: 'line', radar: 'lines' };
    case 'waterfall':
      return { ...base, kind: 'column', waterfall: 'joined' };
    case 'funnel':
      return { ...base, kind: 'bar', funnel: true };
  }
}

/** Lists every visible text label in a chart (for search, clipboard, and comments). */
export function chartTextStrings(chart: ChartSpec): string[] {
  const out: string[] = [];
  if (chart.title) out.push(chart.title);
  if (chart.xTitle) out.push(chart.xTitle);
  if (chart.yTitle) out.push(chart.yTitle);
  if (chart.y2Title) out.push(chart.y2Title);
  for (const s of chart.series) out.push(s.name);
  for (const c of chart.categories) out.push(c);
  out.push(...Object.values(chart.groups ?? {}));
  return out;
}

/** Maps every editable string inside a chart (for Find & Replace). */
export function mapChartStrings(chart: ChartSpec, fn: (text: string) => string): ChartSpec {
  return {
    ...chart,
    ...(chart.title !== undefined ? { title: fn(chart.title) } : {}),
    ...(chart.xTitle !== undefined ? { xTitle: fn(chart.xTitle) } : {}),
    ...(chart.yTitle !== undefined ? { yTitle: fn(chart.yTitle) } : {}),
    ...(chart.y2Title !== undefined ? { y2Title: fn(chart.y2Title) } : {}),
    series: chart.series.map((s) => ({ ...s, name: fn(s.name) })),
    categories: chart.categories.map(fn),
    ...(chart.groups ? { groups: Object.fromEntries(Object.entries(chart.groups).map(([row, name]) => [row, fn(name)])) } : {}),
  };
}

/** Maps every explicit color inside a chart (used by Theme restyle). */
export function mapChartColors(chart: ChartSpec, fn: (color: string) => string): ChartSpec {
  const mapOpt = (c: string | undefined): string | undefined => (c ? normalizeChartColor(fn(c)) ?? c : undefined);
  const next: ChartSpec = { ...chart };
  const colorKeys = [
    'labelsColor', 'labelsBackColor', 'labelsEdgeColor', 'legendColor', 'legendBackColor', 'legendEdgeColor',
    'yColor', 'y2Color', 'y2TitleColor', 'axisTitlesColor', 'plotColor', 'plotEdgeColor', 'minorGridColor',
    'xMinorGridColor', 'titleColor', 'gridColor', 'axisColor', 'yLineColor',
  ] as const;
  for (const key of colorKeys) {
    const val = next[key];
    if (val !== undefined) next[key] = mapOpt(val);
  }
  next.series = next.series.map((s) => ({
    ...s,
    ...(s.color ? { color: mapOpt(s.color) } : {}),
    ...(s.edgeColor ? { edgeColor: mapOpt(s.edgeColor) } : {}),
    ...(s.markerColor ? { markerColor: mapOpt(s.markerColor) } : {}),
    ...(s.labelsColor ? { labelsColor: mapOpt(s.labelsColor) } : {}),
    ...(s.points
      ? {
          points: Object.fromEntries(
            Object.entries(s.points).map(([k, p]) => [
              k,
              { ...p, ...(p.color ? { color: mapOpt(p.color) } : {}), ...(p.edgeColor ? { edgeColor: mapOpt(p.edgeColor) } : {}) },
            ]),
          ),
        }
      : {}),
  }));
  return next;
}

const LENGTH_RANGES = { text: [4, 200], marker: [2, 64], stroke: [0.5, 32], bubble: BUBBLE_DIAMETER_RANGE } as const;

/** Every length a chart, a series or a point sets itself, in px. */
const CHART_LENGTHS: Readonly<Record<string, keyof typeof LENGTH_RANGES>> = {
  titleSize: 'text',
  axisTitlesSize: 'text',
  labelsSize: 'text',
  labelSize: 'text',
  legendSize: 'text',
  ySize: 'text',
  markerSize: 'marker',
  width: 'stroke',
  gridWidth: 'stroke',
  axisWidth: 'stroke',
  trendWidth: 'stroke',
  errorWidth: 'stroke',
  bubbleDiameter: 'bubble',
};

function scaleLengths<T extends object>(part: T, factor: number): T {
  const scaled = Object.entries(part).map(([key, value]) => {
    const kind = CHART_LENGTHS[key];
    if (!kind || typeof value !== 'number') return [key, value];
    const [least, most] = LENGTH_RANGES[kind];
    return [key, Math.min(most, Math.max(least, Math.round(value * factor * 100) / 100))];
  });
  return Object.fromEntries(scaled) as T;
}

/** The chart with its own text sizes, line widths, markers and bubbles scaled along with its frame. */
export function scaleChart(chart: ChartSpec, factor: number): ChartSpec {
  const scalePoints = (points: Record<number, ChartPointSpec>): Record<number, ChartPointSpec> =>
    Object.fromEntries(Object.entries(points).map(([row, point]) => [row, scaleLengths(point, factor)]));
  return {
    ...scaleLengths(chart, factor),
    series: chart.series.map((one) => ({
      ...scaleLengths(one, factor),
      ...(one.points ? { points: scalePoints(one.points) } : {}),
    })),
  };
}

/** Series color fallback from {@link CHART_PALETTE}. */
export function seriesColor(chart: ChartSpec, index: number): string {
  return chart.series[index]?.color ?? CHART_PALETTE[index % CHART_PALETTE.length]!;
}

/** Alias kept for slide model references. */
export type ChartData = ChartSpec;
