/** The colors a chart can take on its slide, and the ways to spread them over its series or its slices. */

import {
  CHART_PALETTE,
  chartIsRound,
  composite,
  contrastRatio,
  drawnChartSeries,
  normalizeChartColor,
  rgbaToHex,
  toRgba,
  type ChartLook,
  type ChartPointSpec,
  type ChartSeriesSpec,
  type ChartSpec,
  type Rgba,
} from '@openartifactsai/slides-core';
import type { ChartPart } from './chart-parts.ts';

/** `deck` takes the colors in turn, `shades` one color ever lighter, `highlight` greys and one color. */
export type ChartColoring = 'deck' | 'shades' | 'highlight';
export const CHART_COLORINGS: readonly ChartColoring[] = ['deck', 'shades', 'highlight'];

export interface ChartPaints {
  /** What the series take in turn; the first is also the one that stands out. */
  colors: readonly string[];
  ink: string;
  ground: string;
}

/** A color has to differ this much from grey, from the ground and from the ones already taken. */
const TELLS_APART = { spread: 0.12, contrast: 1.6, distance: 0.3 } as const;
const ENOUGH = 4;

const channels = ({ r, g, b }: Rgba): [number, number, number] => [r / 255, g / 255, b / 255];

function distance(a: Rgba, b: Rgba): number {
  const from = channels(a);
  return Math.hypot(...channels(b).map((value, i) => value - from[i]!));
}

/** The deck's colors that can be told apart on a chart's ground, filled up with the usual chart colors. */
export function chartPaints(swatches: readonly string[], { ink, ground }: Pick<ChartLook, 'ink' | 'ground'>): ChartPaints {
  const behind = toRgba(ground) ?? { r: 255, g: 255, b: 255, a: 1 };
  const taken: { hex: string; color: Rgba }[] = [];
  for (const swatch of [...swatches, ...CHART_PALETTE]) {
    const hex = normalizeChartColor(swatch);
    const color = hex && toRgba(hex);
    if (!color || color.a < 1) continue;
    const parts = channels(color);
    if (Math.max(...parts) - Math.min(...parts) <= TELLS_APART.spread) continue;
    if (contrastRatio(color, behind) <= TELLS_APART.contrast) continue;
    if (taken.every((other) => distance(other.color, color) > TELLS_APART.distance)) taken.push({ hex, color });
  }
  const own = taken.map(({ hex }) => hex);
  return { colors: own.length < ENOUGH ? [...new Set([...own, ...CHART_PALETTE])] : own, ink, ground };
}

/** `color` laid over the ground with a share of its strength. */
function faded(color: string, ground: string, share: number): string {
  const over = toRgba(color)!;
  return rgbaToHex(composite({ ...over, a: Math.round(share * 255) / 255 }, toRgba(ground)!));
}

/** `count` colors, one of them in the color that stands out, the others in greys: one grey, or three in turn. */
function spotlight({ colors, ink, ground }: ChartPaints, count: number, on: number, oneGrey: boolean): string[] {
  return Array.from({ length: count }, (_, i) => {
    if (i === on) return colors[0]!;
    const step = (i > on ? i - 1 : i) % 3;
    return faded(ink, ground, oneGrey ? 0.22 : 0.18 + 0.16 * step);
  });
}

function spread(coloring: Exclude<ChartColoring, 'highlight'>, { colors, ground }: ChartPaints, count: number): string[] {
  if (coloring === 'deck') return Array.from({ length: count }, (_, i) => colors[i % colors.length]!);
  return Array.from({ length: count }, (_, i) => faded(colors[0]!, ground, 1 - (0.65 * i) / Math.max(1, count - 1)));
}

/** Three colors that show what a coloring looks like. */
export function coloringSample(coloring: ChartColoring, paints: ChartPaints): string[] {
  return coloring === 'highlight' ? spotlight(paints, 3, 1, false) : spread(coloring, paints, 3);
}

function withRowColors(series: ChartSeriesSpec, rows: number, colorOf: (row: number) => string | undefined): ChartSeriesSpec {
  const points: Record<number, ChartPointSpec> = {};
  for (let row = 0; row < rows; row++) {
    const { color: _color, ...point } = series.points?.[row] ?? {};
    const color = colorOf(row);
    if (color !== undefined || Object.keys(point).length > 0) points[row] = { ...point, ...(color !== undefined ? { color } : {}) };
  }
  return { ...series, points };
}

/** Whether a coloring goes over the values of one series instead of over the series. */
function colorsRows(chart: ChartSpec, coloring: ChartColoring, part: ChartPart | undefined): boolean {
  if (chartIsRound(chart) || part?.row !== undefined) return true;
  return coloring === 'highlight' && chart.series.length === 1 && chart.kind !== 'line' && chart.kind !== 'area';
}

function largestRow(series: ChartSeriesSpec | undefined): number {
  const values = (series?.values ?? []).map((value) => value ?? -Infinity);
  return values.indexOf(Math.max(...values));
}

/** The chart in new colors. `part` is what a highlight falls on, else the largest value or the last series. */
export function withColoring(chart: ChartSpec, coloring: ChartColoring, paints: ChartPaints, part?: ChartPart): ChartSpec {
  const rows = chart.categories.length;
  const count = chart.series.length;
  const plain = chart.series.map((series): ChartSeriesSpec => ({ ...series, fadeColor: undefined, markerColor: undefined }));

  if (!colorsRows(chart, coloring, part)) {
    const colors = coloring === 'highlight' ? spotlight(paints, count, part?.series ?? drawnChartSeries(chart).at(-1) ?? 0, false) : spread(coloring, paints, count);
    return { ...chart, series: plain.map((series, i) => withRowColors({ ...series, color: colors[i] }, rows, () => undefined)) };
  }

  const colored = part?.series ?? 0;
  if (coloring !== 'highlight') {
    const colors = spread(coloring, paints, rows);
    return { ...chart, series: plain.map((series, i) => withRowColors(series, rows, (row) => (i === colored ? colors[row] : undefined))) };
  }
  const on = part?.row ?? largestRow(chart.series[0]);
  const greys = spotlight(paints, count, count, count === 1);
  const slices = chartIsRound(chart) ? spotlight(paints, rows, on, false) : undefined;
  const colorOf = (row: number): string | undefined => slices?.[row] ?? (row === on ? paints.colors[0] : undefined);
  return { ...chart, series: plain.map((series, i) => withRowColors({ ...series, color: greys[i] }, rows, (row) => (i === colored ? colorOf(row) : undefined))) };
}
