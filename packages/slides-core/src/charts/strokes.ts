/** How the line of a series and the marks on it are drawn. */

import type { ChartSeriesSpec } from './model.ts';
import { num, type Sheet } from './sheet.ts';

type Scaled = Pick<Sheet, 'chart' | 'size'>;

export const lineWidth = ({ size }: Scaled, series: ChartSeriesSpec): number => series.width ?? Math.max(1.5, size / 5);

/** How wide the marks on the points are. */
export const markerSize = (sheet: Scaled, series: ChartSeriesSpec): number =>
  series.markerSize ?? (sheet.chart.kind === 'scatter' ? 0.7 * sheet.size : 2.5 * lineWidth(sheet, series));

export function dashOf(series: ChartSeriesSpec, width: number): string | undefined {
  if (series.dashed) return `${num(3 * width)} ${num(2 * width)}`;
  return series.dotted ? `${num(width)} ${num(width)}` : undefined;
}
