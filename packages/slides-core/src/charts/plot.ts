/** The plot of a chart with axes: how long the axes are, what their numbers, names and titles need, and drawing them. */

import { RISE, layBars } from './bars.ts';
import { dayName, namedDays, rowDays } from './dates.ts';
import { TICK_MARK, drawFrame } from './frame.ts';
import { CHART_LINE, clipLine, numberedTicks, setBarNames, setColumnNames, setInLines, type NameSetting } from './labels.ts';
import { standsOut } from './look.ts';
import { formatChartValue, scatterPositions, seriesColor } from './model.ts';
import { axisScale, finestStep, type AxisScale } from './scale.ts';
import {
  cut,
  greatest,
  lineMark,
  nameAttributes,
  placedAt,
  textBlock,
  textTurned,
  textUpwards,
  within,
  type Box,
  type Sheet,
  type Side,
} from './sheet.ts';
import {
  axisFormat,
  bubbleSizes,
  drawnSeries,
  errorOf,
  hasTable,
  isFunnel,
  labelWords,
  legendPlace,
  onRight,
  rowName,
  seriesKind,
  touchesEdges,
  type Span,
} from './shown.ts';
import { drawTable, tableRoom } from './table.ts';

/** A plot is never drawn smaller than this. */
const SMALLEST = 1;

export interface Plot {
  readonly box: Box;
  /** The bars run from left to right, their names beside them. */
  readonly lying: boolean;
  readonly scales: { left: AxisScale; right?: AxisScale; across?: AxisScale };
  /** Where a row's middle is across the bars, in px. */
  rowAt(row: number): number;
  /** The room of one row, in px. */
  readonly slot: number;
  /** Where a value is along its axis, in px. */
  valueAt(value: number, right?: boolean): number;
  isReversed(right?: boolean): boolean;
  /** Where a value of a scatter chart is across the bars, in px. */
  acrossAt(value: number): number;
  /** Where the axis line stands, and the line the names start from. */
  readonly zero: number;
  readonly line: number;
  /** The names stand at the top, or on the right of bars. */
  readonly far: boolean;
  /** The top and bottom of the names under or over columns. */
  readonly names?: readonly [number, number];
  /** The angle the names of the rows are written at, and of how many rows one has a name. */
  readonly naming: { turn: 0 | -45 | -90; every: number; far: boolean };
  /** Room below the plot that the labels of falling bars take before the names. */
  readonly under: number;
  /** How far tilted bars reach back, in px. */
  readonly depth: number;
}

/** The scales of a chart's axes, of as many steps as `sheet.room` has space for. */
export function plotScales(sheet: Sheet, spans: readonly (readonly (Span | null)[])[], around = false): { left: AxisScale; right?: AxisScale; across?: AxisScale } {
  const { chart, room, size, centered } = sheet;
  const lying = chart.kind === 'bar';
  const drawn = drawnSeries(chart);
  const bubbles = drawn.some((i) => bubbleSizes(chart, i));

  const ends = (right: boolean, log: boolean): number[] =>
    drawn.flatMap((i) => {
      const series = chart.series[i]!;
      if (onRight(chart, series) !== right) return [];
      return spans[i]!.flatMap((span, row) => {
        if (!span) return [];
        const [below, above] = errorOf(chart, series, row);
        return log ? [span.to] : [span.to - below, span.to + above];
      });
    });
  const filled = (right: boolean): boolean =>
    chart.series.some((series) => onRight(chart, series) === right && /column|bar|area/.test(seriesKind(chart, series)));
  const twoAxes = chart.series.some((series) => onRight(chart, series));
  const bare = chart.yLabels === false && chart.yGrid === false;
  const most = centered || twoAxes || bare ? 8 : 6;
  /** As many steps as numbers fit, above or beside each other. */
  const stepsIn = (span: number, beside: boolean): number => Math.min(most, span / (size * (beside ? 5 : 2.6)));
  const fromZero = around || filled(false);

  const values = ends(false, chart.yLog === true);
  const half = isFunnel(chart) ? greatest(values) || 1 : undefined;
  const left = axisScale({
    values,
    min: half === undefined ? chart.yMin : -half,
    max: half ?? chart.yMax,
    step: chart.yStep,
    log: chart.yLog,
    finest: finestStep(axisFormat(chart, false)),
    room: lying ? stepsIn(room.w, true) : stepsIn(room.h, false),
    from: fromZero ? 'zero' : 'near-zero',
    exact: chart.stack === 'percent' && chart.kind !== 'scatter',
    snug: chart.kind === 'scatter' && !bubbles,
  });
  const scales: { left: AxisScale; right?: AxisScale; across?: AxisScale } = { left };
  if (twoAxes) {
    scales.right = axisScale({
      values: ends(true, chart.y2Log === true),
      min: chart.y2Min,
      max: chart.y2Max,
      step: chart.y2Step,
      log: chart.y2Log,
      finest: finestStep(axisFormat(chart, true)),
      room: stepsIn(room.h, false),
      from: filled(true) || (fromZero && !centered) ? 'zero' : 'near-zero',
      ...(left.ticks.at(-1) === left.max && { steps: left.ticks.length - 1 }),
    });
  }
  if (chart.kind === 'scatter') {
    const places = scatterPositions(chart);
    scales.across = axisScale({
      values: places.filter((_, row) => drawn.some((i) => spans[i]![row])),
      min: chart.xMin,
      max: chart.xMax,
      step: chart.xStep,
      log: chart.xLog,
      finest: finestStep(chart.xFormat),
      room: stepsIn(room.w, true),
      from: centered ? 'near-zero' : 'values',
      snug: !bubbles,
    });
  }
  return scales;
}

interface AxisTitle {
  part: 'xTitle' | 'yTitle' | 'y2Title';
  words: string;
  side: Side;
  color: string;
  /** Where the chart itself puts it. */
  at?: Box;
  /** Where the middle of the words is across them. */
  line: number;
}

const isUpright = (side: Side): boolean => side === 'left' || side === 'right';

/** The titles of the axes; those the chart does not place take their room. */
function takeTitles(sheet: Sheet, lying: boolean, far: boolean): AxisTitle[] {
  const { chart, room, centered, size } = sheet;
  const em = chart.axisTitlesSize ?? size;
  const firstRight = chart.series.findIndex((series) => onRight(chart, series));
  const usual = chart.axisTitlesColor ?? sheet.quiet;
  const rightColor = firstRight < 0 ? undefined : seriesColor(chart, firstRight);
  const all: Omit<AxisTitle, 'line'>[] = [
    { part: 'xTitle', words: chart.xTitle ?? '', side: lying ? 'left' : 'bottom', color: usual, at: placedAt(sheet, chart.xTitleAt) },
    { part: 'yTitle', words: chart.yTitle ?? '', side: lying ? (far ? 'top' : 'bottom') : far ? 'right' : 'left', color: usual, at: placedAt(sheet, chart.yTitleAt) },
    {
      part: 'y2Title',
      words: firstRight < 0 ? '' : (chart.y2Title ?? ''),
      side: 'right',
      color: !centered && rightColor !== undefined && standsOut(rightColor, sheet.ground) ? rightColor : (chart.y2TitleColor ?? usual),
      at: placedAt(sheet, chart.y2TitleAt),
    },
  ];
  return all.flatMap((title) => {
    if (title.words === '') return [];
    const { side } = title;
    if (centered) cut(room, side, em * 0.4);
    const edge = side === 'left' ? room.x : side === 'top' ? room.y : side === 'right' ? room.x + room.w : room.y + room.h;
    cut(room, side, em * 1.6 - (centered ? size * 0.3 : 0));
    return [{ ...title, line: edge + (side === 'left' || side === 'top' ? 1 : -1) * em * 0.6 }];
  });
}

/**
 * Draws the titles. `past` says what stands between a side of the plot and its
 * title: a plot the chart places keeps its titles close to it.
 */
function drawTitles(sheet: Sheet, plot: Box, titles: readonly AxisTitle[], past: (title: AxisTitle) => number): void {
  const { chart, centered, placed } = sheet;
  const size = chart.axisTitlesSize ?? sheet.size;
  const bold = chart.axisTitlesBold === true;
  const widthOf = (line: string): number => sheet.measure(line, size, bold);
  for (const title of titles) {
    const { part, words, side, color, at } = title;
    const upright = isUpright(side);
    const whole = upright ? sheet.height : sheet.width;
    const start = upright ? plot.y : plot.x;
    const length = upright ? plot.h : plot.w;
    let space = centered ? Math.min(2 * start + length, 2 * (whole - start) - length) : length;
    if (at) space = whole - (upright ? at.y : at.x);
    const shown = clipLine(words, space, widthOf);
    const half = widthOf(shown) / 2;
    const middle = start + length / 2;
    let line = title.line;
    if (placed) {
      const outwards = side === 'left' || side === 'top' ? -1 : 1;
      const edge = side === 'left' ? plot.x : side === 'top' ? plot.y : side === 'right' ? plot.x + plot.w : plot.y + plot.h;
      const [near, far] = [0.6, 1].map((ems) => edge + outwards * (past(title) + ems * size)) as [number, number];
      line = within(line, Math.min(near, far), Math.max(near, far));
      line = within(line, size * 0.6, (upright ? sheet.width : sheet.height) - size * 0.6);
    }
    let [x, y] = upright ? [line, middle] : [middle, line];
    if (at) {
      x = at.x + (upright ? size * 0.9 : half + size * 0.3);
      y = at.y + (upright ? half + size * 0.3 : size * 0.9);
    }
    const look = { size, bold, color, anchor: 'middle' } as const;
    const attributes = `data-chart-part="${part}"`;
    sheet.labels.push(upright ? textUpwards(shown, [x, y], look, attributes) : textBlock([shown], x, y, look, attributes));
    const [w, h] = upright ? [size * 1.4, 2 * half] : [2 * half, size * 1.4];
    sheet.hits.push({ target: { part }, text: words, x: x - w / 2, y: y - h / 2, w, h });
  }
}

/** How much of a missing length a plot placed by hand gives up: at most a third of its own. */
const givenUp = (missing: number, length: number): number => within(missing, 0, Math.max(0, length / 3));

interface Names {
  lines: string[][];
  every: number;
  turned: boolean;
  widest: number;
}

/**
 * Takes the room for everything around the plot from `sheet.room`, and says
 * where the plot is then. `outsideLabels` tells how far the labels of the
 * outermost values reach beyond it, before the first value and past the last.
 */
export function layPlot(
  sheet: Sheet,
  spans: readonly (readonly (Span | null)[])[],
  outsideLabels: (plot: Plot, beside: number) => { before: number; past: number },
): { plot: Plot; draw: () => void } {
  const { chart, room, size, centered, placed, measure } = sheet;
  const lying = chart.kind === 'bar';
  const scattered = chart.kind === 'scatter';
  const rows = Math.max(1, chart.categories.length);
  const scales = plotScales(sheet, spans);
  const days = rowDays(chart);
  const touching = (days !== undefined || touchesEdges(chart)) && rows > 1;
  const slots = touching ? rows - 1 : rows;
  const table = hasTable(chart);

  const numbers = { size: chart.ySize ?? size, bold: chart.yBold === true };
  const wide = (words: string): number => measure(words, numbers.size, numbers.bold);
  const numberOf =
    (right: boolean) =>
    (tick: number): string =>
      formatChartValue(tick, axisFormat(chart, right), sheet.locale);
  const acrossNumber = (tick: number): string => formatChartValue(tick, chart.xFormat, sheet.locale);
  const hasValues = spans.some((series, i) => !onRight(chart, chart.series[i]!) && series.some((span) => span !== null));
  const numbered = chart.yLabels !== false && hasValues && !isFunnel(chart);
  const rightNumbered = scales.right !== undefined && chart.y2Labels !== false;
  const numbersFar = chart.ySide === 'far' && scales.right === undefined;
  const reversed = chart.yReverse === true;
  const namesFar = reversed !== (chart.xAt === 'far');
  const lineHeight = numbers.size * CHART_LINE;
  const mark = chart.ticks ? size * TICK_MARK : 0;
  const gap = centered ? size * 0.4 + mark : size * 0.5;
  const leftWords = scales.left.ticks.map(numberOf(false));
  const widestNumber = greatest(leftWords.map(wide));
  const rightSpace = rightNumbered ? greatest(scales.right!.ticks.map(numberOf(true)).map(wide)) + gap : 0;

  const words = { size, color: sheet.quiet };
  const long = (line: string): number => measure(line, size);
  const numberSpace = !numbered ? 0 : (lying ? lineHeight : widestNumber) + gap;
  /** Beside a plot the chart places there may be no room for the title past the numbers. */
  const besidePlaced = placed && (lying ? placed.y - room.y : room.x + room.w - placed.x - placed.w);
  const titleFar = numbersFar && chart.yTitleAt === undefined && (besidePlaced === undefined || besidePlaced >= numberSpace + (chart.axisTitlesSize ?? size));

  const titles = takeTitles(sheet, lying, titleFar);
  const margin = centered ? { x: size * 0.7, y: size * 0.5 } : { x: 0, y: 0 };
  for (const side of ['left', 'right', 'top', 'bottom'] as const) cut(room, side, isUpright(side) ? margin.x : margin.y);
  const outer = { ...room };

  if (rightNumbered) cut(room, 'right', rightSpace);
  if (numbered) cut(room, lying ? (numbersFar ? 'top' : 'bottom') : numbersFar ? 'right' : 'left', numberSpace);
  if (scattered && chart.xLabels !== false) cut(room, namesFar ? 'top' : 'bottom', size * CHART_LINE + gap);
  if (scales.right === undefined) {
    if (lying && numbered) cut(room, 'right', long(leftWords.at(reversed ? 0 : -1)!) / 2);
    if (scattered && chart.xLabels !== false) cut(room, 'right', long(acrossNumber(scales.across!.ticks.at(-1)!)) / 2);
  }
  if (!lying && (numbered || !centered)) cut(room, 'top', size * 0.6);

  const names = scattered ? [] : chart.categories.map((_, row) => rowName(chart, row, sheet.locale));
  const showsNames = chart.xLabels !== false && names.length > 0;
  if (legendPlace(chart) === 'end') cut(room, 'right', Math.max(0, greatest(endNames(sheet).flat().map((line) => measure(line, size, true))) + size * 0.6 - (touching ? 0 : room.w / slots / 2)));
  if (touching && showsNames) {
    if (scales.right === undefined) cut(room, 'right', Math.min(room.w / 8, long(names.at(-1)!) / 2));
    cut(room, 'left', Math.max(0, Math.min(room.w / 8, long(names[0]!) / 2) - room.x));
  }

  const tableTakes = table ? tableRoom(sheet) : { row: 0, names: 0 };
  const tableHeight = tableTakes.row * chart.series.length;
  cut(room, 'left', Math.max(0, tableTakes.names - (numbersFar ? 0 : numberSpace)));
  cut(room, 'bottom', tableHeight);

  /** The names are set for the plot the chart places, or for what is left now. */
  const base = placed ? { ...placed } : { ...room };
  const inside = chart.xAt === 'axis';
  const namesSide: Side = lying ? (namesFar ? 'right' : 'left') : namesFar ? 'top' : 'bottom';
  const groups = showsNames ? groupsOf(sheet, (lying ? base.h : base.w) / slots, lying) : [];
  const groupDepth = groups.length > 0 ? size * (0.3 + CHART_LINE * greatest(groups.map(({ lines }) => lines.length))) : 0;
  cut(room, namesSide, groupDepth);
  if (!placed) cut(base, namesSide, groupDepth);

  const setting: NameSetting = {
    names,
    every: table ? 1 : Math.max(1, Math.round(chart.xEvery ?? 1)),
    size,
    width: measure,
    centered,
    insidePlot: inside,
  };
  let set: Names | undefined;
  let nameDepth = gap;
  /** What a placed plot gives up for names that need more room than it leaves them. */
  let grown = 0;
  if (showsNames && days) {
    nameDepth += size * CHART_LINE;
    cut(room, namesSide, nameDepth);
  } else if (showsNames && lying) {
    const crossing = inside ? within(scales.left.along(chart.yCross ?? 0), 0, 1) : 0;
    const beside = namesFar ? sheet.width - base.x - base.w : base.x;
    const barNames = setBarNames(setting, { width: base.w, height: base.h, ...(placed && { placed: { beside, crossing: crossing * base.w, gap } }) });
    set = { ...barNames, turned: false };
    nameDepth += barNames.widest;
    cut(room, namesSide, nameDepth);
    if (placed) cut(base, namesSide, barNames.grown);
  } else if (showsNames) {
    const legend = legendPlace(chart);
    const hangs = !table && groups.length === 0 && !inside && chart.tilt === undefined && (!placed || placed.x >= room.x - outer.x);
    const besideLegend = legend === 'left' || legend === 'right' || chart.legendAt !== undefined;
    const below = placed ? sheet.height - placed.y - placed.h - size : 0;
    const { lines, every, added, turned } = setColumnNames(setting, {
      width: base.w,
      height: base.h,
      slots,
      placed: placed !== undefined,
      ends: !hangs ? null : besideLegend ? 0 : 2 * Math.min(base.x, sheet.width - base.x - base.w) + (touching ? 0 : base.w / slots),
      level: table || (chart.xTurn === false && names.length <= 24),
      turn: chart.xTurn,
      upright: chart.xUpright,
      longest: room.w / 3,
      longestTurned: Math.max(room.h * (centered && !chart.xUpright ? 0.65 : 0.45), below * (chart.xUpright ? 1 : Math.SQRT2)),
    });
    const widest = greatest(lines.flat().map(long));
    set = { lines, every, turned, widest };
    const turnedDepth = chart.xUpright ? widest + size * 0.2 : widest * Math.SQRT1_2 + size * 0.7;
    nameDepth += turned ? turnedDepth : greatest(lines.map((each) => each.length)) * size * CHART_LINE;
    grown = added * size * CHART_LINE;
    cut(room, namesFar && !turned ? 'top' : 'bottom', nameDepth);
  }
  if (placed && !lying && !inside) fitPlaced();

  /** Keeps numbers and names in the chart where the chart leaves too little room beside its plot. */
  function fitPlaced(): void {
    cut(base, 'left', givenUp(room.x - outer.x - base.x, base.w));
    base.h -= givenUp(base.y + base.h + (outer.y + outer.h - room.y - room.h) - sheet.height, base.h);
    const title = titles.find(({ part }) => part === 'xTitle')?.at;
    const titleSize = chart.axisTitlesSize ?? size;
    const toTitle = title === undefined ? 0 : namesFar ? base.y - title.y - titleSize * 1.5 : title.y - base.y - base.h;
    const linesDepth = gap + greatest((set?.lines ?? []).map((each) => each.length)) * size * CHART_LINE;
    const intoTitle = toTitle <= 0 ? 0 : linesDepth + groupDepth + (namesFar ? 0 : tableHeight) - toTitle;
    const pastRoom = (namesFar ? room.y - base.y : base.y + base.h - room.y - room.h) - margin.y;
    cut(base, namesFar ? 'top' : 'bottom', Math.min(grown, givenUp(Math.max(intoTitle, pastRoom), base.h)));
  }

  const naming: Plot['naming'] = { turn: !set?.turned ? 0 : chart.xUpright ? -90 : -45, every: set?.every ?? setting.every, far: namesFar && set?.turned !== true };
  const plotOn = (at: Box, under = 0): Plot => {
    const across = lying ? at.h : at.w;
    const alongSide = (share: number): number => (lying ? at.x + share * at.w : at.y + (1 - share) * at.h);
    const acrossSide = (share: number): number => (lying ? at.y : at.x) + (chart.xReverse ? 1 - share : share) * across;
    const isReversed = (right = false): boolean => (right ? chart.y2Reverse : chart.yReverse) === true;
    const valueAt = (value: number, right = false): number => {
      const share = (right && scales.right ? scales.right : scales.left).along(value);
      return alongSide(isReversed(right) ? 1 - share : share);
    };
    const acrossAt = (value: number): number => {
      if (days) return acrossSide((value - days[0]!) / (days.at(-1)! - days[0]!));
      return acrossSide(scales.across ? scales.across.along(value) : value);
    };
    const rowAt = (row: number): number => {
      if (days) return acrossAt(days[row]!);
      if (scales.across) return acrossAt(scatterPositions(chart)[row]!);
      return acrossSide((touching ? row : row + 0.5) / slots);
    };
    const { min, max, log } = scales.left;
    const zero = valueAt(within(chart.yCross ?? (log || isFunnel(chart) ? min : 0), min, max));
    const edge = lying === namesFar ? (lying ? at.x + at.w : at.y + at.h) : lying ? at.x : at.y;
    const slot = across / slots;
    return { box: at, lying, scales, slot, rowAt, valueAt, isReversed, acrossAt, zero, line: inside ? zero : edge, far: namesFar, naming, under, depth: layBars(chart, slot).depth };
  };

  /** What a label beyond a bar finds beside the plot anyway. */
  const beside = lying ? margin.x : margin.y + (numbered ? size * 0.6 : 0);
  const { before, past } = outsideLabels(plotOn(room), beside);
  cut(room, lying ? 'right' : 'top', past);
  cut(room, lying ? 'left' : 'bottom', before);
  nameDepth += before;
  const box = placed ? base : room;
  const { depth } = plotOn(box);
  cut(box, 'right', depth);
  cut(box, 'top', depth * RISE);
  box.w = Math.max(SMALLEST, box.w);
  box.h = Math.max(SMALLEST, box.h);
  const bare = plotOn(box, before);
  const namesReach = Math.max(nameDepth, gap + size * CHART_LINE);
  const namesTop = !namesFar ? bare.line : set?.turned ? box.y + box.h : bare.line - namesReach;
  const plot: Plot = { ...bare, depth, ...(chart.xLabels !== false && { names: [namesTop, namesTop + namesReach] }) };

  const numberLook = { ...numbers, color: chart.yColor ?? sheet.quiet };
  const drawNumbers = (): void => {
    const { left, right, across } = scales;
    if (numbered && lying) {
      const written = numberOf(false);
      const shown = numberedTicks(left.ticks, plot.valueAt, (tick) => wide(written(tick)), numbers.size);
      const y = numbersFar ? box.y - gap - numbers.size * 0.6 : box.y + box.h + gap + numbers.size * 0.6;
      for (const tick of shown) sheet.labels.push(textBlock([written(tick)], plot.valueAt(tick), y, { ...numberLook, anchor: 'middle' }));
    } else if (numbered) {
      for (const tick of left.ticks) {
        const x = numbersFar ? box.x + box.w + gap : box.x - gap;
        sheet.labels.push(textBlock([numberOf(false)(tick)], x, plot.valueAt(tick), { ...numberLook, anchor: numbersFar ? 'start' : 'end' }));
      }
    }
    if (rightNumbered) {
      const look = { ...numberLook, color: chart.y2Color ?? numberLook.color };
      for (const tick of right!.ticks) sheet.labels.push(textBlock([numberOf(true)(tick)], box.x + box.w + gap, plot.valueAt(tick, true), look));
    }
    if (across && chart.xLabels !== false) {
      const shown = numberedTicks(across.ticks, plot.acrossAt, (tick) => long(acrossNumber(tick)), size);
      const y = plot.line + (namesFar ? -1 : 1) * (gap + size * 0.6);
      for (const tick of shown) sheet.labels.push(textBlock([acrossNumber(tick)], plot.acrossAt(tick), y, { ...words, anchor: 'middle' }));
    }
  };

  const drawNames = ({ lines, every, turned, widest }: Names): void => {
    const start = gap + before;
    names.forEach((text, row) => {
      if (row % every !== 0) return;
      const attributes = nameAttributes('category', row);
      const target = { part: 'category', index: row } as const;
      const middle = plot.rowAt(row);
      const high = lines[row]!.length * size * CHART_LINE;
      if (lying) {
        const x = namesFar ? plot.line + gap : plot.line - start;
        sheet.labels.push(textBlock(lines[row]!, x, middle, { ...words, anchor: namesFar ? 'start' : 'end' }, attributes));
        sheet.hits.push({ target, text, x: namesFar ? x : x - widest, y: middle - high / 2, w: widest, h: high });
        return;
      }
      if (turned) {
        const from = (namesFar ? box.y + box.h : plot.line) + start;
        sheet.labels.push(textTurned(lines[row]![0]!, [middle + size * 0.3, from + (chart.xUpright ? 0 : size * 0.5)], chart.xUpright ? -90 : -45, words, attributes));
        const reach = chart.xUpright ? size : widest * Math.SQRT1_2;
        sheet.hits.push({ target, text, x: middle - reach, y: from, w: reach + size * 0.6, h: chart.xUpright ? widest : reach + size });
        return;
      }
      const center = plot.line + (namesFar ? -gap - high / 2 : start + high / 2);
      const wideBox = Math.max(plot.slot, ...lines[row]!.map(long));
      sheet.labels.push(textBlock(lines[row]!, middle, center, { ...words, anchor: 'middle' }, attributes));
      sheet.hits.push({ target, text, x: middle - wideBox / 2, y: center - high / 2, w: wideBox, h: high });
    });
  };

  const drawGroups = (from: number): void => {
    const outwards = namesSide === 'left' || namesSide === 'top' ? -1 : 1;
    const start = plot.line + outwards * from;
    const end = start + outwards * groupDepth;
    for (const group of groups) {
      const [low, high] = lying ? [box.y, box.y + box.h] : [box.x, box.x + box.w];
      const outer = ((chart.xReverse ? -1 : 1) * plot.slot) / 2;
      const first = within(plot.rowAt(group.from) - outer, low, high);
      const last = within(plot.rowAt(group.to - 1) + outer, low, high);
      for (const at of [first, last]) {
        sheet.behind.push(lying ? lineMark([plot.line, at], [end, at], sheet.axis, sheet.hair) : lineMark([at, plot.line], [at, end], sheet.axis, sheet.hair));
      }
      const middle = (first + last) / 2;
      const center = start + outwards * size * (0.15 + (CHART_LINE * group.lines.length) / 2);
      const look = { ...words, anchor: 'middle' } as const;
      sheet.labels.push(lying ? textUpwards(group.lines[0]!, [center, middle], look) : textBlock(group.lines, middle, center, look));
    }
  };

  const draw = (): void => {
    const each = days && long(dayName(chart, days[0]!, sheet.locale)) + size * 1.5;
    const ticks = days && namedDays(chart, days, box.w, each!);
    const { every } = naming;
    const cuts = ticks ?? scales.across?.ticks ?? Array.from({ length: Math.floor(slots / every) + 1 }, (_, i) => (i * every) / slots);
    drawFrame(sheet, plot, cuts.map(plot.acrossAt));
    drawNumbers();
    if (showsNames && ticks) {
      const y = plot.line + (namesFar ? -1 : 1) * (gap + size * 0.6);
      for (const day of ticks) sheet.labels.push(textBlock([dayName(chart, day, sheet.locale)], plot.acrossAt(day), y, { ...words, anchor: 'middle' }));
    } else if (set) {
      drawNames(set);
    }
    if (groups.length > 0) drawGroups(namesFar && set?.turned ? gap : nameDepth);
    drawTitles(sheet, box, titles, ({ part }) => {
      if (part === 'y2Title') return rightNumbered ? rightSpace : 0;
      if (part === 'yTitle') return titleFar === numbersFar ? numberSpace : 0;
      if (scattered) return chart.xLabels === false || namesFar ? 0 : size * CHART_LINE + gap;
      return nameDepth + groupDepth + (lying ? 0 : tableHeight);
    });
    if (table) drawTable(sheet, tableTakes, { left: box.x, right: box.x + box.w, top: box.y + box.h + (namesFar ? 0 : nameDepth + groupDepth) });
  };
  return { plot, draw };
}

/** The names over runs of rows, each up to the row the next one starts at. */
function groupsOf(sheet: Sheet, slot: number, lying: boolean): { from: number; to: number; lines: string[] }[] {
  const { chart, size, measure } = sheet;
  const starts = Object.keys(chart.groups ?? {}).map(Number).sort((a, b) => a - b);
  return starts.map((from, i) => {
    const to = starts[i + 1] ?? chart.categories.length;
    return { from, to, lines: setInLines(chart.groups![from]!, slot * (to - from), lying ? 1 : 4, (line) => measure(line, size)) };
  });
}

/** What stands at the end of each line instead of a legend: its name, and its last value where the line has labels. */
export function endNames(sheet: Sheet): string[][] {
  const { chart, size } = sheet;
  return chart.series.map((series, i) => {
    const name = clipLine(series.name, sheet.width / 5, (line) => sheet.measure(line, size, true));
    const last = series.values.findLastIndex((value) => value !== null);
    const value = last < 0 ? undefined : labelWords(chart, i, last, sheet.locale)?.join(' ');
    return value ? [name, value] : [name];
  });
}
