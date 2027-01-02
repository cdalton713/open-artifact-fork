/** What a screen reader says for a chart. */

import { cutText } from '../text.ts';
import { formatChartValue, type ChartSpec } from './model.ts';
import { drawnSeries, isDense, valueFormat } from './shown.ts';

/** The most characters said for one chart. */
const LONGEST = 2000;
/** The most points said of a series; of a chart full of data, the series after the first ones are only sampled. */
const POINTS = { each: 500, wholeSeries: 4, sample: 10 } as const;

/** The kind of a chart, its title, its description, and what each series holds. */
export function chartInWords(chart: ChartSpec, kindName: string, alt?: string, locale?: string): string {
  const listed = new Intl.ListFormat(locale, { type: 'unit', style: 'short' });
  const parts = [chart.title ? `${kindName}: ${chart.title.replaceAll('\n', ' ')}` : kindName];
  if (alt) parts.push(alt.replace(/\.$/, ''));
  drawnSeries(chart).forEach((index, place) => {
    const series = chart.series[index]!;
    const most = isDense(chart) && place >= POINTS.wholeSeries ? POINTS.sample : POINTS.each;
    const points: string[] = [];
    for (const [row, value] of series.values.entries()) {
      if (value === null) continue;
      if (points.length === most) break;
      points.push([chart.groups?.[row], chart.categories[row], formatChartValue(value, valueFormat(chart, series), locale)].filter((word) => word !== undefined).join(' '));
    }
    parts.push(`${series.name && `${series.name}: `}${listed.format(points)}`);
  });
  return cutText(`${parts.join('. ')}.`, LONGEST);
}
