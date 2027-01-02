/** Lines, areas and the points of a scatter chart: their marks, and labels that keep clear of them. */

import { drawErrorBar, type DrawnBar } from './bars.ts';
import { rowDays } from './dates.ts';
import { CHART_LINE } from './labels.ts';
import { standsOut } from './look.ts';
import { markerMark } from './markers.ts';
import { scatterPositions, seriesColor, type ChartSpec } from './model.ts';
import { endNames, type Plot } from './plot.ts';
import { greatest, nameAttributes, num, pair, pathMark, pointAttributes, textBlock, type Box, type Point, type Sheet } from './sheet.ts';
import { bubbleSizes, drawsLine, drawsMarkers, drawsTrend, isStacked, labelPlace, legendPlace, onRight, seriesKind, type Span } from './shown.ts';
import { dashOf, lineWidth, markerSize } from './strokes.ts';
import { trendPoints } from './trend.ts';
import { drawValueLabel, setValueLabel, type ValueLabel } from './value-labels.ts';

type Spans = readonly (readonly (Span | null)[])[];

/** One value as a place on the plot. */
interface Spot {
  row: number;
  x: number;
  y: number;
  /** Where the area under it starts. */
  base: number;
  /** Half the width of its mark, which labels keep off even where it is not drawn. */
  radius: number;
  marked: boolean;
  onScale: boolean;
}

/** How large a bubble is drawn for a value: the greatest value in the chart gets the full width. */
export function bubbleRadii(chart: ChartSpec, shorterSide: number): (value: number) => number {
  const width = chart.bubbleDiameter ?? (shorterSide * (chart.bubbleScale ?? 100)) / 400;
  const largest = greatest(chart.series.flatMap(({ sizes, values }) => (sizes ? values.map((value) => value ?? 0) : [])));
  return (value) => {
    if (value <= 0) return 0;
    const share = value / largest;
    return (width / 2) * (chart.bubbleBy === 'width' ? share : Math.sqrt(share));
  };
}

const onAxis = (share: number): boolean => share > -1e-9 && share < 1 + 1e-9;

/** The values of a series in runs: a missing value ends one, unless the chart joins them. */
function runsOf(sheet: Sheet, plot: Plot, spans: Spans, index: number): Spot[][] {
  const { chart } = sheet;
  const series = chart.series[index]!;
  const right = onRight(chart, series);
  const scale = (right && plot.scales.right) || plot.scales.left;
  const sizes = bubbleSizes(chart, index);
  const radiusOf = bubbleRadii(chart, Math.min(sheet.width, sheet.height));
  const marked = drawsMarkers(chart, series);
  const joins = chart.kind === 'scatter' || chart.blanks === 'join';
  const isArea = seriesKind(chart, series) === 'area';
  const { across } = plot.scales;
  const places = across && scatterPositions(chart);
  /** A point has no place at or below zero on a logarithmic axis; an area goes down to the axis there. */
  const fits = (span: Span, row: number): boolean => (isArea || !scale.log || span.to > 0) && !(across?.log && places![row]! <= 0);
  const runs: Spot[][] = [[]];
  spans[index]!.forEach((span, row) => {
    if (span && sheet.reveals(index, row) && fits(span, row)) {
      const inside = !across || onAxis(across.along(places![row]!));
      const radius = sizes ? radiusOf(sizes.values[row] ?? 0) : markerSize(sheet, series) / 2;
      runs.at(-1)!.push({ row, x: plot.rowAt(row), y: plot.valueAt(span.to, right), base: plot.valueAt(span.from, right), radius, marked: marked && !isArea, onScale: inside && onAxis(scale.along(span.to)) });
    } else if (!joins && runs.at(-1)!.length > 0) {
      runs.push([]);
    }
  });
  for (const run of runs) if (run.length === 1) run[0]!.marked = true;
  return runs.filter((run) => run.length > 0);
}

const straight = (points: readonly Point[]): string => `M${points.map(pair).join('L')}`;

/** A curve through the points that leaves each of them in the direction of its neighbours. */
function curved(points: readonly Point[]): string {
  const at = (i: number): Point => points[Math.max(0, Math.min(points.length - 1, i))]!;
  const handle = (i: number, way: number): Point => {
    const [before, after] = [at(i - 1), at(i + 1)];
    return [at(i)[0] + (way * (after[0] - before[0])) / 6, at(i)[1] + (way * (after[1] - before[1])) / 6];
  };
  return `M${pair(at(0))}${points.slice(1).map((point, i) => `C${pair(handle(i, 1))} ${pair(handle(i + 1, -1))} ${pair(point)}`).join('')}`;
}

/** Shows only what of a mark lies in the plot. */
const inPlot = ({ x, y, w, h }: Box, mark: string): string =>
  `<svg x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" viewBox="${num(x)} ${num(y)} ${num(w)} ${num(h)}">${mark}</svg>`;

export function drawLine(sheet: Sheet, plot: Plot, spans: Spans, index: number, bars: readonly DrawnBar[]): void {
  const { chart, marks } = sheet;
  const series = chart.series[index]!;
  if (!sheet.reveals(index)) return;
  const isArea = seriesKind(chart, series) === 'area';
  const color = seriesColor(chart, index);
  const width = lineWidth(sheet, series);
  const attributes = pointAttributes(index);
  const runs = runsOf(sheet, plot, spans, index);
  const put = (mark: string, spots: readonly Spot[]): void => void marks.push(spots.every((spot) => spot.onScale) ? mark : inPlot(plot.box, mark));

  for (const run of runs) {
    const tops = run.map(({ x, y }): Point => [x, y]);
    if (isArea) {
      const bases = run.map(({ x, base }): Point => [x, base]).reverse();
      const edge = series.edgeColor === undefined ? {} : { stroke: series.edgeColor, width: series.width ?? sheet.hair };
      put(pathMark(`${straight([...tops, ...bases])}Z`, { fill: color, ...edge }, attributes), run);
    } else if (run.length > 1 && drawsLine(chart, series)) {
      const d = series.smooth ? curved(tops) : straight(tops);
      put(pathMark(d, { stroke: color, width, dash: dashOf(series, width) }, `${attributes} stroke-linejoin="round" stroke-linecap="${dashOf(series, width) ? 'butt' : 'round'}"`), run);
    }
  }
  for (const spot of runs.flat()) {
    drawErrorBar(sheet, plot, index, spot.row, spans[index]![spot.row]!, spot.x);
    if (!spot.marked || spot.radius <= 0 || (!isArea && !spot.onScale)) continue;
    const own = series.points?.[spot.row];
    const edge = own?.edgeColor ?? series.edgeColor;
    const edgeWidth = bubbleSizes(chart, index) ? (series.width ?? sheet.hair) : sheet.hair;
    const paint = { fill: own?.color ?? series.markerColor ?? color, ...(edge !== undefined && { stroke: edge, width: edgeWidth }) };
    marks.push(markerMark(series, [spot.x, spot.y], spot.radius, paint, pointAttributes(index, spot.row)));
  }
  drawLabels(sheet, plot, spans, index, runs, bars);
}

/** The curve that follows a series, clipped to the plot. */
export function drawTrend(sheet: Sheet, plot: Plot, spans: Spans, index: number): void {
  const { chart, hair } = sheet;
  const series = chart.series[index]!;
  if (!drawsTrend(chart, series) || !sheet.reveals(index)) return;
  const right = onRight(chart, series);
  const { across } = plot.scales;
  const rows = chart.categories.length;
  const beside = plot.rowAt(0) > plot.box.x + 0.01 && plot.rowAt(0) < plot.box.x + plot.box.w - 0.01 ? 0.5 : 0;
  const days = rowDays(chart);
  const places = days ?? (across ? scatterPositions(chart) : undefined);
  /** Rows without a place of their own count from 1, so that a logarithm of the first exists. */
  const ends = across ? ([across.min, across.max] as const) : days ? ([days[0]!, days.at(-1)!] as const) : ([1 - beside, rows + beside] as const);
  const isIn = (x: number): boolean => !across || (x >= across.min && x <= across.max);
  const points = spans[index]!.flatMap((span, row) => (span && isIn(places?.[row] ?? 0) ? [[places ? places[row]! : row + 1, span.to] as const] : []));
  const path = trendPoints(points, series, ends, across?.log).map(([x, y]): Point => [places ? plot.acrossAt(x) : plot.rowAt(x - 1), plot.valueAt(y, right)]);
  if (path.length < 2) return;
  const width = series.trendWidth ?? 2 * hair;
  const dash = series.trendDashed === false ? undefined : `${num(3 * width)} ${num(2 * width)}`;
  sheet.marks.push(inPlot(plot.box, pathMark(straight(path), { stroke: series.trendColor ?? seriesColor(chart, index), width, dash }, pointAttributes(index))));
}

const overlaps = (a: Box, b: Box): boolean =>
  Math.abs(a.x + a.w / 2 - b.x - b.w / 2) < (a.w + b.w) / 2 && Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < 0.4 * (a.h + b.h);

/** Places the values of a line, an area or a scatter chart beside their points, clear of the line itself, of bars, of names and of other labels. */
function drawLabels(sheet: Sheet, plot: Plot, spans: Spans, index: number, runs: readonly Spot[][], bars: readonly DrawnBar[]): void {
  const { chart, size, centered } = sheet;
  const series = chart.series[index]!;
  const isArea = seriesKind(chart, series) === 'area';
  const named = legendPlace(chart) === 'end' ? runs.at(-1)?.at(-1)?.row : undefined;
  for (const run of runs) {
    for (const [i, spot] of run.entries()) {
      const { row, x, y, radius } = spot;
      const label = row === named || (!isArea && !spot.onScale) ? undefined : setValueLabel(sheet, index, row);
      if (!label) continue;
      const belongsTo: Point = [x, y];
      const place = labelPlace(chart, series, row);
      if (isArea && isStacked(chart, series)) {
        drawValueLabel(sheet, label, { x, y: (y + spot.base) / 2, under: seriesColor(chart, index) });
      } else if (place === 'left' || place === 'right') {
        const way = place === 'right' ? 1 : -1;
        drawValueLabel(sheet, label, { x: x + way * (radius + size * 0.3), y, anchor: way > 0 ? 'start' : 'end', belongsTo });
      } else {
        const others = chart.series.flatMap((other, k) => {
          const span = k === index || /column|bar/.test(seriesKind(chart, other)) ? undefined : spans[k]![row];
          return span ? [plot.valueAt(span.to, onRight(chart, other))] : [];
        });
        const around: Around = {
          near: [run[i + 1], run[i - 1]].filter((one) => one !== undefined),
          lined: drawsLine(chart, series),
          width: lineWidth(sheet, series),
          smooth: series.smooth === true,
          movable: !isArea && series.points?.[row]?.shift === undefined,
          others,
          bars,
          taken: sheet.taken,
          centered,
          em: size,
        };
        const at = place === 'center' ? belongsTo : clearPlace(label, spot, place === 'outside' ? [-1, 1] : [1, -1], plot, around);
        drawValueLabel(sheet, label, { x: at[0], y: at[1], under: barAt(bars, at)?.fill, belongsTo });
      }
    }
  }
}

/** What a label above or below a point has to keep clear of. */
interface Around {
  /** The points before and after it on its line. */
  near: readonly Spot[];
  lined: boolean;
  width: number;
  smooth: boolean;
  /** It may leave the place straight above or below its point. */
  movable: boolean;
  /** How high the other lines run at its row. */
  others: readonly number[];
  bars: readonly DrawnBar[];
  taken: readonly Box[];
  centered: boolean;
  em: number;
}

const barAt = (bars: readonly DrawnBar[], [x, y]: Point): DrawnBar | undefined =>
  bars.findLast(({ box }) => x > box.x && x < box.x + box.w && y > box.y && y < box.y + box.h);

/**
 * The middle of a label by its point: on the first of the two `ways` it is clear on,
 * or, where its line or the names run through it, on the nearest free place around.
 */
function clearPlace(label: ValueLabel, spot: Spot, ways: readonly number[], plot: Plot, around: Around): Point {
  const { w, h } = label;
  const { x, y, radius } = spot;
  const { near, bars, em } = around;
  const { box } = plot;
  const gap = h / 2 + radius + em * 0.1;
  /** The height of the line towards a neighbour, some way from the point. */
  const lineAt = (to: Spot, away: number): number => y + (to.y - y) * Math.min(1, away / Math.abs(to.x - x));

  const crossesLine = (middle: number): boolean =>
    around.lined &&
    near.some((to) => {
      const edge = lineAt(to, 0.45 * w);
      return Math.min(y, edge) < middle + 0.3 * h && Math.max(y, edge) > middle - 0.3 * h;
    });
  const crossesNames = (middle: number): boolean => plot.names !== undefined && middle > plot.names[0] - 0.3 * h && middle < plot.names[1] + 0.3 * h;
  const crossesTop = ([left, middle]: Point): boolean => bars.some((bar) => left > bar.box.x && left < bar.box.x + bar.box.w && Math.abs(middle - bar.box.y) < 0.4 * h);
  const isTaken = ([left, middle]: Point): boolean => around.taken.some((other) => overlaps(other, { x: left - w / 2, y: middle - h / 2, w, h }));

  const straight = ways.map((way): Point => [x, y + way * gap]);
  const usual = straight.find((at) => !crossesLine(at[1]) && (around.centered || !(crossesTop(at) || isTaken(at)))) ?? straight[0]!;
  const inNames = crossesNames(usual[1]);
  if (!around.movable || !around.lined || !(inNames || crossesLine(usual[1]))) return usual;

  const isFree = (at: Point): boolean => {
    const [left, middle] = at;
    if (left !== x && (left - w / 2 < box.x || left + w / 2 > box.x + box.w)) return false;
    if (middle < box.y || middle > box.y + box.h) return false;
    if (barAt(bars, at)?.fill !== barAt(bars, usual)?.fill) return false;
    if (bars.some((bar) => middle > bar.box.y && middle < bar.box.y + bar.box.h && [bar.box.x, bar.box.x + bar.box.w].some((side) => Math.abs(side - left) < w / 2))) return false;
    if (crossesNames(middle) || crossesTop(at) || isTaken(at)) return false;
    if (near.some((to) => Math.abs(to.x - left) < Math.abs(x - left) || (Math.abs(to.x - left) <= w && Math.abs(to.y - middle) <= gap + h))) return false;
    return !around.others.some((other) => Math.abs(other - middle) < Math.abs(y - middle));
  };
  /** Further out, and to a side, until the line passes under it. */
  const pushedOut = ways.flatMap((way) =>
    [0, -0.25, 0.25, -0.5, 0.5]
      .map((share): Point => {
        const rise = greatest(near.map((to) => (lineAt(to, w / 2 + share * w * Math.sign(to.x - x)) - y) * way));
        return [share * w, Math.max(0, rise + 0.4 * h + around.width - gap)];
      })
      .filter(([, more]) => more <= 2 * em)
      .sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
      .map(([aside, more]): Point => [x + aside, y + way * (gap + more)]),
  );
  /** Beside a steep line, off the names. */
  const beside = near.flatMap((to): Point[] => {
    const run = h * Math.abs((to.x - x) / (to.y - y));
    return inNames && run <= em ? [[x + Math.sign(to.x - x) * (w / 2 + radius + run), y + Math.sign(to.y - y) * 0.45 * h]] : [];
  });
  return (around.smooth ? [...pushedOut, ...beside] : [...beside, ...pushedOut]).find(isFree) ?? usual;
}

/** Writes each line's name where it ends, one below the other where they would touch. */
export function drawEndNames(sheet: Sheet, plot: Plot, spans: Spans): void {
  const { chart, size, measure, quiet, ground } = sheet;
  const words = endNames(sheet);
  const ends = chart.series.flatMap((series, i) => {
    const row = series.values.findLastIndex((value) => value !== null);
    const span = spans[i]?.[row];
    return span && sheet.reveals(i, row) ? [{ i, row, y: plot.valueAt(span.to, onRight(chart, series)) }] : [];
  });
  let bottom = -Infinity;
  for (const { i, row, y } of ends.sort((a, b) => a.y - b.y)) {
    const lines = words[i]!;
    const half = (lines.length * size * CHART_LINE) / 2;
    const middle = Math.max(y, bottom + half);
    bottom = middle + half;
    const color = seriesColor(chart, i);
    const look = { size, bold: true, color: standsOut(color, ground) ? color : quiet };
    const x = plot.rowAt(row) + size * 0.6;
    sheet.labels.push(textBlock(lines, x, middle, look, nameAttributes('series', i)));
    const high = size * CHART_LINE;
    lines.forEach((line, k) => {
      const target = k === 0 ? ({ part: 'series', index: i } as const) : ({ part: 'value', series: i, index: row } as const);
      sheet.hits.push({ target, text: k === 0 ? chart.series[i]!.name : line, x, y: middle - half + k * high, w: measure(line, size, true), h: high });
    });
  }
}
