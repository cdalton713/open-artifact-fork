/** An axis whose rows are days, set apart by the time between them instead of evenly. */

import { formatChartValue, type ChartSpec } from './model.ts';
import { DAY_MS, FIRST_DAY } from './number-format.ts';
import { DAY_FORMAT, dayNamed, hasTable, seriesKind } from './shown.ts';

/** The day of each row, counted from 1970, when the chart sets its rows apart by them. */
export function rowDays(chart: ChartSpec): number[] | undefined {
  if (!chart.xDates || hasTable(chart) || !/column|line|area/.test(chart.kind) || chart.categories.length < 2) return undefined;
  if (chart.series.some((series) => seriesKind(chart, series) === 'column')) return undefined;
  const days = chart.categories.map(dayNamed);
  return days.every((day, i) => !Number.isNaN(day) && (i === 0 || day > days[i - 1]!)) ? days : undefined;
}

export const dayName = (chart: ChartSpec, day: number, locale: string): string => formatChartValue(day + FIRST_DAY, chart.xFormat ?? DAY_FORMAT, locale);

const monthOf = (day: number): number => {
  const date = new Date(day * DAY_MS);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
};

/** The same day some months later, or the last of that month where it is shorter. */
function monthsLater(day: number, months: number): number {
  const month = monthOf(day) + months;
  const last = new Date(Date.UTC(0, month + 1, 0)).setUTCFullYear(Math.floor(month / 12), (month % 12) + 1, 0);
  const wanted = new Date(day * DAY_MS).getUTCDate();
  return Math.min(Date.UTC(Math.floor(month / 12), month % 12, wanted), last) / DAY_MS;
}

/** Whether the rows span so much time that their axis counts in months. */
export const spansMonths = (days: readonly number[]): boolean => days.at(-1)! - days[0]! > 90;

/** The days that get a name: as many as fit into `width` when each needs `each`. */
export function namedDays(chart: ChartSpec, days: readonly number[], width: number, each: number): number[] {
  const format = (chart.xFormat ?? DAY_FORMAT).toLowerCase();
  const wide = spansMonths(days);
  const inMonths = wide || !format.includes('d');
  const unit = inMonths && !/[dm]/.test(format) ? 12 : 1;
  const first = days[0]!;
  const last = days.at(-1)!;
  const span = (last - first) / (inMonths ? 30 : 1);
  const asked = wide === inMonths ? Math.max(1, Math.round(chart.xEvery ?? 1)) : 1;
  const step = unit * Math.ceil(Math.max(asked, (span * each) / Math.max(1, width)) / unit);
  const named: number[] = [];
  for (let i = 0; ; i++) {
    const day = inMonths ? monthsLater(first, i * step) : first + i * step;
    if (day > last) return named;
    named.push(day);
  }
}
