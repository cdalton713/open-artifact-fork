/** `<x-chart>` as markup: its attributes, the `<table>` of its data, and what is wrong with them. */

import { attributeValue, elementChildren, escapeAttribute, escapeText, walkElements, type HtmlElement, type HtmlNode } from '@openartifactsai/dc/html';
import { LIMITS } from '../limits.ts';
import { cutText, oneLine } from '../text.ts';
import { readAmountColumns } from './amounts.ts';
import { cellWords, nameLines, numberWords, rawWords } from './cell-words.ts';
import { fillChart, parseChartNumber } from './cells.ts';
import {
  CHART_KINDS,
  CHART_OPTION_PARSERS,
  CHART_SERIES_PARSERS,
  chartFitsLimits,
  normalizeChartColor,
  parseChartOptionAttrs,
  parseChartPointAttrs,
  parseChartSeriesAttrs,
  serializeChartOptionAttrs,
  serializeChartPointAttrs,
  serializeChartSeriesAttrs,
  setChartDisplayKind,
  toKebab,
  type ChartDisplayKind,
  type ChartSeriesSpec,
  type ChartSpec,
} from './model.ts';

export interface ChartProblem {
  /** `unsupported` marks something left out of a chart that is otherwise as written. */
  level: 'error' | 'unsupported';
  message: string;
  /** The cell or heading it is about, when it is not the whole chart. */
  at?: HtmlElement;
}

export interface ChartReading {
  /** Absent when the markup holds nothing to draw. */
  chart?: ChartSpec;
  /** What the chart adds to the cells of its slide; none when it is too large. */
  cells: number;
  problems: ChartProblem[];
}

const TOO_LARGE = `a chart holds about ${LIMITS.chartKb} KB of data, in 200 series at most \u2014 split it`;
const NO_TABLE = '<x-chart> holds a <table> of its data: a row of headings, then a row for each name and its numbers';
const NOT_PLAIN = '<x-chart> holds one <table> of plain cells \u2014 put notes beside it, and merge no cells';
const BAD_PACKED_ROWS = '<x-chart> data-rows holds name|number rows with ; between them, and \\ before a | or ; in a name';
const NO_HEADINGS = '<x-chart> needs a first row of <th> headings, one for each column, the names column included';

function quoted(value: string): string {
  const words = oneLine(value);
  return `"${words.length > 40 ? `${cutText(words, 39)}\u2026` : words}"`;
}

// Rows written as text

/** `name|1|2; name|3|4`, with `\` before a `|`, `;` or `\` that belongs to a name. */
function splitRows(text: string): string[][] {
  const rows: string[][] = [['']];
  for (let at = 0; at < text.length; at++) {
    const row = rows.at(-1)!;
    const char = text[at]!;
    if (char === '|') row.push('');
    else if (char === ';') rows.push(['']);
    else if (char === '\\' && at + 1 < text.length) row[row.length - 1] += text[++at]!;
    else row[row.length - 1] += char;
  }
  return rows.map((row) => row.map((cell) => cell.trim())).filter((row) => row.length > 1 || row[0] !== '');
}

/** The rows of a `data-rows` text, or of the flat JSON list `[columns, cell, cell, …]`. */
export function readPackedRows(text: string): string[][] {
  if (!text.trimStart().startsWith('[')) return splitRows(text);
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return splitRows(text);
  }
  if (!Array.isArray(list)) return splitRows(text);
  const [columns, ...cells]: unknown[] = list;
  if (typeof columns !== 'number' || !Number.isInteger(columns) || columns < 2) return [];
  return Array.from({ length: Math.floor(cells.length / columns) }, (_, row) =>
    cells.slice(row * columns, (row + 1) * columns).map((cell) => String(cell ?? '')),
  );
}

function packRow(chart: ChartSpec, row: number): string {
  const name = chart.categories[row]!.replace(/[|;\\]/g, '\\$&');
  return [name, ...chart.series.map((series) => series.values[row] ?? '')].join('|');
}

/** Which rows of a chart are written as text: in a large chart, those that hold only a name and numbers. */
function packedRows(chart: ChartSpec): boolean[] {
  const large = chart.categories.length * chart.series.length > 300;
  return chart.categories.map(
    (name, row) => large && !name.includes('\n') && chart.groups?.[row] === undefined && chart.series.every((series) => !series.points?.[row]),
  );
}

/** The cells a chart adds to its slide. */
export function chartCellCount(chart: ChartSpec): number {
  const packed = packedRows(chart);
  const lines = packed.filter((yes, row) => !yes || !packed[row - 1]).length;
  const width = chart.series.length + 1;
  return (1 + lines) * (width + 1) + Math.ceil((packed.filter(Boolean).length * width) / 10);
}

const markupBytes = (chart: ChartSpec): number => new TextEncoder().encode(writeChartTable(chart)).length;

/**
 * Whether an edit leaves a chart that can be saved on a slide with `room` for
 * more cells. A chart that is over a limit already may stay so, but not grow.
 */
export function chartEditFits(before: ChartSpec, after: ChartSpec, room: number): boolean {
  if (chartCellCount(after) > chartCellCount(before) + Math.max(0, room)) return false;
  const bytes = markupBytes(after);
  return bytes <= LIMITS.slideBodyBytes || bytes <= markupBytes(before);
}

// Reading

interface Cell {
  el: HtmlElement;
  /** The cell's text when it is one of several written in `el`. */
  packed?: string;
}

const isCell = (el: HtmlElement): boolean => el.tag === 'td' || el.tag === 'th';
const nameIn = (cell: Cell): string => cell.packed ?? nameLines(cell.el);
const numberIn = (cell: Cell | undefined): string => (cell ? (cell.packed ?? numberWords(cell.el)) : '');

const TABLE_PARTS = new Set(['table', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr']);

/** Whether a chart holds anything beside its rows, or a merged cell. */
function holdsMore(nodes: readonly HtmlNode[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'text') return node.value.trim() !== '';
    if (node.type !== 'element' || node.tag === 'caption') return false;
    if (!isCell(node)) return !TABLE_PARTS.has(node.tag) || holdsMore(node.children);
    const spans = attributeValue(node, 'colspan') !== undefined || attributeValue(node, 'rowspan') !== undefined;
    return spans && attributeValue(node, 'data-rows') === undefined;
  });
}

interface Table {
  title: string;
  head: Cell[];
  body: Cell[][];
  /** Some row written as text holds no more than a name. */
  hasBareName: boolean;
}

function partsOf(el: HtmlElement, tag: string): HtmlElement[] {
  const parts: HtmlElement[] = [];
  walkElements(el.children, (part) => {
    if (part.tag === tag) parts.push(part);
  });
  return parts;
}

const readsAsNumber = (cell: Cell): boolean => parseChartNumber(numberIn(cell)) !== null;
const areHeadings = ([, ...cells]: readonly Cell[]): boolean => cells.some((cell) => numberIn(cell) !== '') && !cells.some(readsAsNumber);

function readTable(el: HtmlElement, outer: string | undefined): Table {
  const rows: Cell[][] = [];
  const unpack = (text: string, from: HtmlElement): void => {
    for (const row of readPackedRows(text)) rows.push(row.map((packed) => ({ el: from, packed })));
  };
  for (const line of partsOf(el, 'tr')) {
    const cells = elementChildren(line).filter(isCell);
    const [only] = cells;
    if (only && cells.length === 1 && attributeValue(only, 'data-rows') !== undefined) unpack(rawWords(only), only);
    else if (only) rows.push(cells.map((cell) => ({ el: cell })));
  }

  const attribute = partsOf(el, 'table').map((table) => attributeValue(table, 'data-rows')).find(Boolean) ?? outer;
  if (attribute) {
    const hasHeadings = rows.length > 0;
    unpack(attribute, el);
    const first = rows[0] ?? [];
    if (!hasHeadings && !areHeadings(first)) rows.unshift(first.map((_, column) => ({ el, packed: column === 0 ? '' : `Series ${column}` })));
  }
  const [head = [], ...body] = rows;
  return {
    title: partsOf(el, 'caption').map(nameLines).find(Boolean) ?? '',
    head,
    body: body.map((row) => (row[0]?.packed === undefined ? row : row.slice(0, head.length + 1))),
    hasBareName: body.some((row) => row[0]?.packed !== undefined && row.length < 2),
  };
}

/** What a heading says about its series that the chart cannot take. */
function headingProblems(heading: HtmlElement): ChartProblem[] {
  const taken = ['data-color', ...Object.keys(CHART_SERIES_PARSERS).map((key) => `data-${toKebab(key)}`)];
  return heading.attrs.flatMap(({ name: raw, value }) => {
    const name = raw.toLowerCase();
    if (['style', 'class', 'scope'].includes(name)) return [];
    const said = `<x-chart> heading ${name}=${quoted(value ?? '')} is dropped`;
    if (!taken.includes(name)) return [{ level: 'unsupported', message: `${said} \u2014 a series takes ${taken.join(', ')}`, at: heading }];
    const read = name === 'data-color' ? normalizeChartColor(value) : parseChartSeriesAttrs((one) => (one === name ? (value ?? '') : undefined));
    return read && Object.keys(read).length > 0 ? [] : [{ level: 'unsupported', message: `${said}: not a value it takes`, at: heading }];
  });
}

function readSeries({ el, packed }: Cell): Partial<ChartSeriesSpec> {
  if (packed !== undefined) return {};
  const color = normalizeChartColor(attributeValue(el, 'data-color'));
  return { ...parseChartSeriesAttrs((name) => attributeValue(el, name)), ...(color ? { color } : {}) };
}

/** The colors and other settings of single points, kept by row. */
function readPoints(body: readonly Cell[][], column: number): ChartSeriesSpec['points'] {
  const points: NonNullable<ChartSeriesSpec['points']> = {};
  body.forEach((row, index) => {
    const cell = row[column];
    if (!cell || cell.packed !== undefined || cell.el.attrs.length === 0) return;
    const color = normalizeChartColor(attributeValue(cell.el, 'data-color'));
    const point = { ...parseChartPointAttrs((name) => attributeValue(cell.el, name)), ...(color ? { color } : {}) };
    if (Object.keys(point).length > 0) points[index] = point;
  });
  return Object.keys(points).length > 0 ? points : undefined;
}

/** Reads an `<x-chart>`: its chart, and everything about it that needs the author's attention. */
export function readChartElement(el: HtmlElement, attrs: ReadonlyMap<string, string | null>): ChartReading {
  const table = readTable(el, attrs.get('data-rows') ?? undefined);
  const { head, body } = table;
  const nothing = (message: string): ChartReading => ({ cells: 0, problems: [{ level: 'error', message }] });
  if (head.length < 2 || body.length === 0) return nothing(NO_TABLE);
  if (!chartFitsLimits(body.length, head.length - 1)) return nothing(TOO_LARGE);

  const problems: ChartProblem[] = [];
  if (holdsMore(el.children)) problems.push({ level: 'error', message: NOT_PLAIN });
  if (table.hasBareName) problems.push({ level: 'error', message: BAD_PACKED_ROWS });
  const isDatum = ({ el: cell, packed }: Cell): boolean => cell.tag !== 'th' && parseChartNumber(packed ?? cellWords(cell)) !== null;
  if (body.some((row) => row.length > head.length) || head.slice(1).every(isDatum)) problems.push({ level: 'error', message: NO_HEADINGS });

  const kind = (attrs.get('kind') ?? '').trim().toLowerCase();
  const base = CHART_KINDS.find((one) => one === kind) ?? (kind === 'bubble' ? 'scatter' : 'column');
  const texts = head.slice(1).map((_, index) => body.map((row) => numberIn(row[index + 1])));
  const amounts = readAmountColumns(texts);
  body.forEach((row, down) =>
    row.slice(1).forEach((cell, across) => {
      if (numberIn(cell) === '' || (amounts[across] ? amounts[across][down] : readsAsNumber(cell))) return;
      const message = `<x-chart> cell ${quoted(cell.packed ?? cellWords(cell.el))} is not a number \u2014 write a number or leave it empty`;
      problems.push({ level: 'unsupported', message, at: cell.el });
    }),
  );
  const groups = body.map(([name]) => (name?.packed === undefined ? attributeValue(name!.el, 'data-group') : undefined));
  const plain: ChartSpec = {
    ...parseChartOptionAttrs((name) => attrs.get(name) ?? (attrs.has(name) ? '' : undefined)),
    kind: base,
    title: table.title || (attrs.get('title') ?? undefined),
    corner: nameIn(head[0]!),
    categories: body.map(([name]) => (base === 'scatter' ? numberIn(name) : nameIn(name!))),
    groups: Object.fromEntries(groups.flatMap((group, row) => (group ? [[row, group]] : []))),
    series: head.slice(1).map((cell, index) => ({ ...readSeries(cell), name: nameIn(cell), points: readPoints(body, index + 1), values: [] })),
  };
  const settled = readShorthand(plain, kind, attrs);
  problems.push(...settled.problems);
  for (const { el: heading, packed } of head) if (packed === undefined) problems.push(...headingProblems(heading));

  const chart = fillChart(settled.chart, amounts);
  const cells = chartCellCount(chart);
  if (markupBytes(chart) <= LIMITS.slideBodyBytes && cells <= LIMITS.slideCells) return { chart, cells, problems };
  return { chart, cells: 0, problems: [...problems, { level: 'error', message: TOO_LARGE }] };
}

// Attributes that stand for several settings

const KINDS: readonly ChartDisplayKind[] = [...CHART_KINDS, 'combo', 'radar', 'waterfall', 'funnel', 'bubble'];

type Shorthand = (chart: ChartSpec, value: string) => ChartSpec | undefined;

const switched = (value: string): boolean | undefined => (/^(?:on|true|)$/i.test(value) ? true : /^(?:off|false)$/i.test(value) ? false : undefined);

const eachSeries = (chart: ChartSpec, set: (series: ChartSeriesSpec, index: number) => Partial<ChartSeriesSpec>): ChartSpec => ({
  ...chart,
  series: chart.series.map((series, index) => ({ ...set(series, index), ...series })),
});

/** `smooth="on"`: a setting for every series that does not have its own. */
const forEverySeries = (set: (on: boolean) => Partial<ChartSeriesSpec>): Shorthand => (chart, value) => {
  const on = switched(value);
  return on === undefined ? undefined : eachSeries(chart, () => set(on));
};

/** `right-series="Margin, 3"`: series picked by name or by number, from 1. */
const forPickedSeries = (set: Partial<ChartSeriesSpec>): Shorthand => (chart, value) => {
  const names = chart.series.map((series) => oneLine(series.name).toLowerCase());
  const picked = value.split(',').map((one) => {
    const byName = names.indexOf(oneLine(one).toLowerCase());
    return byName >= 0 ? byName : /^\s*\d+\s*$/.test(one) ? Number(one) - 1 : -1;
  });
  if (!picked.every((index) => chart.series[index])) return undefined;
  return eachSeries(chart, (_, index) => (picked.includes(index) ? set : {}));
};

/** `axis-y="Revenue"` titles an axis; `on` and `off` show and hide its labels. */
const forAxis = (titled: (title: string) => Partial<ChartSpec>, labelled: (on: boolean) => Partial<ChartSpec>): Shorthand => (chart, value) => {
  const on = switched(value);
  return { ...(on === undefined ? titled(value) : labelled(on)), ...chart };
};

const SHORTHAND: Readonly<Record<string, Shorthand>> = {
  stacked: (chart, value) => {
    const stack = value === 'percent' ? 'percent' : value === 'stacked' || switched(value) ? 'stacked' : undefined;
    if (!stack) return switched(value) === false ? chart : undefined;
    return { stack, ...chart };
  },
  smooth: forEverySeries((smooth) => ({ smooth })),
  markers: forEverySeries((markers) => ({ markers })),
  grid: (chart, value) => {
    const on = switched(value);
    return on === undefined ? undefined : { yGrid: on, ...(on ? {} : { xGrid: false }), ...chart };
  },
  colors: (chart, value) => {
    const colors = value.split(/[\s,]+/).filter(Boolean).map(normalizeChartColor);
    if (colors.length === 0 || colors.includes(undefined)) return undefined;
    if (chart.kind !== 'pie' && chart.kind !== 'doughnut') return eachSeries(chart, (_, index) => (colors[index] ? { color: colors[index] } : {}));
    const slices = Object.fromEntries(chart.categories.flatMap((_, row) => (colors[row] ? [[row, { color: colors[row], ...chart.series[0]!.points?.[row] }]] : [])));
    return { ...chart, series: chart.series.map((series, index) => (index === 0 ? { ...series, points: { ...series.points, ...slices } } : series)) };
  },
  'axis-x': forAxis((xTitle) => ({ xTitle }), (xLabels) => ({ xLabels })),
  'axis-y': forAxis((yTitle) => ({ yTitle }), (yLabels) => ({ yLabels })),
  'axis-y2': forAxis((y2Title) => ({ y2Title }), (y2Labels) => ({ y2Labels })),
  'right-series': forPickedSeries({ axis: 'right' }),
  'line-series': forPickedSeries({ kind: 'line' }),
};

/** Attributes a chart is read from and never written with: a changed chart is written without them. */
export const CHART_INPUT_ATTRIBUTES: readonly string[] = [...Object.keys(SHORTHAND), 'title', 'data-rows'];

const OPTION_NAMES: ReadonlySet<string> = new Set(Object.keys(CHART_OPTION_PARSERS).map(toKebab));

/** Every attribute that belongs to the chart rather than to its place on the slide. */
export const CHART_ATTRIBUTES: readonly string[] = [...CHART_INPUT_ATTRIBUTES, 'kind', 'alt', ...OPTION_NAMES];

function readShorthand(plain: ChartSpec, kind: string, attrs: ReadonlyMap<string, string | null>): { chart: ChartSpec; problems: ChartProblem[] } {
  const problems: ChartProblem[] = [];
  let chart = plain;
  if (!KINDS.some((one) => one === kind)) {
    problems.push({ level: 'unsupported', message: `<x-chart kind=${quoted(attrs.get('kind') ?? '')}> \u2014 one of ${KINDS.join(', ')}; drawn as column` });
  }
  const dropped = (name: string, value: string): void => {
    problems.push({ level: 'unsupported', message: `<x-chart> ${name}=${quoted(value)} is not a value it takes \u2014 dropped` });
  };
  for (const [name, raw] of attrs) {
    const value = raw ?? '';
    const read = SHORTHAND[name];
    if (read) {
      const next = read(chart, value.trim());
      if (next) chart = next;
      else dropped(name, value);
    } else if (OPTION_NAMES.has(name) && Object.keys(parseChartOptionAttrs((one) => (one === name ? value : undefined))).length === 0) dropped(name, value);
  }
  return { chart: asDisplayKind(chart, kind), problems };
}

/** Gives a chart the settings its written kind stands for, unless the author wrote them out. */
function asDisplayKind(chart: ChartSpec, kind: string): ChartSpec {
  if (kind === 'waterfall') return { waterfall: 'joined', ...chart };
  if (kind === 'funnel') return { funnel: true, ...chart, kind: 'bar' };
  if (kind === 'radar') return { radar: 'lines', ...chart, kind: 'line' };
  if (kind === 'combo' && !chart.series.some((series) => series.kind)) return setChartDisplayKind(chart, 'combo');
  if (kind === 'bubble' && !chart.series.some((series) => series.sizes)) return setChartDisplayKind(chart, 'bubble');
  return chart;
}

// Writing

/** The attributes of an `<x-chart>` that hold its settings. */
export function writeChartAttrs(chart: ChartSpec): Array<[string, string]> {
  return [['kind', chart.kind], ...serializeChartOptionAttrs(chart)];
}

function writeCell(tag: 'td' | 'th', words: string, attrs: ReadonlyArray<readonly [string, string | undefined]>): string {
  const written = attrs.map(([name, value]) => (value === undefined ? '' : ` ${name}="${escapeAttribute(value)}"`));
  return `<${tag}${written.join('')}>${escapeText(words).replaceAll('\n', '<br>')}</${tag}>`;
}

/** The `<table>` inside an `<x-chart>`. Long runs of plain rows are written as text in one cell. */
export function writeChartTable(chart: ChartSpec): string {
  const packed = packedRows(chart);
  const headings = chart.series.map((series) => writeCell('th', series.name, [['data-color', series.color], ...serializeChartSeriesAttrs(series)]));
  const lines = [`${writeCell('th', chart.corner ?? '', [])}${headings.join('')}`];
  for (let row = 0; row < packed.length; row++) {
    if (packed[row]) {
      const from = row;
      while (packed[row + 1]) row++;
      const run = chart.categories.slice(from, row + 1).map((_, index) => packRow(chart, from + index));
      lines.push(`<td colspan="${chart.series.length + 1}" data-rows>${escapeText(run.join(';\n'))}</td>`);
      continue;
    }
    const cells = chart.series.map((series) => {
      const point = series.points?.[row];
      return writeCell('td', String(series.values[row] ?? ''), [['data-color', point?.color], ...serializeChartPointAttrs(point)]);
    });
    lines.push(`${writeCell('td', chart.categories[row]!, [['data-group', chart.groups?.[row]]])}${cells.join('')}`);
  }
  const caption = chart.title ? `<caption>${escapeText(chart.title).replaceAll('\n', '<br>')}</caption>` : '';
  return `<table>${caption}${lines.map((line) => `<tr>${line}</tr>`).join('')}</table>`;
}
