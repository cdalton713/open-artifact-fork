/**
 * What a chart becomes in an office file, where a chart is made of columns of a
 * sheet: which columns there are, what each one stands for, and the drawing on
 * the slide they have to match. Waterfalls, funnels and totals, which such a
 * chart does not have, are built from stacked bars and lines without paint.
 */

import {
  chartBarOverlap,
  chartHasTable,
  chartHasTotals,
  chartIsFunnel,
  chartIsWaterfall,
  chartLabelPlace,
  chartLook,
  chartSeriesIsStacked,
  chartSeriesKind,
  chartSeriesOnRight,
  chartTones,
  chartValueSpans,
  drawnChartSeries,
  estimateTextWidth,
  renderChartSvg,
  type ChartKind,
  type ChartLayout,
  type ChartLook,
  type ChartSpec,
  type TextWidth,
} from '@openartifactsai/slides-core';
import type { WrittenFont } from './font-cuts.ts';

/** How the slide shows a chart. */
export interface ChartShown {
  /** The size of the drawing in px. */
  width: number;
  height: number;
  look?: ChartLook;
  /** The font of its words, by the name an office program knows it by. */
  typeface?: string;
  /** What its bold words are set in, where that is not simply the bold of `typeface`. */
  boldFace?: WrittenFont;
  /** Between 0 and 1. */
  opacity?: number;
  measure?: TextWidth;
}

/**
 * What a column of the sheet is for:
 * `values` shows a series; `room` lifts bars off the axis; `rest` is the part of
 * a series' bars on the other side of zero; `captions` carries the labels over
 * its bars; `totals` the sums over the stacks; `beside` keeps the place of a bar
 * that stands on the other axis; `data` is not drawn.
 */
export type ColumnUse = 'values' | 'room' | 'rest' | 'captions' | 'totals' | 'beside' | 'data';

export interface ChartColumn {
  use: ColumnUse;
  /** The series of the chart it belongs to. */
  series?: number;
  name: string;
  values: ReadonlyArray<number | null>;
  kind: ChartKind;
  right: boolean;
  stacked: boolean;
}

export interface ChartPlan {
  chart: ChartSpec;
  lang: string;
  columns: readonly ChartColumn[];
  look: ChartLook;
  tones: ReturnType<typeof chartTones>;
  layout: ChartLayout;
  /** The plot, and the ends of its value axis where it holds the labels under falling bars too. */
  plot: ChartLayout['plot'];
  ends?: { min: number; max: number };
  /** Width of a thin line in px. */
  hair: number;
}

const DEFAULT_SIZE = { width: 1120, height: 630 } as const;

/** A sum without the noise of adding fractions. */
const tidy = (value: number): number => Number(value.toPrecision(12));

type Values = Array<number | null>;

function seriesColumn(chart: ChartSpec, series: number, values: Values = chart.series[series]!.values): ChartColumn {
  const settings = chart.series[series]!;
  return {
    use: 'values',
    series,
    name: settings.name,
    values: chart.categories.map((_, row) => values[row] ?? null),
    kind: chartSeriesKind(chart, settings),
    right: chartSeriesOnRight(chart, settings),
    stacked: chartSeriesIsStacked(chart, settings),
  };
}

const helper = (use: ColumnUse, kind: ChartKind, values: Values, more: Partial<ChartColumn> = {}): ChartColumn => ({
  use,
  name: '',
  values,
  kind,
  right: false,
  stacked: false,
  ...more,
});

const funnelSizes = (chart: ChartSpec): number[] => chart.categories.map((_, row) => Math.abs(chart.series[0]!.values[row] ?? 0));
/** What the widest bar of a funnel stands for, which is as wide as the plot. */
export const funnelWidth = (chart: ChartSpec): number => Math.max(0, ...funnelSizes(chart)) || 1;

function funnelColumns(chart: ChartSpec): ChartColumn[] {
  const sizes = funnelSizes(chart);
  const widest = funnelWidth(chart);
  return [
    helper('room', 'bar', sizes.map((size) => tidy((widest - size) / 2)), { stacked: true }),
    { ...seriesColumn(chart, 0, chart.series[0]!.values.map((value) => (value === null ? null : Math.abs(value)))), stacked: true },
  ];
}

/** Whether the labels of a waterfall's bars stand past them, where stacked bars have no place for one. */
const captioned = (chart: ChartSpec, series: number): boolean =>
  chart.kind === 'column' &&
  (chart.series[series]!.labels ?? chart.labels ?? 'none') !== 'none' &&
  chartLabelPlace(chart, chart.series[series]) === 'outside';

function waterfallColumns(chart: ChartSpec): ChartColumn[] {
  const spans = chartValueSpans(chart);
  const shown = drawnChartSeries(chart);
  const rows = chart.categories.map((_, row) => row);
  const room = rows.map((row) => {
    const ends = shown.flatMap((series) => {
      const span = spans[series]![row];
      return span ? [span.from, span.to] : [];
    });
    return ends.length === 0 ? null : tidy(Math.max(0, Math.min(...ends)) + Math.min(0, Math.max(...ends)));
  });
  const bars: ChartColumn[] = [];
  const rests: ChartColumn[] = [];
  const captions: ChartColumn[] = [];
  for (const series of shown) {
    const ends = rows.map((row) => {
      const span = spans[series]![row];
      return span ? { low: Math.min(span.from, span.to), high: Math.max(span.from, span.to) } : null;
    });
    const part = (of: (low: number, high: number) => number | null): Values =>
      ends.map((end) => {
        const value = end && of(end.low, end.high);
        return value === null ? null : tidy(value);
      });
    bars.push(seriesColumn(chart, series, part((low, high) => (high > 0 ? high - Math.max(0, low) : low - high))));
    const rest = part((low, high) => (low < 0 && high > 0 ? low : null));
    if (rest.some((value) => value !== null)) rests.push(helper('rest', chart.kind, rest, { series, stacked: true }));
    if (captioned(chart, series)) captions.push(helper('captions', 'line', part((_, high) => high), { series }));
  }
  return [helper('room', chart.kind, room, { stacked: true }), ...bars, ...rests, ...captions];
}

/** Keeps columns on both axes side by side: an office program lays each axis out for itself, one over the other. */
function withBesides(chart: ChartSpec, columns: readonly ChartColumn[]): ChartColumn[] {
  const bars = columns.filter((column) => column.use === 'values' && column.kind === 'column');
  const clash = bars.some((column) => column.right) && bars.some((column) => !column.right) && !bars.some((column) => column.stacked);
  if (!clash || chartHasTable(chart)) return [...columns];
  const empty = chart.categories.map(() => null);
  return columns.flatMap((column) => (bars.includes(column) ? [column, helper('beside', 'column', empty, { right: !column.right })] : [column]));
}

/** The columns of the chart's sheet, after the one with the names of the rows. */
export function chartColumns(chart: ChartSpec): ChartColumn[] {
  if (chartIsFunnel(chart)) return funnelColumns(chart);
  if (chartIsWaterfall(chart)) return waterfallColumns(chart);
  const shown = new Set(drawnChartSeries(chart));
  const columns = chart.series.map((_, series): ChartColumn => {
    const column = seriesColumn(chart, series);
    return shown.has(series) ? column : { ...column, use: 'data' };
  });
  if (chartHasTotals(chart)) {
    const sums = chart.categories.map((_, row) =>
      tidy(columns.reduce((sum, column) => (column.stacked ? sum + (column.values[row] ?? 0) : sum), 0)),
    );
    columns.push(helper('totals', chart.kind === 'bar' ? 'bar' : 'line', sums, { name: 'Total', stacked: chart.kind === 'bar' }));
  }
  return withBesides(chart, columns);
}

/**
 * Lays a chart out as the slide draws it and says what its file holds. The
 * table under a waterfall would list its helper columns, so it has none there.
 */
export function planChart(spec: ChartSpec, lang: string, { width, height, look = chartLook([]), measure = estimateTextWidth }: ChartShown = DEFAULT_SIZE): ChartPlan {
  const chart = chartIsWaterfall(spec) ? { ...spec, table: undefined } : spec;
  const { layout } = renderChartSvg(chart, {
    width,
    height,
    fontSize: look.size,
    ink: look.ink,
    bold: look.bold,
    ground: look.ground,
    locale: lang,
    measure,
  });
  return { chart, lang, columns: chartColumns(chart), look, tones: chartTones(chart, look), layout, ...plotWithLabels(chart, layout), hair: Math.max(1, look.size / 20) };
}

/** An office program draws labels only in the plot, so an axis without numbers reaches as far down as the labels under its bars. */
function plotWithLabels(chart: ChartSpec, { plot, scales, under = 0 }: ChartLayout): Pick<ChartPlan, 'plot' | 'ends'> {
  const scale = scales?.left;
  if (under <= 0 || chart.yLabels !== false || !scale || scale.log || scales.right) return { plot };
  const lying = chart.kind === 'bar';
  const more = ((scale.max - scale.min) * under) / (lying ? plot.w : plot.h);
  return {
    plot: lying ? { ...plot, x: plot.x - under, w: plot.w + under } : { ...plot, h: plot.h + under },
    ends: { min: scale.min - more, max: scale.max },
  };
}

/** The columns drawn together: by one axis and in one form, in the order they lie over each other. */
export function columnGroups(columns: readonly ChartColumn[]): Array<{ kind: ChartKind; right: boolean; places: number[] }> {
  const groups: Array<{ kind: ChartKind; right: boolean; places: number[] }> = [];
  for (const right of [false, true]) {
    for (const kind of ['area', 'column', 'bar', 'line', 'scatter', 'pie', 'doughnut'] as const) {
      const places = columns.flatMap((column, place) => (column.use !== 'data' && column.kind === kind && column.right === right ? [place] : []));
      if (places.length > 0) groups.push({ kind, right, places });
    }
  }
  return groups;
}

/** How much of a bar the next one covers, in percent. */
export const barsOverlap = (chart: ChartSpec, stacked: boolean): number => (stacked ? 100 : Math.round(chartBarOverlap(chart) * 100));
