import { readNumberSeries } from './number-series.ts';

const scales: Readonly<Record<string, number>> = {
  k: 1000, K: 1000, thousand: 1000, million: 1e6, M: 1e6, bn: 1e9, B: 1e9, billion: 1e9,
};

export function metricValue(label: string): number | undefined {
  const money = label.search(/[-\u2212]?\p{Sc}[0-9]/u);
  const text = money < 0 ? label : label.slice(money);
  const token = /\p{Sc}?[0-9][0-9,]*(?:\.[0-9]+)?/u.exec(text);
  if (!token) return;
  const signed = /(?:^| )[-\u2212]$/.test(text.slice(0, token.index));
  const amount = token[0].replace(/^\p{Sc}/u, '');
  const unit = /^ ?([a-zA-Z]+)\b/.exec(text.slice(token.index + token[0].length))?.[1] ?? '';
  const scale = unit === 'm' && amount !== token[0] ? 1e6 : Object.hasOwn(scales, unit) ? scales[unit]! : 1;
  return Number(amount.replaceAll(',', '')) * (signed ? -scale : scale);
}

const units = ['%', 'sec', 'min', 'h', 'day', 'week', 'month', 'year', 'km', 'mile'];

function unitOf(label: string): string | undefined {
  for (const match of label.toLowerCase().matchAll(/[0-9] ?([a-z]+|%)/g)) {
    const word = match[1]!;
    const standard = units.find(unit => word.startsWith(unit));
    if (standard) return standard;
    if (/^[kmgt]b$/.test(word) && !/\w/.test(label.charAt(match.index + match[0].length))) return word;
  }
  return;
}

export interface MetricScale {
  zero: number;
  bars: Array<number | undefined>;
}

export function scaleMetrics(labels: readonly string[]): MetricScale | undefined {
  const types = new Set(labels.map(unitOf).filter(Boolean));
  if (types.size > 1) return;
  const values = readNumberSeries(labels, metricValue);
  const points = values.map(value => value ?? 0);
  const minimum = Math.min(0, ...points);
  const maximum = Math.max(types.has('%') ? 100 : Number.MIN_VALUE, ...points);
  const span = maximum - minimum;
  return { zero: Math.abs(minimum) / span, bars: values.map(value => value === undefined ? undefined : value / span) };
}
