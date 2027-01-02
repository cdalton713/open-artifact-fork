/** Columns and bars, side by side or stacked, with their labels. A waterfall and a funnel are bars that start elsewhere. */

import { placeBarLabel } from './labels.ts';
import { standsOut } from './look.ts';
import { DEFAULT_CHART_GAP, type ChartSeriesSpec, type ChartSpec } from './model.ts';
import type { Plot } from './plot.ts';
import { lineMark, num, pathMark, pointAttributes, rectMark, within, type Box, type Point, type Sheet } from './sheet.ts';
import { drawnSeries, errorOf, isDense, isStacked, isWaterfall, labelPlace, onRight, pointColor, seriesKind, type Span } from './shown.ts';
import { askedColor, drawValueLabel, setValueLabel } from './value-labels.ts';

/** Depth of a tilted bar, in widths of its front. */
const DEPTH = 0.4;
/** How much of its depth such a bar rises. */
export const RISE = 0.6;

export interface DrawnBar {
  series: number;
  row: number;
  box: Box;
  fill: string;
}

export interface BarLayout {
  /** The series drawn as bars; those that share a stack stand in the same place of a slot. */
  series: number[];
  places: Map<number, number>;
  breadth: number;
  /** From one place in the slot to the next. */
  pitch: number;
  depth: number;
}

export const isBar = (chart: ChartSpec, series: ChartSeriesSpec): boolean => /column|bar/.test(seriesKind(chart, series));

/** The share of a bar the next one covers; negative for space between them. */
export const barOverlap = (chart: ChartSpec): number => (chart.overlap ?? (chart.align === 'center' ? 0 : -8)) / 100;

export function layBars(chart: ChartSpec, slot: number): BarLayout {
  const series = drawnSeries(chart).filter((i) => isBar(chart, chart.series[i]!));
  const stack = series.find((i) => isStacked(chart, chart.series[i]!));
  const leaders = [...new Set(series.map((i) => (isStacked(chart, chart.series[i]!) ? stack! : i)))];
  const places = new Map(series.map((i) => [i, leaders.indexOf(isStacked(chart, chart.series[i]!) ? stack! : i)]));
  const count = Math.max(1, leaders.length);
  const overlap = leaders.length < series.length ? 0 : barOverlap(chart);
  const least = chart.align === 'center' ? 2 : Math.min(slot / count, 2);
  const breadth = Math.max(least, slot / (count - (count - 1) * overlap + (chart.gap ?? DEFAULT_CHART_GAP) / 100));
  return { series, places, breadth, pitch: breadth * (1 - overlap), depth: chart.tilt === undefined || series.length === 0 ? 0 : breadth * DEPTH };
}

export function drawBars(sheet: Sheet, plot: Plot, spans: readonly (readonly (Span | null)[])[]): DrawnBar[] {
  const { chart, size } = sheet;
  const { box, lying } = plot;
  const { series: bars, places, breadth, pitch } = layBars(chart, plot.slot);
  const { depth } = plot;
  const [low, high] = lying ? [box.x, box.x + box.w] : [box.y, box.y + box.h];
  const reach = (value: number, right: boolean): number => within(plot.valueAt(value, right), low, high);
  const count = new Set(places.values()).size;
  const drawn: DrawnBar[] = [];

  /** Where a value's bar starts and ends along its axis, and its middle across it. */
  const lie = (series: number, row: number): { from: number; to: number; middle: number } | undefined => {
    const span = spans[series]![row];
    if (!span) return undefined;
    const right = onRight(chart, chart.series[series]!);
    const place = places.get(series)! - (count - 1) / 2;
    return { from: reach(span.from, right), to: reach(span.to, right), middle: plot.rowAt(row) + (chart.xReverse ? -place : place) * pitch };
  };

  if (chart.waterfall === 'joined' && isWaterfall(chart) && !isDense(chart)) drawJoints();
  for (const series of bars) {
    const settings = chart.series[series]!;
    chart.categories.forEach((_, row) => {
      const bar = lie(series, row);
      if (!bar || !sheet.reveals(series, row)) return;
      const [start, length] = [Math.min(bar.from, bar.to), Math.abs(bar.to - bar.from)];
      const across = bar.middle - breadth / 2;
      const front: Box = lying ? { x: start, y: across, w: length, h: breadth } : { x: across, y: start, w: breadth, h: length };
      const fill = pointColor(chart, series, row);
      const edge = settings.points?.[row]?.edgeColor ?? settings.edgeColor;
      const attributes = pointAttributes(series, row);
      if (depth > 0) drawSides(front, fill, attributes);
      sheet.marks.push(rectMark(front, { fill, ...(edge !== undefined && { stroke: edge, width: settings.width ?? sheet.hair }) }, attributes));
      drawn.push({ series, row, box: front, fill });
      drawErrorBar(sheet, plot, series, row, spans[series]![row]!, bar.middle);
    });
  }
  /** Middle of the last label on each side of a stack. */
  const stackLabels = new Map<string, number>();
  for (const series of bars) for (const { row, fill } of drawn.filter((bar) => bar.series === series)) drawLabel(series, row, fill);
  return drawn;

  function drawSides(front: Box, fill: string, attributes: string): void {
    const [right, bottom] = [front.x + front.w, front.y + front.h];
    const back = `l${num(depth)} ${num(-depth * RISE)}`;
    const side = `M${num(right)} ${num(front.y)}${back}v${num(front.h)}L${num(right)} ${num(bottom)}Z`;
    const top = `M${num(front.x)} ${num(front.y)}${back}h${num(front.w)}L${num(right)} ${num(front.y)}Z`;
    for (const [d, shade] of [[side, '#00000040'], [top, '#ffffff40']] as const) {
      sheet.marks.push(pathMark(d, { fill }, attributes), pathMark(d, { fill: shade }, attributes));
    }
  }

  /** From where the last bar of a row ends to the next row that has one. */
  function drawJoints(): void {
    let last: { row: number; to: number; middle: number } | undefined;
    chart.categories.forEach((_, row) => {
      for (const series of bars) {
        const bar = lie(series, row);
        if (!bar || !sheet.reveals(series, row)) continue;
        if (last && last.row !== row) {
          const way = (Math.sign(bar.middle - last.middle) * breadth) / 2;
          const [start, end] = [last.middle + way, bar.middle - way];
          sheet.marks.push(lying ? lineMark([last.to, start], [last.to, end], sheet.joint, sheet.hair) : lineMark([start, last.to], [end, last.to], sheet.joint, sheet.hair));
        }
        last = { row, to: bar.to, middle: bar.middle };
      }
    });
  }

  function drawLabel(series: number, row: number, fill: string): void {
    const settings = chart.series[series]!;
    const label = setValueLabel(sheet, series, row);
    if (!label) return;
    const { from, to, middle } = lie(series, row)!;
    const span = lying ? label.w : label.h;
    const stacked = isStacked(chart, settings);
    const waterfall = isWaterfall(chart);
    if (stacked && !waterfall && !sheet.centered && Math.abs(to - from) < span * 0.8 && settings.points?.[row]?.label === undefined) return;
    const right = onRight(chart, settings);
    const asked = askedColor(chart, series, row);
    const shifted = settings.points?.[row]?.shift !== undefined;
    const place = labelPlace(chart, settings, row);
    const valueEnd = spans[series]![row]!.to;
    const buried = stacked && !waterfall && bars.some((other) => other > series && isStacked(chart, chart.series[other]!) && spans[other]![row]?.from === valueEnd);
    const fixed = shifted || asked?.length !== 7 || standsOut(asked, chart.plotColor);
    const mayLeave =
      chart.xLabels !== false &&
      chart.tilt === undefined &&
      (count === 1 || barOverlap(chart) < 0.5) &&
      !chart.series.some((other) => seriesKind(chart, other) === 'area');
    // Beyond a bar that ends where a reversed axis starts there are only the names.
    const scale = (right && plot.scales.right) || plot.scales.left;
    const atStart = plot.isReversed(right) && scale.along(valueEnd) <= 0 && (place === 'outside' || !(stacked || sheet.centered));
    const way = Math.sign(to - from) || (lying !== atStart ? 1 : -1);
    const side = `${row} ${way}`;
    const { at, state } = placeBarLabel({
      from,
      to,
      way,
      span,
      gap: size * (lying ? 0.35 : 0.15),
      place: place === 'inside' || place === 'center' || place === 'below' ? place : 'outside',
      lengthwise: lying,
      holds: stacked || sheet.centered,
      previous: shifted ? undefined : stackLabels.get(side),
      leaves: (inBar) => asked !== undefined && !standsOut(asked, sheet.ground) && !buried && (inBar || (mayLeave && !fixed)),
    });
    if (stacked && !waterfall) stackLabels.set(side, at);
    const beneath = drawn.findLast((bar) => bar.row === row && places.get(bar.series) === places.get(series) && covers(bar.box, at));
    const spot: Point = lying ? [at, middle] : [middle, at];
    const under = state === 'inside' ? fill : state === 'pushed' ? beneath?.fill : undefined;
    const aside = at - (from + to) / 2;
    drawValueLabel(sheet, label, { x: spot[0], y: spot[1], under, recolored: state === 'left', belongsTo: lying ? [to, middle] : [middle, to], ...(state !== 'inside' && { fromMiddle: lying ? [aside, 0] : [0, aside] }) });
  }

  function covers(bar: Box, at: number): boolean {
    return lying ? at >= bar.x && at <= bar.x + bar.w : at >= bar.y && at <= bar.y + bar.h;
  }
}

/** The line that shows how far a value may be off, with a cap at each end. */
export function drawErrorBar(sheet: Sheet, plot: Plot, series: number, row: number, span: Span, middle: number): void {
  const { chart, size, hair } = sheet;
  const settings = chart.series[series]!;
  const [below, above] = errorOf(chart, settings, row);
  if (below === 0 && above === 0) return;
  const right = onRight(chart, settings);
  const { box, lying } = plot;
  const [low, high] = lying ? [box.x, box.x + box.w] : [box.y, box.y + box.h];
  const [start, end] = [span.to - below, span.to + above].map((value) => within(plot.valueAt(value, right), low, high)) as [number, number];
  if (start === end) return;
  const cap = size / 5;
  const at = (along: number, across: number): Point => (lying ? [along, across] : [across, along]);
  const [color, width] = [settings.errorColor ?? sheet.ink, settings.errorWidth ?? hair];
  sheet.marks.push(
    lineMark(at(start, middle), at(end, middle), color, width),
    ...[start, end].map((tip) => lineMark(at(tip, middle - cap), at(tip, middle + cap), color, width)),
  );
}
