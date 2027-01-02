/**
 * Draws a chart as an SVG string, sized to the slide-pixel box of its element,
 * and says where its parts are: labels a person can type over, and the boxes an
 * export puts them in.
 */

import { toRgba } from '../css/color.ts';
import { drawCartesian } from './cartesian.ts';
import { estimateTextWidth, type TextWidth } from './labels.ts';
import { drawLegend, drawTitle } from './legend.ts';
import { CHART_TEXT_SIZE, DARK_INK, chartTones } from './look.ts';
import type { ChartSeriesSpec, ChartSpec } from './model.ts';
import type { Plot } from './plot.ts';
import { drawRadar } from './radar.ts';
import { drawRound } from './round.ts';
import { esc, placedAt, type Box, type ChartLabelHit, type ChartValueLabel, type Sheet } from './sheet.ts';
import { isRadar, isRound } from './shown.ts';

export type { Box as ChartBox, ChartLabelHit, ChartValueLabel } from './sheet.ts';

export interface ChartRenderOptions {
  width: number;
  height: number;
  fontFamily?: string;
  fontSize?: number;
  ink?: string;
  /** The chart's words are bold where its settings do not say otherwise. */
  bold?: boolean;
  /** What the chart stands on, for labels that must read against it. White when it is left out or not a plain color. */
  ground?: string;
  /** How wide text is in the chart's font. Estimated when left out. */
  measure?: TextWidth;
  locale?: string;
  /** Optional build step filter (`0` = all visible; `1..N` reveals step-by-step). */
  buildStep?: number;
}

/** Where the parts of a drawn chart are, in px. */
export interface ChartLayout {
  width: number;
  height: number;
  plot: Box;
  title?: Box;
  legend?: Box;
  /** The ends and ticks of the axes; a pie has none. */
  scales?: Plot['scales'];
  naming?: Plot['naming'];
  /** Room below the plot that the labels of falling bars take before the names. */
  under?: number;
  labels: readonly ChartValueLabel[];
}

export interface RenderedChart {
  svg: string;
  hits: ChartLabelHit[];
  layout: ChartLayout;
}

/** The font family of a chart whose element names none. */
export const CHART_FONT = 'system-ui, -apple-system, sans-serif';

const SMALLEST = { width: 120, height: 80 } as const;

/** Which values a build step shows: by series, by row, or all of them. */
function revealedAt(chart: ChartSpec, step: number): Sheet['reveals'] {
  if (step <= 0) return () => true;
  if (chart.build === 'series') return (series) => series < step;
  if (chart.build === 'category') return (_, row) => row === undefined || row < step;
  return () => true;
}

function newSheet(chart: ChartSpec, options: ChartRenderOptions): Sheet {
  const width = Math.max(SMALLEST.width, Math.round(options.width));
  const height = Math.max(SMALLEST.height, Math.round(options.height));
  const size = options.fontSize ?? CHART_TEXT_SIZE;
  const ink = options.ink ?? DARK_INK;
  const ground = options.ground !== undefined && toRgba(options.ground) ? options.ground : '#ffffff';
  const centered = chart.align === 'center';
  const bold = options.bold ?? false;
  const widthOf = options.measure ?? estimateTextWidth;
  const margin = centered ? 0 : size * 0.4;
  return {
    chart,
    width,
    height,
    size,
    ink,
    bold,
    ground,
    ...chartTones(chart, { ink, ground }),
    hair: Math.max(1, size / 20),
    centered,
    locale: options.locale ?? 'en-US',
    measure: (text, em, heavy = bold) => widthOf(text, em, heavy),
    room: { x: margin, y: margin, w: width - 2 * margin, h: height - 2 * margin },
    placed: placedAt({ width, height }, chart.plot),
    behind: [],
    marks: [],
    labels: [],
    hits: [],
    valueLabels: [],
    taken: [],
    reveals: revealedAt(chart, options.buildStep ?? 0),
  };
}

/** Renders a {@link ChartSpec} into an SVG string and hit-testable label boxes. */
export function renderChartSvg(chart: ChartSpec, options: ChartRenderOptions): RenderedChart {
  const sheet = newSheet(chart, options);
  const { width, height } = sheet;
  const title = drawTitle(sheet);
  const legend = drawLegend(sheet, title);
  let plot: Box;
  let axes: Partial<Pick<Plot, 'scales' | 'naming' | 'under'>> = {};
  if (isRound(chart)) plot = drawRound(sheet);
  else ({ box: plot, ...axes } = isRadar(chart) ? drawRadar(sheet) : drawCartesian(sheet));

  const font = esc(options.fontFamily ?? CHART_FONT);
  const svg =
    `<svg data-chart="" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="display:block;width:100%;height:100%;overflow:visible;direction:ltr;font-family:${font}${options.bold ? ';font-weight:600' : ''}">` +
    [...sheet.behind, ...sheet.marks, ...sheet.labels].join('') +
    '</svg>';
  return { svg, hits: sheet.hits, layout: { width, height, plot, title, legend, scales: axes.scales, naming: axes.naming, under: axes.under, labels: sheet.valueLabels } };
}

export type { ChartSeriesSpec };
