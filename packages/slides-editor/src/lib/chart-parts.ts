/** One series of a chart, or one value of it: what a click on the canvas selects, and what can be set for it. */

import {
  chartIsRound,
  chartLabelWords,
  chartValueColor,
  drawnChartSeries,
  normalizeChartColor,
  removeChartSeries,
  seriesColor,
  typeIntoChart,
  type ChartPointSpec,
  type ChartSeriesSpec,
  type ChartSpec,
} from '@openartifactsai/slides-core';

export interface ChartPart {
  series: number;
  /** One value of the series. */
  row?: number;
}

export const samePart = (a: ChartPart | null, b: ChartPart | null): boolean => a?.series === b?.series && a?.row === b?.row;

/**
 * What a click on a mark selects: the whole series, and one value of it at the
 * next click. A chart of one series has nothing between itself and its values.
 */
export function clickedPart(chart: ChartSpec, selected: ChartPart | null, mark: ChartPart | null): ChartPart | null {
  if (!mark || !chart.series[mark.series]) return null;
  const toValue = chartIsRound(chart) || chart.series.length === 1 || selected?.series === mark.series;
  return toValue && mark.row !== undefined ? mark : { series: mark.series };
}

/** What a double click on a chart does. Only a chart that was already selected alone opens its data. */
export function chartDoubleClick(state: { alone: boolean; editable: boolean; locked: boolean }): 'open' | 'refuse' | 'nothing' {
  if (!state.editable || !state.alone) return 'nothing';
  return state.locked ? 'refuse' : 'open';
}

/** The series that can be set one by one: a pie and a ring show one, bubble sizes are none of their own. */
export function editableSeries(chart: ChartSpec): number[] {
  const drawn = drawnChartSeries(chart);
  return chartIsRound(chart) ? drawn.slice(0, 1) : drawn;
}

export const colorOfPart = (chart: ChartSpec, part: ChartPart): string =>
  part.row === undefined ? seriesColor(chart, part.series) : chartValueColor(chart, part.series, part.row);

/** Whether a value of the part has its label drawn. */
export function partLabelled(chart: ChartSpec, part: ChartPart): boolean {
  const rows = part.row === undefined ? chart.categories.keys() : [part.row];
  for (const row of rows) if (chartLabelWords(chart, part.series, row, 'en') !== undefined) return true;
  return false;
}

const withSeries = (chart: ChartSpec, index: number, edit: (series: ChartSeriesSpec) => ChartSeriesSpec): ChartSpec => ({
  ...chart,
  series: chart.series.map((series, i) => (i === index ? edit(series) : series)),
});

const withPoint = (series: ChartSeriesSpec, row: number, patch: ChartPointSpec): ChartSeriesSpec => ({
  ...series,
  points: { ...series.points, [row]: { ...series.points?.[row], ...patch } },
});

/** The part in one color, over any fade and marker color of its series. */
export function withPartColor(chart: ChartSpec, part: ChartPart, color: string): ChartSpec {
  const { row } = part;
  const hex = normalizeChartColor(color);
  return withSeries(chart, part.series, (series) =>
    row === undefined ? { ...series, color: hex, fadeColor: undefined, markerColor: undefined } : withPoint(series, row, { color: hex }),
  );
}

/** The series without the words written for single values. */
export function withoutWrittenLabels(series: ChartSeriesSpec): ChartSeriesSpec {
  if (!series.points) return series;
  const points = Object.entries(series.points).map(([row, { label: _label, ...point }]): [string, ChartPointSpec] => [row, point]);
  return { ...series, points: Object.fromEntries(points) };
}

export function withPartLabel(chart: ChartSpec, part: ChartPart, on: boolean): ChartSpec {
  const { row } = part;
  return withSeries(chart, part.series, (series) =>
    row === undefined ? { ...withoutWrittenLabels(series), labels: on ? 'value' : 'none' } : withPoint(series, row, { label: on ? '' : null }),
  );
}

/** One value with words of its own for a label; without words, the label it would have. */
export const withWrittenLabel = (chart: ChartSpec, { series: index, row }: Required<ChartPart>, words: string): ChartSpec =>
  withSeries(chart, index, (series) => withPoint(series, row, { label: words }));

/** The chart without the part: the series gone, or the value empty. Null when it is the only series. */
export function withoutPart(chart: ChartSpec, part: ChartPart): ChartSpec | null {
  if (part.row !== undefined) return typeIntoChart(chart, { row: part.row + 1, column: part.series + 1 }, [['']]);
  return chart.series.length > 1 ? removeChartSeries(chart, part.series) : null;
}
