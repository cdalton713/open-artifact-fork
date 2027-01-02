/**
 * Native OOXML chart (`ppt/charts/chartN.xml`) and embedded spreadsheet
 * (`ppt/embeddings/chartN.xlsx`) generator for `<x-chart>` elements.
 */

import { packZip } from '@openartifactsai/wasm-export';
import {
  asksChartShare,
  axisNumberFormat,
  DEFAULT_CHART_GAP,
  DEFAULT_CHART_HOLE,
  chartBubbleSizes,
  chartDrawsLine,
  chartDrawsMarkers,
  chartDrawsTrend,
  chartHasTable,
  chartIsFunnel,
  chartIsRadar,
  chartIsRound,
  chartIsWaterfall,
  chartLabelFormat,
  chartLabelPlace,
  chartLabelWords,
  chartLegendPlace,
  chartLineWidth,
  chartListsSeries,
  chartMarkerSize,
  chartNumberFormat,
  chartRowDays,
  chartTouchesEdges,
  chartValueColor,
  chartValueError,
  scatterPositions,
  seriesColor,
  spansMonths,
  standsOut,
  type ChartKind,
  type ChartLabelPlace,
  type ChartSeriesSpec,
  type ChartSpec,
  type ChartValueLabel,
} from '@openartifactsai/slides-core';
import { chartInk, esc, placeAt, plain, type ChartInk, type FadedFill, type LineStyle, type WordStyle } from './chart-ink.ts';
import { barsOverlap, chartColumns, columnGroups, funnelWidth, planChart, type ChartColumn, type ChartPlan, type ChartShown } from './chart-plan.ts';

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
/** The day number of 1970-01-01 in a sheet. */
const FIRST_DAY = 25_569;

type Part = string | false | undefined;

/** An element around those of its parts that are there. */
const node = (tag: string, ...parts: Part[]): string => `<c:${tag}>${parts.filter(Boolean).join('')}</c:${tag}>`;
/** An element that only names a setting. */
const set = (tag: string, value: string | number | boolean): string =>
  `<c:${tag} val="${typeof value === 'number' ? plain(value) : typeof value === 'boolean' ? Number(value) : value}"/>`;

function colLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const points = (values: readonly string[]): string => values.map((v, i) => (v === '' ? '' : `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`)).join('');

function strCacheXml(values: readonly string[]): string {
  return `<c:strCache><c:ptCount val="${values.length}"/>${points(values)}</c:strCache>`;
}

const digits = (values: ReadonlyArray<number | null>): string[] => values.map((value) => (value === null || !Number.isFinite(value) ? '' : String(value)));

/** The number format of values that name none: thousands apart where all are whole. */
const usualFormat = (values: ReadonlyArray<number | null>): string =>
  values.every((value) => value === null || Number.isInteger(value)) ? '#,##0' : 'General';

function numCacheXml(values: ReadonlyArray<number | null>, format: string): string {
  return `<c:numCache><c:formatCode>${esc(format)}</c:formatCode><c:ptCount val="${values.length}"/>${points(digits(values))}</c:numCache>`;
}

/** One chart on its way into a file: its plan, and what writes its colours and words. */
interface Draft extends ChartPlan {
  ink: ChartInk;
}

type Family = 'bar' | 'line' | 'area' | 'pie' | 'scatter' | 'bubble' | 'radar';
type Words = Omit<WordStyle, 'size'> & { size?: number };

const inkOf = (draft: Draft, { size = draft.look.size, ...rest }: Words): WordStyle => ({ size, ...rest });
const quiet = (draft: Draft, own: { size?: number; color?: string; bold?: boolean } = {}): WordStyle => ({
  size: own.size ?? draft.look.size,
  color: own.color ?? draft.tones.quiet,
  bold: own.bold ?? draft.look.bold,
});

function familyOf(chart: ChartSpec, kind: ChartKind): Family {
  if (chartIsRadar(chart)) return 'radar';
  if (kind === 'column' || kind === 'bar') return 'bar';
  if (kind === 'pie' || kind === 'doughnut') return 'pie';
  if (kind === 'scatter') return chart.series.some((_, series) => chartBubbleSizes(chart, series)) ? 'bubble' : 'scatter';
  return kind;
}

/* ------------------------------ the sheet ------------------------------ */

const hasRuns = (chart: ChartSpec): boolean => chart.kind !== 'scatter' && Object.keys(chart.groups ?? {}).length > 0;
/** Letter of a column of values: they follow the names of the rows, and those the names over runs of rows. */
const letterOf = (chart: ChartSpec, place: number): string => colLetter(place + (hasRuns(chart) ? 2 : 1));

function dataRef(draft: Draft, place: number, values: ReadonlyArray<number | null>, format = usualFormat(values)): string {
  const letter = letterOf(draft.chart, place);
  return node('numRef', `<c:f>Sheet1!$${letter}$2:$${letter}$${values.length + 1}</c:f>`, numCacheXml(values, format));
}

/** What the rows are called: numbers along a scatter chart, days along a time axis, else words. */
function rowHeads(chart: ChartSpec): { numbers: number[]; format: string } | { words: string[] } {
  if (chart.kind === 'scatter') return { numbers: scatterPositions(chart), format: 'General' };
  const days = chartRowDays(chart);
  if (days) return { numbers: days.map((day) => day + FIRST_DAY), format: chart.xFormat ?? 'd mmm' };
  return { words: chart.categories };
}

function rowHeadsXml({ chart }: Draft): string {
  const heads = rowHeads(chart);
  const last = chart.categories.length + 1;
  const letter = hasRuns(chart) ? 'B' : 'A';
  if ('numbers' in heads) return node('numRef', `<c:f>Sheet1!$${letter}$2:$${letter}$${last}</c:f>`, numCacheXml(heads.numbers, heads.format));
  if (!hasRuns(chart)) return node('strRef', `<c:f>Sheet1!$A$2:$A$${last}</c:f>`, strCacheXml(heads.words));
  const runs = chart.categories.map((_, row) => chart.groups?.[row] ?? '');
  return node(
    'multiLvlStrRef',
    `<c:f>Sheet1!$A$2:$B$${last}</c:f>`,
    node('multiLvlStrCache', set('ptCount', chart.categories.length), node('lvl', points(heads.words)), node('lvl', points(runs))),
  );
}

/* ------------------------------ value labels ------------------------------ */

const PLACES: Record<Family, Partial<Record<ChartLabelPlace, string>>> = {
  bar: { outside: 'outEnd', center: 'ctr', inside: 'inEnd', below: 'inBase' },
  line: { outside: 't', center: 'ctr', inside: 'b', below: 'b', left: 'l', right: 'r' },
  scatter: { outside: 't', center: 'ctr', inside: 'b', below: 'b', left: 'l', right: 'r' },
  bubble: { outside: 't', center: 'ctr', inside: 'b', below: 'b', left: 'l', right: 'r' },
  pie: { outside: 'outEnd', center: 'ctr', inside: 'inEnd', below: 'ctr', fit: 'bestFit' },
  area: {},
  radar: {},
};

/** Height of a line of a label with a width of its own, in its text size. */
const LINE_ROOM = 1.4;

interface Shows {
  value?: boolean;
  row?: boolean;
  series?: boolean;
  share?: boolean;
}

interface LabelForm {
  words: WordStyle;
  back?: string;
  edge?: string;
  place?: string;
  shows: Shows;
}

const CHART_2012 = 'uri="{CE6537A1-D6FC-4f65-9D91-7224C49458BB}" xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"';
const laterProgram = (content: string): string => `<c:extLst><c:ext ${CHART_2012}>${content}</c:ext></c:extLst>`;

function labelForm(draft: Draft, format: string, { words, back, edge, place, shows }: LabelForm): string {
  const { chart, ink, hair } = draft;
  const join = chart.labelsJoin;
  return [
    `<c:numFmt formatCode="${esc(format)}" sourceLinked="0"/>`,
    ink.area(back, edge === undefined ? undefined : { color: edge, width: hair }),
    ink.style(words, chart.labelsUpright ? -90 : undefined),
    place && set('dLblPos', place),
    set('showLegendKey', false),
    set('showVal', shows.value === true),
    set('showCatName', shows.row === true),
    set('showSerName', shows.series === true),
    set('showPercent', shows.share === true),
    set('showBubbleSize', false),
    `<c:separator>${join === undefined ? '\n' : join === 'space' ? ' ' : `${join} `}</c:separator>`,
  ]
    .filter(Boolean)
    .join('');
}

const sumFormat = (chart: ChartSpec): string | undefined => chart.format ?? chart.yFormat;

/** The numbers over stacks, on a line nobody sees. */
function totalLabels(draft: Draft, column: ChartColumn): string {
  const { chart, look } = draft;
  const format = (asksChartShare(chart.labels) ? undefined : chart.labelsFormat) ?? sumFormat(chart) ?? usualFormat(column.values);
  const words = inkOf(draft, { size: chart.labelsSize, bold: chart.labelsBold ?? (look.bold || chart.align !== 'center'), color: look.ink });
  return node('dLbls', labelForm(draft, format, { words, place: column.kind === 'bar' ? 'inBase' : 't', shows: { value: true } }));
}

function labelsXml(draft: Draft, column: ChartColumn, family: Family): Part {
  const { chart, look, lang, layout, columns, ink } = draft;
  if (column.use === 'totals') return totalLabels(draft, column);
  if (column.series === undefined || column.use === 'rest') return undefined;
  const index = column.series;
  const series = chart.series[index]!;
  if (column.use === 'values' && columns.some((other) => other.use === 'captions' && other.series === index)) return undefined;

  const mode = series.labels ?? chart.labels ?? 'none';
  const round = chartIsRound(chart);
  /** Shares and the changes of a waterfall are not what the sheet holds, so they are written out. */
  const spelled = (asksChartShare(mode) && !round) || chartIsWaterfall(chart);
  const shows: Shows = spelled
    ? { value: true }
    : {
        value: mode.endsWith('value'),
        share: asksChartShare(mode),
        ...(mode.startsWith('name') && (round || chart.kind === 'scatter' ? { row: true } : { series: true })),
      };
  const drawn = new Map(layout.labels.filter((label) => label.series === index).map((label) => [label.row, label] as const));
  const ending = chartLegendPlace(chart) === 'end' ? series.values.findLastIndex((value) => value !== null) : -1;
  if (mode === 'none' && drawn.size === 0 && ending < 0) return undefined;

  const placeOf = (row?: number): string | undefined => {
    if (chart.kind === 'doughnut') return undefined;
    if (column.use === 'captions') return 't';
    const place = PLACES[family][chartLabelPlace(chart, series, row)];
    return column.stacked && place === 'outEnd' ? 'ctr' : place;
  };
  const bold = chart.labelsBold ?? (look.bold || chart.align !== 'center');
  const usual: LabelForm = {
    words: inkOf(draft, { size: chart.labelsSize, bold, color: [...drawn.values()][0]?.color ?? series.labelsColor ?? chart.labelsColor ?? look.ink }),
    back: series.labelsBackColor ?? chart.labelsBackColor,
    edge: series.labelsEdgeColor ?? chart.labelsEdgeColor,
    place: placeOf(),
    shows,
  };
  const format = (spelled ? chartNumberFormat(chart, series) : chartLabelFormat(chart, series)) ?? usualFormat(series.values);
  const written = (row: number): boolean => spelled || Boolean(series.points?.[row]?.label);

  const own = series.values.flatMap((value, row): string[] => {
    if (value === null || row >= chart.categories.length) return [];
    if (row === ending) return [endLabel(draft, index, row, usual, format)];
    const label = drawn.get(row);
    if (!label) return mode === 'none' ? [] : [node('dLbl', set('idx', row), set('delete', true))];
    const point = series.points?.[row];
    const form: LabelForm = {
      ...usual,
      words: { size: point?.labelSize ?? usual.words.size, bold: point?.labelBold ?? bold, color: label.color },
      back: point?.labelBackColor ?? usual.back,
      place: placeOf(row),
      shows: mode === 'none' || written(row) ? { value: true } : shows,
    };
    const moved = movedTo(draft, column, label, form.place);
    if (moved?.aside) form.place = 'ctr';
    const room = point?.labelRoom;
    const same = JSON.stringify(form) === JSON.stringify(usual);
    if (same && !written(row) && !moved && room === undefined) return [];
    const words = written(row) && ink.text(chartLabelWords(chart, index, row, lang) ?? label.lines, form.words, { turn: chart.labelsUpright ? -90 : undefined });
    const high = (form.words.size * label.lines.length * LINE_ROOM) / layout.height;
    return [
      node(
        'dLbl',
        set('idx', row),
        moved?.layout,
        words,
        labelForm(draft, format, form),
        room !== undefined &&
          laterProgram(`<c15:layout><c:manualLayout><c:w val="${plain(room)}"/><c:h val="${plain(high)}"/></c:manualLayout></c15:layout>`),
      ),
    ];
  });
  return node('dLbls', ...own, labelForm(draft, format, usual), leaderLines(draft, series));
}

/** The name of a line at its last value, before that value where it has a label. */
function endLabel(draft: Draft, index: number, row: number, usual: LabelForm, format: string): string {
  const { chart, look, tones, lang, ink } = draft;
  const color = seriesColor(chart, index);
  const words: WordStyle = { size: usual.words.size, bold: true, color: standsOut(color, look.ground) ? color : tones.quiet };
  const series = chart.series[index]!;
  const value = chartLabelWords(chart, index, row, lang) ?? [];
  const asWritten = value.length > 0 && (Boolean(series.points?.[row]?.label) || asksChartShare(series.labels ?? chart.labels));
  const form: LabelForm = { ...usual, words, place: 'r', shows: { value: usual.shows.value === true, series: true } };
  const lines = [series.name, ...value.filter((line) => line !== series.name)];
  return node('dLbl', set('idx', row), asWritten && ink.text(lines, words, { align: 'l' }), labelForm(draft, format, form));
}

/**
 * How far a label is from the place it has by name: moved by hand, or, `aside`,
 * from the middle of its bar, which it left for want of room or because a stack
 * only has places inside its bars.
 */
function movedTo({ chart, layout }: Draft, column: ChartColumn, label: ChartValueLabel, place: string | undefined): { layout: string; aside: boolean } | undefined {
  const shift = share(chart.series[label.series]!.points?.[label.row]?.shift);
  if (shift) return { layout: placeAt(...shift, undefined, 'free'), aside: false };
  if (column.use !== 'values' || place === 'outEnd' || !label.fromMiddle) return undefined;
  const [x, y] = label.fromMiddle;
  return { layout: placeAt(x / layout.width, y / layout.height, undefined, 'free'), aside: true };
}

function leaderLines({ chart, ink, hair }: Draft, series: ChartSeriesSpec): Part {
  if (series.leaderColor === undefined) return undefined;
  const look = `<c:spPr>${ink.line({ color: series.leaderColor, width: hair })}</c:spPr>`;
  if (chart.kind === 'pie') return set('showLeaderLines', true) + node('leaderLines', look);
  return laterProgram(`<c15:showLeaderLines val="1"/><c15:leaderLines>${look}</c15:leaderLines>`);
}

/* ------------------------------ series ------------------------------ */

function markerXml(draft: Draft, column: ChartColumn, color: string | undefined, row?: number): string {
  const { chart, ink, look, hair } = draft;
  const series = column.use === 'values' ? chart.series[column.series!]! : undefined;
  if (!series || !chartDrawsMarkers(chart, series)) return node('marker', set('symbol', 'none'));
  const symbol = series.symbol ?? 'circle';
  const size = Math.min(72, Math.max(2, Math.round(chartMarkerSize({ chart, size: look.size }, series) / 2)));
  const point = row === undefined ? undefined : series.points?.[row];
  const paint = point?.color ?? series.markerColor ?? color;
  const edge = point?.edgeColor ?? series.edgeColor;
  const stroked = symbol === 'plus' || symbol === 'x' || symbol === 'star';
  return node(
    'marker',
    set('symbol', symbol),
    set('size', size),
    stroked || symbol === 'dash' ? ink.area(stroked ? undefined : paint, { color: paint, width: hair }) : ink.area(paint, edge === undefined ? undefined : { color: edge, width: hair }),
  );
}

/** The line around bars and areas; slices are set apart by the colour they stand on. */
function edgeOf({ chart, look }: Draft, series: ChartSeriesSpec, own = series.edgeColor): LineStyle | undefined {
  if (own !== undefined) return { color: own, width: series.width ?? 1.5 };
  return chartIsRound(chart) && chart.edges !== false ? { color: look.ground, width: look.size / 12 } : undefined;
}

/** The marks of single values that look unlike their series. */
function pointsXml(draft: Draft, column: ChartColumn, family: Family, paint: string, fill: string | FadedFill | undefined): string {
  const { chart, ink } = draft;
  if (column.series === undefined || column.use === 'captions' || family === 'area') return '';
  const series = chart.series[column.series]!;
  const slices = family === 'pie';
  return column.values
    .map((value, row) => {
      const point = series.points?.[row];
      if (!slices && (value === null || (point?.color === undefined && point?.edgeColor === undefined))) return '';
      const color = chartValueColor(chart, column.series!, row);
      if (family === 'line' || family === 'scatter' || family === 'radar') {
        return chartDrawsMarkers(chart, series) ? node('dPt', set('idx', row), markerXml(draft, column, color, row), set('bubble3D', false), paint) : '';
      }
      return node(
        'dPt',
        set('idx', row),
        !slices && set('invertIfNegative', false),
        set('bubble3D', false),
        chart.kind === 'pie' && point?.pull !== undefined && set('explosion', Math.round(point.pull)),
        ink.area(slices || point?.color !== undefined ? color : fill, edgeOf(draft, series, point?.edgeColor)),
      );
    })
    .join('');
}

const TREND_TYPES = { exp: 'exp', log: 'log', power: 'power', poly: 'poly', average: 'movingAvg' } as const;

function trendXml({ chart, ink, look }: Draft, index: number): string {
  const series = chart.series[index]!;
  const type = series.trendKind ? TREND_TYPES[series.trendKind] : 'linear';
  const line: LineStyle = {
    color: series.trendColor ?? seriesColor(chart, index),
    width: series.trendWidth ?? Math.max(2, look.size / 10),
    ...(series.trendDashed !== false && { dash: 'sysDash' }),
  };
  const order = Math.round(series.trendOrder ?? 2);
  return node(
    'trendline',
    series.trendName !== undefined && `<c:name>${esc(series.trendName)}</c:name>`,
    `<c:spPr>${ink.line(line)}</c:spPr>`,
    set('trendlineType', type),
    type === 'poly' && set('order', Math.min(6, order)),
    type === 'movingAvg' && set('period', order),
    series.trendAfter !== undefined && set('forward', series.trendAfter),
    series.trendBefore !== undefined && set('backward', series.trendBefore),
    series.trendFrom !== undefined && set('intercept', series.trendFrom),
    set('dispRSqr', false),
    set('dispEq', false),
  );
}

function errorXml({ chart, ink, look, hair }: Draft, index: number, family: Family): Part {
  const series = chart.series[index]!;
  const single = Object.values(series.points ?? {}).some((point) => point.error !== undefined);
  if (family === 'pie' || family === 'radar' || (series.error === undefined && !single)) return undefined;
  const reaches = chart.categories.map((_, row) => chartValueError(chart, series, row));
  const side = (tag: 'plus' | 'minus', end: 0 | 1): string =>
    node(tag, node('numLit', '<c:formatCode>General</c:formatCode>', set('ptCount', reaches.length), points(reaches.map((reach) => plain(reach[end])))));
  const type = single ? 'cust' : series.error!.endsWith('%') ? 'percentage' : 'fixedVal';
  return node(
    'errBars',
    family !== 'bar' && set('errDir', 'y'),
    set('errBarType', 'both'),
    set('errValType', type),
    set('noEndCap', false),
    ...(single ? [side('plus', 1), side('minus', 0)] : [set('val', parseFloat(series.error!))]),
    `<c:spPr>${ink.line({ color: series.errorColor ?? look.ink, width: series.errorWidth ?? hair })}</c:spPr>`,
  );
}

function seriesXml(draft: Draft, place: number, family: Family): string {
  const { chart, columns, ink, look } = draft;
  const column = columns[place]!;
  const series = column.series === undefined || column.use === 'captions' ? undefined : chart.series[column.series]!;
  const color = series && seriesColor(chart, column.series!);
  const lined = family === 'line' || family === 'scatter' || family === 'radar';

  const fill: string | FadedFill | undefined =
    !series || series.fadeColor === undefined || family === 'pie' ? color : { from: color!, to: series.fadeColor, across: series.fadeAcross === true };
  let paint: string;
  if (!series) paint = lined ? `<c:spPr>${ink.line(undefined)}</c:spPr>` : ink.area(undefined);
  else if (lined) {
    const line: LineStyle = { color, width: chartLineWidth({ chart, size: look.size }, series), dash: series.dashed ? 'sysDash' : series.dotted ? 'sysDot' : undefined };
    paint = family === 'radar' && chart.radar === 'filled' ? ink.area(fill, edgeOf(draft, series)) : `<c:spPr>${ink.line(chartDrawsLine(chart, series) ? line : undefined)}</c:spPr>`;
  } else paint = ink.area(fill, edgeOf(draft, series));

  const shown = column.use === 'values' ? column.series! : undefined;
  const scattered = family === 'scatter' || family === 'bubble';
  const sizes = family === 'bubble' && shown !== undefined ? chartBubbleSizes(chart, shown) : undefined;
  const heads = rowHeadsXml(draft);
  const letter = letterOf(chart, place);
  return node(
    'ser',
    set('idx', place),
    set('order', place),
    node('tx', node('strRef', `<c:f>Sheet1!$${letter}$1</c:f>`, `<c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(column.name)}</c:v></c:pt></c:strCache>`)),
    paint,
    (family === 'bar' || family === 'bubble') && set('invertIfNegative', false),
    lined && markerXml(draft, column, color),
    pointsXml(draft, column, family, paint, fill),
    labelsXml(draft, column, family),
    shown !== undefined && family !== 'radar' && chartDrawsTrend(chart, chart.series[shown]!) && trendXml(draft, shown),
    shown !== undefined && errorXml(draft, shown, family),
    scattered ? node('xVal', heads) : node('cat', heads),
    node(scattered ? 'yVal' : 'val', dataRef(draft, place, column.values, shown !== undefined ? chartNumberFormat(chart, series!) : column.use === 'totals' ? sumFormat(chart) : undefined)),
    (family === 'line' || family === 'scatter') && set('smooth', series?.smooth === true),
    family === 'bubble' && node('bubbleSize', sizes ? dataRef(draft, chart.series.indexOf(sizes), sizes.values) : ones(column.values.length)),
    family === 'bubble' && set('bubble3D', false),
  );
}

const ones = (count: number): string =>
  node('numLit', '<c:formatCode>General</c:formatCode>', set('ptCount', count), points(Array.from({ length: count }, () => '1')));

/* ------------------------------ groups ------------------------------ */

type Group = ReturnType<typeof columnGroups>[number];

const LEFT_AXES = [1001, 1002] as const;
const RIGHT_AXES = [1003, 1004] as const;

function groupXml(draft: Draft, { kind, right, places }: Group): string {
  const { chart, columns } = draft;
  const family = familyOf(chart, kind);
  const all = places.map((place) => seriesXml(draft, place, family));
  const axes = (right ? RIGHT_AXES : LEFT_AXES).map((id) => set('axId', id));
  const stacked = columns[places[0]!]!.stacked;
  const grouping = set('grouping', !stacked ? (family === 'bar' ? 'clustered' : 'standard') : chart.stack === 'percent' ? 'percentStacked' : 'stacked');
  const plainColors = set('varyColors', false);
  const start = set('firstSliceAng', Math.round(chart.angle ?? 0) % 360);
  switch (family) {
    case 'pie':
      if (chart.kind === 'doughnut') return node('doughnutChart', set('varyColors', true), ...all, start, set('holeSize', chart.hole ?? DEFAULT_CHART_HOLE));
      return chart.tilt === undefined ? node('pieChart', set('varyColors', true), ...all, start) : node('pie3DChart', set('varyColors', true), ...all);
    case 'radar':
      return node('radarChart', set('radarStyle', chart.radar === 'filled' ? 'filled' : 'marker'), plainColors, ...all, ...axes);
    case 'scatter':
      return node('scatterChart', set('scatterStyle', 'lineMarker'), plainColors, ...all, ...axes);
    case 'bubble':
      return node(
        'bubbleChart',
        plainColors,
        ...all,
        set('bubbleScale', Math.round(chart.bubbleScale ?? 100)),
        set('showNegBubbles', false),
        set('sizeRepresents', chart.bubbleBy === 'width' ? 'w' : 'area'),
        ...axes,
      );
    case 'bar':
      return node(
        'barChart',
        set('barDir', chart.kind === 'bar' ? 'bar' : 'col'),
        grouping,
        plainColors,
        ...all,
        set('gapWidth', Math.round(chart.gap ?? DEFAULT_CHART_GAP)),
        set('overlap', barsOverlap(chart, stacked)),
        ...axes,
      );
    case 'area':
      return node('areaChart', grouping, plainColors, ...all, ...axes);
    case 'line':
      return node('lineChart', grouping, plainColors, ...all, set('marker', true), ...axes);
  }
}

/* ------------------------------ axes ------------------------------ */

const share = (place: string | undefined): [number, number] | undefined => {
  const [x, y] = (place ?? '').split(' ').map(Number);
  return x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y) && place ? [x, y] : undefined;
};

function axisTitle(draft: Draft, title: string | undefined, { at, upright, color }: { at?: string; upright: boolean; color?: string }): Part {
  if (!title) return undefined;
  const { chart, ink, tones, look } = draft;
  const words = inkOf(draft, { size: chart.axisTitlesSize, bold: chart.axisTitlesBold ?? look.bold, color: color ?? chart.axisTitlesColor ?? tones.quiet });
  const place = share(at);
  return node('title', ink.text(title.split('\n'), words, { turn: upright ? -90 : undefined }), place && placeAt(...place), set('overlay', false));
}

const gridXml = (draft: Draft, tag: string, color: string, width: number): string => node(tag, `<c:spPr>${draft.ink.line({ color, width })}</c:spPr>`);

/** Bars list their rows from the top down, which an axis that starts at the bottom does backwards. */
const namesReversed = (chart: ChartSpec): boolean => (chart.kind === 'bar') !== (chart.xReverse === true);

function namesAxis(draft: Draft, right: boolean): string {
  const { chart, ink, tones, layout, hair } = draft;
  const [id, other] = right ? RIGHT_AXES : LEFT_AXES;
  const lying = chart.kind === 'bar';
  const scattered = chart.kind === 'scatter';
  const days = chartRowDays(chart);
  const across = layout.scales?.across;
  const named = chart.xLabels !== false && !right;
  const titled = right ? undefined : axisTitle(draft, chart.xTitle, { at: chart.xTitleAt, upright: lying });
  const every = layout.naming?.every ?? 1;
  const turn = chart.xUpright && !chartIsRadar(chart) && layout.naming?.turn !== 0 ? -90 : (layout.naming?.turn ?? 0);
  const place = chart.xAt === 'axis' ? 'nextTo' : (layout.naming ? layout.naming.far !== (chart.yReverse === true) : chart.xAt === 'far') ? 'high' : 'low';
  const format = scattered ? (chart.xFormat ?? usualFormat(across?.ticks ?? [])) : days ? (chart.xFormat ?? 'd mmm') : 'General';
  const step = across && across.ticks.length > 1 ? across.ticks[1]! - across.ticks[0]! : undefined;
  return node(
    scattered ? 'valAx' : days ? 'dateAx' : 'catAx',
    set('axId', id),
    node(
      'scaling',
      scattered && chart.xLog && set('logBase', 10),
      set('orientation', namesReversed(chart) ? 'maxMin' : 'minMax'),
      scattered && chart.xMax !== undefined && set('max', chart.xMax),
      scattered && across && set('min', across.min),
    ),
    set('delete', right),
    set('axPos', lying ? 'l' : 'b'),
    !right && chart.xGrid && gridXml(draft, 'majorGridlines', tones.grid, chart.gridWidth ?? hair),
    !right && chart.xMinorGridColor !== undefined && gridXml(draft, 'minorGridlines', chart.xMinorGridColor, hair),
    titled,
    `<c:numFmt formatCode="${esc(format)}" sourceLinked="0"/>`,
    set('majorTickMark', chart.ticks && !right ? 'out' : 'none'),
    set('minorTickMark', 'none'),
    set('tickLblPos', named ? place : 'none'),
    `<c:spPr>${ink.line(right ? undefined : { color: tones.axis, width: chart.axisWidth ?? hair })}</c:spPr>`,
    ink.style(quiet(draft), right ? undefined : turn),
    set('crossAx', other),
    chart.yCross === undefined || right ? set('crosses', 'autoZero') : set('crossesAt', chart.yCross),
    ...(scattered
      ? [set('crossBetween', 'midCat'), !chart.xLog && step !== undefined && set('majorUnit', step)]
      : days
        ? [set('auto', true), set('lblOffset', 100), set('baseTimeUnit', 'days'), ...(chart.xEvery === undefined ? [] : [set('majorUnit', Math.max(1, Math.round(chart.xEvery))), set('majorTimeUnit', spansMonths(days) ? 'months' : 'days')])]
        : [
            set('auto', false),
            set('lblAlgn', 'ctr'),
            set('lblOffset', 100),
            every > 1 && set('tickLblSkip', every) + set('tickMarkSkip', every),
            set('noMultiLvlLbl', !hasRuns(chart)),
          ]),
  );
}

/** The settings of the axis on one side, by the same names for both. */
const valueAxisSettings = (chart: ChartSpec, right: boolean) =>
  right
    ? { title: chart.y2Title, titleAt: chart.y2TitleAt, min: chart.y2Min, max: chart.y2Max, step: chart.y2Step, labels: chart.y2Labels, grid: chart.y2Grid === true, reverse: chart.y2Reverse, line: chart.y2Line, color: chart.y2Color ?? chart.yColor, titleColor: chart.y2TitleColor }
    : { title: chart.yTitle, titleAt: chart.yTitleAt, min: chart.yMin, max: chart.yMax, step: chart.yStep, labels: chart.yLabels, grid: chart.yGrid !== false, reverse: chart.yReverse, line: chart.yLine, color: chart.yColor, titleColor: undefined };

function valueAxis(draft: Draft, right: boolean): string {
  const { chart, ink, tones, layout, hair, columns } = draft;
  const [other, id] = right ? RIGHT_AXES : LEFT_AXES;
  const lying = chart.kind === 'bar';
  const own = valueAxisSettings(chart, right);
  const scale = right ? layout.scales?.right : layout.scales?.left;
  /** A chart nobody has given a number yet shows no axis. */
  const blank = !right && !columns.some((column) => column.use !== 'room' && !column.right && column.values.some((value) => value !== null));
  const numbered = own.labels !== false && !chartIsFunnel(chart) && !blank;
  /** Two axes have to keep their steps level, and what bars stand on or a sum adds must not stretch the axis. */
  const drawnEnds = layout.scales?.right !== undefined || (lying && chartIsWaterfall(chart));
  const summed = columns.some((column) => column.use === 'totals' && column.stacked);
  const [min, max] = chartIsFunnel(chart)
    ? [0, funnelWidth(chart)]
    : draft.ends
    ? [draft.ends.min, draft.ends.max]
    : [own.min ?? (drawnEnds ? scale?.min : undefined), own.max ?? (drawnEnds || summed ? scale?.max : undefined)];
  const step = scale && !scale.log && scale.ticks.length > 1 ? scale.ticks[1]! - scale.ticks[0]! : undefined;
  // A centred chart leaves the steps of its only upright axis to the program, unless it names them.
  const stepped = chart.align !== 'center' || lying || layout.scales?.right !== undefined || own.step !== undefined;
  const titled = axisTitle(draft, own.title, { at: own.titleAt, upright: !lying, color: own.titleColor });
  const far = right || (chart.ySide === 'far' && !layout.scales?.right);
  return node(
    'valAx',
    set('axId', id),
    node(
      'scaling',
      scale?.log && set('logBase', 10),
      set('orientation', own.reverse ? 'maxMin' : 'minMax'),
      max !== undefined && set('max', max),
      min !== undefined && set('min', min),
    ),
    set('delete', !numbered && !titled && !own.line),
    set('axPos', lying ? 'b' : right ? 'r' : 'l'),
    own.grid && !blank && gridXml(draft, 'majorGridlines', tones.grid, chart.gridWidth ?? hair),
    !right && chart.minorGridColor !== undefined && gridXml(draft, 'minorGridlines', chart.minorGridColor, hair),
    titled,
    `<c:numFmt formatCode="${esc(axisNumberFormat(chart, right) ?? usualFormat(scale?.ticks ?? []))}" sourceLinked="0"/>`,
    set('majorTickMark', chart.ticks && own.line ? 'out' : 'none'),
    set('minorTickMark', 'none'),
    set('tickLblPos', numbered ? 'nextTo' : 'none'),
    `<c:spPr>${ink.line(own.line ? { color: chart.yLineColor ?? tones.axis, width: chart.axisWidth ?? hair } : undefined)}</c:spPr>`,
    ink.style(quiet(draft, { size: chart.ySize, color: own.color, bold: chart.yBold })),
    set('crossAx', other),
    set('crosses', namesReversed(chart) !== far ? 'max' : 'min'),
    set('crossBetween', chart.kind === 'scatter' || chartRowDays(chart) || chartTouchesEdges(chart) ? 'midCat' : 'between'),
    stepped && step !== undefined && set('majorUnit', step),
    step !== undefined && !right && chart.minorSteps !== undefined && set('minorUnit', step / chart.minorSteps),
  );
}

/* ------------------------------ around the plot ------------------------------ */

function titleXml(draft: Draft): string {
  const { chart, ink, look, layout } = draft;
  if (!chart.title) return set('autoTitleDeleted', true);
  const centered = chart.align === 'center';
  const words: WordStyle = { size: chart.titleSize ?? look.size * 1.25, bold: chart.titleBold !== false, color: chart.titleColor ?? look.ink };
  const box = layout.title;
  const placed = box && (!centered || chart.titleAt !== undefined);
  return (
    node(
      'title',
      ink.text(chart.title.split('\n'), words, { align: centered ? 'ctr' : 'l' }),
      placed && placeAt(box.x / layout.width, box.y / layout.height),
      set('overlay', false),
    ) + set('autoTitleDeleted', false)
  );
}

/** The entries a legend leaves out: a series goes by its own number, a trend by its turn after all of them. */
function unlisted({ chart, columns }: Draft, groups: readonly Group[]): number[] {
  const order = groups.flatMap((group) => group.places);
  const silent = order.filter((place) => {
    const { use, series } = columns[place]!;
    return use !== 'values' || !chartListsSeries(chart.series[series!]!);
  });
  const trends = order.flatMap((place) => {
    const { use, series } = columns[place]!;
    const settings = use === 'values' ? chart.series[series!]! : undefined;
    return settings && !chartIsRadar(chart) && chartDrawsTrend(chart, settings) ? [settings.trendName !== undefined] : [];
  });
  return [...silent, ...trends.flatMap((named, turn) => (named ? [] : [order.length + turn]))];
}

function legendXml(draft: Draft, groups: readonly Group[]): Part {
  const { chart, layout, ink } = draft;
  const place = chartLegendPlace(chart);
  const box = layout.legend;
  if (place === 'none' || place === 'end' || !box) return undefined;
  const beside = place === 'left' || place === 'right';
  const { width, height } = layout;
  const at =
    chart.legendAt !== undefined || (chart.align !== 'center' && !beside)
      ? placeAt(box.x / width, box.y / height, chart.legendAt?.trim().split(/\s+/).length === 4 ? { w: box.w / width, h: box.h / height } : undefined)
      : undefined;
  const carded = chart.legendBackColor !== undefined || chart.legendEdgeColor !== undefined;
  return node(
    'legend',
    set('legendPos', place[0]!),
    ...(chartIsRound(chart) ? [] : unlisted(draft, groups).map((entry) => node('legendEntry', set('idx', entry), set('delete', true)))),
    at,
    set('overlay', chart.legendOver === true),
    carded && ink.area(chart.legendBackColor, chart.legendEdgeColor === undefined ? undefined : { color: chart.legendEdgeColor, width: 1 }),
    ink.style(quiet(draft, { size: chart.legendSize, color: chart.legendColor, bold: chart.legendBold })),
  );
}

function tableXml(draft: Draft): string {
  return node(
    'dTable',
    set('showHorzBorder', true),
    set('showVertBorder', true),
    set('showOutline', true),
    set('showKeys', true),
    draft.ink.style(quiet(draft)),
  );
}

/* ------------------------------ the whole ------------------------------ */

/**
 * Builds a valid DrawingML `<c:chartSpace>` XML document for a chart, its
 * numbers written as in `lang`. `shown` says how the slide draws it, so that
 * the file repeats its text sizes, colours and places.
 */
export function buildChartXml(spec: ChartSpec, embedRelId: string, lang = 'en-US', shown?: ChartShown): string {
  const plan = planChart(spec, lang, shown);
  const ink = chartInk({ typeface: shown?.typeface, boldFace: shown?.boldFace, opacity: shown?.opacity, lang });
  const draft: Draft = { ...plan, ink };
  const { chart, layout, plot, look, columns, hair } = plan;
  const { width, height } = layout;
  const groups = columnGroups(columns);
  const twoAxes = groups.some((group) => group.right);
  const axes = chartIsRound(chart) ? [] : [false, ...(twoAxes ? [true] : [])].flatMap((right) => [namesAxis(draft, right), valueAxis(draft, right)]);
  const gaps = chart.blanks === 'zero' ? 'zero' : chart.blanks === 'join' || chart.kind === 'scatter' ? 'span' : 'gap';

  return (
    `${XML_HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    set('date1904', false) +
    `<c:lang val="${esc(lang)}"/>` +
    set('roundedCorners', false) +
    node(
      'chart',
      titleXml(draft),
      chart.kind === 'pie' && chart.tilt !== undefined && node('view3D', set('rotX', chart.tilt), set('rotY', Math.round(chart.angle ?? 0) % 360), set('rAngAx', false)),
      node(
        'plotArea',
        placeAt(plot.x / width, plot.y / height, { w: plot.w / width, h: plot.h / height }, 'plot'),
        ...groups.map((group) => groupXml(draft, group)),
        ...axes,
        chartHasTable(chart) && tableXml(draft),
        ink.area(chart.plotColor, chart.plotEdgeColor === undefined ? undefined : { color: chart.plotEdgeColor, width: hair }),
      ),
      legendXml(draft, groups),
      set('plotVisOnly', true),
      set('dispBlanksAs', gaps),
    ) +
    ink.area(undefined) +
    ink.style({ size: look.size, color: plan.tones.quiet, bold: look.bold }) +
    `<c:externalData r:id="${embedRelId}"><c:autoUpdate val="0"/></c:externalData>` +
    `</c:chartSpace>`
  );
}

/** Builds a minimal valid `.xlsx` workbook backing the chart's editable data sheet. */
export async function buildChartWorkbook(chart: ChartSpec): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const lead = hasRuns(chart) ? 1 : 0;
  const heads = rowHeads(chart);
  const columns = chartColumns(chart);
  const words = (ref: string, text: string): string => (text === '' ? '' : `<c r="${ref}" t="inlineStr"><is><t>${esc(text)}</t></is></c>`);
  const number = (ref: string, value: number | null): string => (value === null || !Number.isFinite(value) ? '' : `<c r="${ref}"><v>${value}</v></c>`);
  const rowsXml = [
    `<row r="1">${words(`${colLetter(lead)}1`, chart.corner ?? '')}${columns.map((column, place) => words(`${letterOf(chart, place)}1`, column.name)).join('')}</row>`,
    ...chart.categories.map((_, row) => {
      const line = row + 2;
      const head = `${colLetter(lead)}${line}`;
      const cells = [
        lead > 0 && words(`A${line}`, chart.groups?.[row] ?? ''),
        'numbers' in heads ? number(head, heads.numbers[row]!) : words(head, heads.words[row]!),
        ...columns.map((column, place) => number(`${letterOf(chart, place)}${line}`, column.values[row]!)),
      ];
      return `<row r="${line}">${cells.filter(Boolean).join('')}</row>`;
    }),
  ];

  const sheetXml =
    `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowsXml.join('')}</sheetData></worksheet>`;

  const workbookXml =
    `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const wbRels =
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  const rootRels =
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const contentTypes =
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `</Types>`;

  return packZip([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rootRels) },
    { name: 'xl/workbook.xml', data: enc.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheetXml) },
  ]);
}
