/**
 * A chart as a grid of cells: row 0 holds the series names, column 0 the row names.
 * Reads what people type or paste there, picks a number format from the way they
 * wrote it, and writes the numbers back out in the slide's language.
 */

import { readAmountColumns, thousandsIn, type Amount } from './amounts.ts';
import { chartFitsLimits, normalizeChartSpec, type ChartPointSpec, type ChartSeriesSpec, type ChartSpec } from './model.ts';
import { localeNumber } from './number-format.ts';

/** A place in the grid. */
export interface ChartCell {
  row: number;
  column: number;
}

type Grid = readonly (readonly string[])[];
type AmountColumn = readonly (Amount | null)[];

/** Drops the noise of binary arithmetic (`0.07 * 100`). */
const tidy = (value: number): number => Number(value.toPrecision(12));

const upTo = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

/** The columns of a grid from `from` on, each as tall as the grid. */
function columnsOf(rows: Grid, from: number, width: number): string[][] {
  return upTo(width - from).map((column) => rows.map((row) => row[from + column] ?? ''));
}

// Which format a series' numbers follow

const showsPercent = (labels: string | undefined): boolean => labels?.endsWith('percent') === true;

/** Whether a format multiplies by 100, as `0%` does and `0"%"` does not. */
function isShareFormat(format: string | undefined): boolean {
  return format !== undefined && format.replace(/"[^"]*"|\\./g, '').includes('%');
}

/** Whether a series is drawn against the axis on the right. */
export function usesRightAxis(chart: ChartSpec, series: ChartSeriesSpec): boolean {
  const hasSides = chart.kind === 'column' || chart.kind === 'line' || chart.kind === 'area';
  return hasSides && series.axis === 'right' && chart.series.some((one) => one.axis !== 'right');
}

/** Whether a series holds the bubble sizes of the one before it. */
function holdsSizes(chart: ChartSpec, index: number): boolean {
  return chart.kind === 'scatter' && index > 0 && chart.series[index]?.sizes === true;
}

interface FormatSource {
  code: string;
  /** Where the format is set; `labelsFormat` may be the series' own or the chart's. */
  key: 'labelsFormat' | 'format' | 'yFormat' | 'y2Format';
  owner: 'series' | 'chart';
}

const ownFormat = (series: ChartSeriesSpec): string | undefined =>
  showsPercent(series.labels) ? undefined : series.labelsFormat;

/** The format a series' numbers are shown and typed in. */
function formatSource(chart: ChartSpec, series: ChartSeriesSpec): FormatSource | undefined {
  const own = ownFormat(series);
  if (own !== undefined) return { code: own, key: 'labelsFormat', owner: 'series' };
  const keys: FormatSource['key'][] = showsPercent(chart.labels) || showsPercent(series.labels) ? [] : ['labelsFormat'];
  if (usesRightAxis(chart, series)) keys.push('y2Format');
  else keys.push('format', ...(chart.stack === 'percent' ? [] : (['yFormat'] as const)));
  for (const key of keys) {
    const code = chart[key];
    if (code !== undefined) return { code, key, owner: 'chart' };
  }
  return undefined;
}

/** The number format a series' values are shown in, or undefined when none is set. */
export function chartNumberFormat(chart: ChartSpec, series: ChartSeriesSpec): string | undefined {
  return formatSource(chart, series)?.code;
}

// From the way numbers are written to a format

const quoted = (words: string): string => (words === '' ? '' : `"${words.replaceAll('"', '')}"`);

function amountFormat(prefix: string, places: number, suffix: string, thousands = 0): string {
  const decimals = places > 0 ? `.${'0'.repeat(places)}` : '';
  return `${quoted(prefix)}#,##0${decimals}${','.repeat(thousands)}${quoted(suffix)}`;
}

const hasUnit = (amount: Amount): boolean => amount.prefix !== '' || amount.suffix !== '';
const mostPlaces = (amounts: readonly Amount[]): number => Math.max(0, ...amounts.map((amount) => amount.places));

/** The format that shows `amounts` as they were written, when they carry units that agree. */
function sharedFormat(amounts: readonly Amount[]): string | undefined {
  const lead = amounts.find(hasUnit);
  if (!lead) return undefined;
  const counted = amounts.filter((amount) => amount.value !== 0);
  if (amounts.some((amount) => hasUnit(amount) && amount.prefix !== lead.prefix)) return undefined;
  if (thousandsIn(lead.suffix) === 0 && !counted.every(hasUnit)) return undefined;
  if (counted.every((amount) => amount.suffix === lead.suffix)) return amountFormat(lead.prefix, mostPlaces(amounts), lead.suffix);
  if (amounts.some((amount) => amount.suffix !== '' && thousandsIn(amount.suffix) === 0)) return undefined;
  const largest = Math.max(...amounts.map((amount) => thousandsIn(amount.suffix)));
  return amountFormat(lead.prefix, Math.max(1, mostPlaces(amounts)), 'KMBT'[largest - 1]!, largest);
}

/** The thousands a format's own words already say: 2 for `0.0"M"`, 0 for `0.0,,"M"`, which divides instead. */
function thousandsInFormat(code: string): number {
  if (/0,+"/.test(code)) return 0;
  return thousandsIn(/"([^"]*)"$/.exec(code)?.[1] ?? '');
}

/** The number a chart keeps for an amount shown in `code`. A typed `5` in a `0%` column is 5%. */
function valueIn(amount: Amount, code = '', typed = false): number {
  if (isShareFormat(code) && (typed || amount.suffix.trim() === '%')) return tidy(amount.value / 100);
  const written = thousandsIn(amount.suffix);
  const shown = thousandsInFormat(code);
  return written === 0 || written === shown ? amount.value : tidy(amount.value * 1000 ** (written - shown));
}

const isAmount = (cell: Amount | null): cell is Amount => cell !== null;

/** Fills a chart's series with whole columns of amounts, setting formats where the chart has none. */
export function fillChart(chart: ChartSpec, columns: readonly AmountColumn[]): ChartSpec {
  const format = (right: boolean): string | undefined => {
    const unset = columns.filter((_, index) => {
      const series = chart.series[index]!;
      return usesRightAxis(chart, series) === right && !formatSource(chart, series);
    });
    return sharedFormat(unset.flat().filter(isAmount));
  };
  const filled: ChartSpec = { ...chart, format: chart.format ?? format(false), y2Format: chart.y2Format ?? format(true) };

  const series = columns.map((column, index): ChartSeriesSpec => {
    const one = chart.series[index]!;
    const amounts = column.filter(isAmount);
    const code = formatSource(filled, one)?.code;
    const givenByOthers = code !== formatSource(chart, one)?.code;
    const plain = !amounts.some(hasUnit) && amounts.some((amount) => amount.value !== 0);
    let own: string | undefined;
    if (givenByOthers && plain && !one.sizes) own = amountFormat('', mostPlaces(amounts), '');
    else if (code === undefined) own = sharedFormat(amounts);
    return {
      ...one,
      values: column.map((cell) => cell && valueIn(cell, code ?? own)),
      ...(own !== undefined && !showsPercent(one.labels) ? { labelsFormat: own } : {}),
    };
  });
  return normalizeChartSpec({ ...filled, series });
}

/** Replaces a chart's whole data with a grid; each series keeps its look. `null` when it is too large. */
export function applyCellsToChart(chart: ChartSpec, cells: Grid, locale?: string): ChartSpec | null {
  const [head = [], ...body] = cells;
  const width = Math.max(head.length, ...body.map((row) => row.length));
  if (!chartFitsLimits(body.length, width - 1)) return null;
  const columns = columnsOf(body, 1, width);
  return fillChart(
    {
      ...chart,
      corner: head[0],
      categories: body.map((row) => row[0] ?? ''),
      series: columns.map((_, index) => ({ ...chart.series[index], name: head[index + 1] ?? '', values: [] })),
    },
    readAmountColumns(columns, locale),
  );
}

/** One cell as a number, for data that comes without a table around it. */
export function parseChartNumber(raw: string): number | null {
  const amount = readAmountColumns([[raw]])[0]?.[0];
  return amount ? valueIn(amount) : null;
}

// The grid as text

const decimalPoint = (locale?: string): string => localeNumber(0.5, { minimumFractionDigits: 1 }, locale)[1]!;

/** The chart as a grid of text, its numbers in the decimal point of `locale` and names on one line. */
export function chartToCells(chart: ChartSpec, locale?: string): string[][] {
  const point = decimalPoint(locale);
  const oneLine = (name: string): string => name.replaceAll('\n', ' ');
  const write = chart.series.map((series) => {
    const share = isShareFormat(formatSource(chart, series)?.code);
    return (value: number | null | undefined): string => {
      if (value === null || value === undefined) return '';
      return (share ? `${tidy(value * 100)}%` : String(value)).replace('.', point);
    };
  });
  return [
    [chart.corner ?? '', ...chart.series.map((series) => oneLine(series.name))],
    ...chart.categories.map((name, row) => [
      oneLine(name),
      ...chart.series.map((series, index) => write[index]!(series.values[row])),
    ]),
  ];
}

// Typing and pasting

/** `code` showing at least `places` decimals. One that scales, has sections or optional decimals stays as it is. */
function withPlaces(code: string, places: number): string {
  const lastDigits = /0(\.0*)?(?=[^0.]*$)/.exec(code);
  if (!lastDigits || code.includes(';')) return code;
  const before = code.slice(0, lastDigits.index);
  const after = code.slice(lastDigits.index + lastDigits[0].length);
  const shown = (lastDigits[1] ?? '.').length - 1;
  if (places <= shown || before.includes('.') || after.includes(',') || after.includes('#')) return code;
  return `${before}0.${'0'.repeat(places)}${after}`;
}

/** The chart with empty names and values added until it reaches `rows` by `columns`. */
function grown(chart: ChartSpec, rows: number, columns: number): ChartSpec {
  const more = (have: number, want: number): number[] => upTo(Math.max(0, want - have));
  return {
    ...chart,
    categories: [...chart.categories, ...more(chart.categories.length, rows).map(() => '')],
    series: [
      ...chart.series.map((series) => ({ ...series, values: [...series.values] })),
      ...more(chart.series.length, columns).map((): ChartSeriesSpec => ({ name: '', values: [] })),
    ],
  };
}

/**
 * Writes a block of text into the grid with its first cell at `at`, adding the
 * rows and series it needs. A single cell that holds no number leaves the chart
 * as it is. `null` when the chart would be too large.
 */
export function typeIntoChart(chart: ChartSpec, at: ChartCell, block: Grid, locale?: string): ChartSpec | null {
  const width = Math.max(0, ...block.map((row) => row.length));
  const rows = Math.max(chart.categories.length, at.row + block.length - 1);
  const columns = Math.max(chart.series.length, at.column + width - 1);
  if (!chartFitsLimits(rows, columns)) return null;

  const isName = (row: number, column: number): boolean => at.row + row === 0 || at.column + column === 0;
  const amounts = readAmountColumns(
    columnsOf(block, 0, width).map((texts, column) => texts.map((text, row) => (isName(row, column) ? '' : text))),
    locale,
  );
  const only = block.length === 1 && width === 1 && !isName(0, 0);
  if (only && block[0]![0]!.trim() !== '' && !amounts[0]![0]) return chart;

  const next = grown(chart, rows, columns);
  const setNumber = (series: ChartSeriesSpec, row: number, amount: Amount | null): void => {
    const source = formatSource(next, series);
    series.values[row] = amount && valueIn(amount, source?.code, true);
    if (!amount || !source) return;
    const asWritten = tidy(isShareFormat(source.code) ? amount.value / 100 : amount.value);
    if (series.values[row] !== asWritten) return;
    const code = withPlaces(source.code, amount.places);
    if (source.owner === 'series') series.labelsFormat = code;
    else next[source.key] = code;
  };
  block.forEach((texts, down) =>
    texts.forEach((text, across) => {
      const row = at.row + down - 1;
      const series = next.series[at.column + across - 1];
      if (series && row >= 0) setNumber(series, row, amounts[across]![down]!);
      else if (series) series.name = text;
      else if (row >= 0) next.categories[row] = text;
      else next.corner = text;
    }),
  );
  return normalizeChartSpec(next);
}

const NO_DATA = new Set(['', 'n/a', 'na', '-', '\u2013', '\u2014']);
const holdsNumber = (text: string): boolean => readAmountColumns([[text]])[0]![0] !== null;
const isYear = (text: string): boolean => /^(19|20)\d\d$/.test(text.trim());

/** Whether cells read as names: some words among them, and no number. */
function areNames(cells: readonly string[]): boolean {
  return cells.some((text) => !NO_DATA.has(text.trim().toLowerCase())) && !cells.some(holdsNumber);
}

const isCount = (cells: readonly string[]): boolean =>
  cells.every((text, index) => Number(text) === Number(cells[0]) + index);

interface TableNames {
  /** The first row names the series. */
  series: boolean;
  /** The first column names the rows. */
  rows: boolean;
}

/** Tells which edges of a pasted table are names and which are already data. */
function namesIn(table: Grid, scatter: boolean): TableNames {
  const [head = [], ...body] = table;
  const wide = head.length > 1;
  const headings = head.slice(1);
  const series =
    body.length > 0 &&
    (areNames(wide ? headings : head) || (headings.length > 1 && headings.every(isYear)) || (wide && head[0]!.trim() === ''));
  const first = (series ? body : table).map((row) => row[0] ?? '');
  const labelled = areNames(first) || first.every(isYear);
  const underHeadings = series && (head.length === 2 || (first.length > 2 && isCount(first)));
  return { series, rows: wide && (scatter || labelled || underHeadings) };
}

/** A pasted table with the names it lacks: no headings, and rows counted from 1. */
export function tableAsCells(table: Grid, scatter = false): string[][] {
  const names = namesIn(table, scatter);
  const all = names.series ? table : [(table[0] ?? []).map(() => ''), ...table];
  return all.map((row, index) => (names.rows ? [...row] : [index === 0 ? '' : String(index), ...row]));
}

/** What a chart is measured and marked by, none of which fits other data. */
const DATA_OPTIONS = [
  'xMin', 'xMax', 'xStep',
  'yMin', 'yMax', 'yStep', 'yCross', 'yFormat',
  'y2Min', 'y2Max', 'y2Step', 'y2Format',
  'labelsFormat', 'format', 'groups',
] as const;

function withoutDataOptions(chart: ChartSpec): ChartSpec {
  const bare: ChartSpec = { ...chart };
  for (const key of DATA_OPTIONS) delete bare[key];
  bare.series = chart.series.map(({ points: _points, labelsFormat: _format, ...series }) => series);
  return bare;
}

/**
 * Pastes a table as wide as its first row at a grid cell. A table with headings
 * or row names pasted at the edge of the grid becomes the chart's data; anything
 * else fills the cells it covers. `null` when the chart would be too large.
 */
export function pasteIntoChart(chart: ChartSpec, at: ChartCell, table: Grid): ChartSpec | null {
  const width = table[0]?.length ?? 0;
  if (width === 0) return chart;
  const block = table.map((row) => row.slice(0, width));
  const scatter = chart.kind === 'scatter';
  const names = namesIn(block, scatter && (at.column === 0 || namesIn(block, false).series));

  const overRowNames = at.column === 0 && (at.row > 0 || width === 1) && !names.series;
  const overSeriesNames = at.row === 0 && (at.column > 0 || block.length === 1) && !names.rows;
  const outside = at.row > chart.categories.length || at.column > chart.series.length;
  if (overRowNames || overSeriesNames || outside || (!names.series && !names.rows)) return typeIntoChart(chart, at, block);

  const before = chartToCells(chart);
  const cells = tableAsCells(block, scatter).map((row, down) =>
    row.map((text, across) => {
      const missing = (down === 0 && !names.series) || (across === 0 && !names.rows);
      return (missing && before[down]?.[across]) || text;
    }),
  );
  return applyCellsToChart(withoutDataOptions(chart), cells);
}

// Rows and series

/** Entries kept by row number, after one row has gone. */
function withoutEntry<T>(entries: Readonly<Record<number, T>> | undefined, row: number): Record<number, T> {
  const kept: Record<number, T> = {};
  for (const [key, entry] of Object.entries(entries ?? {})) {
    const at = Number(key);
    if (at !== row) kept[at > row ? at - 1 : at] = entry;
  }
  return kept;
}

export function removeChartRow(chart: ChartSpec, row: number): ChartSpec {
  const others = <T>(list: readonly T[]): T[] => list.filter((_, index) => index !== row);
  const groups = { ...chart.groups };
  const orphan = groups[row];
  if (orphan !== undefined && groups[row + 1] === undefined) groups[row + 1] = orphan;
  return normalizeChartSpec({
    ...chart,
    categories: others(chart.categories),
    groups: withoutEntry(groups, row),
    series: chart.series.map((series) => ({
      ...series,
      values: others(series.values),
      points: withoutEntry<ChartPointSpec>(series.points, row),
    })),
  });
}

/** The format several series agree on, whatever their decimals: the longest of them. */
function agreedFormat(series: readonly ChartSeriesSpec[]): string | undefined {
  const codes = series.map(ownFormat);
  const [first] = codes;
  if (first === undefined) return undefined;
  const bare = (code: string | undefined): string | undefined => code?.replace(/\.0+/, '');
  if (!codes.every((code) => bare(code) === bare(first))) return undefined;
  return codes.reduce((longest, code) => (code!.length > longest!.length ? code : longest));
}

/** Removes a series, with the bubble sizes that belong to it. */
export function removeChartSeries(chart: ChartSpec, index: number): ChartSpec {
  const others = chart.series.filter((_, at) => at !== index && !(at === index + 1 && holdsSizes(chart, at)));
  const kept = others.length > 0 ? others : [{ name: '', values: [] }];
  const left = kept.filter((series) => !usesRightAxis(chart, series));
  if (left.length > 0) {
    return normalizeChartSpec({ ...chart, series: kept, format: chart.format ?? agreedFormat(left) });
  }
  return normalizeChartSpec({
    ...chart,
    series: kept.map(({ axis: _axis, ...series }) => series),
    format: chart.y2Format ?? agreedFormat(kept),
    yFormat: undefined,
    yCross: undefined,
    yTitle: chart.y2Title,
    yMin: chart.y2Min,
    yMax: chart.y2Max,
    yStep: chart.y2Step,
    yLabels: chart.y2Labels,
    yReverse: chart.y2Reverse,
    yLog: chart.y2Log,
  });
}

/** Whether a chart's rows and series can change places. */
export function canTransposeChart(chart: ChartSpec): boolean {
  return chartFitsLimits(chart.series.length, chart.categories.length);
}

/** Turns rows into series and series into rows; `null` when that makes too many series. */
export function transposeChart(chart: ChartSpec): ChartSpec | null {
  if (!canTransposeChart(chart)) return null;
  return normalizeChartSpec({
    ...chart,
    groups: undefined,
    categories: chart.series.map((series) => series.name),
    series: chart.categories.map((name, row) => ({ name, values: chart.series.map((series) => series.values[row] ?? null) })),
  });
}

// Labels that suit the data

/** Settings that were placed by hand around other data. */
const PLACED_PARTS = ['plot', 'xTitleAt', 'yTitleAt', 'y2TitleAt'] as const;
const PLACED_LEGEND = ['legendAt', 'legendOver'] as const;

/** The chart with its plot and axis titles where the drawing puts them, and its legend too unless that is kept. */
export function withPartsUnplaced(chart: ChartSpec, keepLegend = false): ChartSpec {
  const next = { ...chart };
  for (const key of keepLegend ? PLACED_PARTS : [...PLACED_PARTS, ...PLACED_LEGEND]) delete next[key];
  return next;
}

/** How many numbers a chart has room to print beside its bars. */
function labelRoom(chart: ChartSpec): number {
  const bars = chart.kind === 'bar' || chart.kind === 'column';
  if (!bars || chart.series.some((series) => series.kind !== undefined && series.kind !== chart.kind)) return 0;
  const sideBySide = chart.kind === 'column' && chart.stack === undefined && chart.series.length > 1;
  return sideBySide ? 8 : 16;
}

/**
 * The chart labelled for the amount of data it holds: shares on a pie or a ring,
 * numbers in place of the value axis on a few bars, the axis alone on the rest.
 */
export function withAutoLabels(chart: ChartSpec): ChartSpec {
  const next: ChartSpec = { ...withPartsUnplaced(chart), legend: undefined };
  const hadShares = showsPercent(chart.labels);
  if (chart.kind === 'pie' || chart.kind === 'doughnut') {
    next.labels = chart.kind === 'pie' ? 'name percent' : 'percent';
    if (!hadShares) next.format = chart.format ?? chart.labelsFormat;
    return next;
  }
  const printed = chart.categories.length * chart.series.length <= labelRoom(chart);
  next.labels = printed ? 'value' : undefined;
  next.yLabels = printed ? false : undefined;
  next.yGrid = printed ? false : undefined;
  if (hadShares && isShareFormat(chart.labelsFormat)) next.labelsFormat = undefined;
  return next;
}
