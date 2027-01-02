/** The chart an insert starts from: a few made-up numbers in the type that was asked for. */

import { withAutoLabels } from './cells.ts';
import { normalizeChartSpec, type ChartDisplayKind, type ChartSpec } from './model.ts';
import { switchChartKind } from './switch.ts';

const NUMBERS = [
  [45, 30, 60, 75],
  [25, 40, 35, 55],
] as const;

/** Types that show one set of numbers; the second would be left out, or drawn over the first. */
const ONE_SET: readonly ChartDisplayKind[] = ['pie', 'doughnut', 'scatter', 'waterfall', 'funnel'];

export interface SampleNames {
  series: (n: number) => string;
  item: (n: number) => string;
}

/** A sample chart of one type, in the colors of `palette`. The rows of a scatter chart are places along its x axis: 10, 20, 30, 40. */
export function sampleChart(kind: ChartDisplayKind, names: SampleNames, palette?: readonly string[]): ChartSpec {
  const sets = ONE_SET.includes(kind) ? NUMBERS.slice(0, 1) : NUMBERS;
  const alongAxis = kind === 'scatter' || kind === 'bubble';
  const plain = normalizeChartSpec({
    kind: 'column',
    categories: NUMBERS[0].map((_, row) => (alongAxis ? String((row + 1) * 10) : names.item(row + 1))),
    series: sets.map((values, i) => ({ name: names.series(i + 1), values: [...values] })),
  });
  return withAutoLabels(switchChartKind(plain, 'column', kind, palette));
}
