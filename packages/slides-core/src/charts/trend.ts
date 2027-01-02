/** The curve that follows a series: a straight line, a fitted curve, or a running average. */

import type { ChartSeriesSpec } from './model.ts';

type Spot = readonly [x: number, y: number];
type Curve = (x: number) => number;

const STEPS = 40;
const HIGHEST_ORDER = 6;

/** The polynomial of some order closest to the points, by least squares. */
function closestCurve(points: readonly Spot[], order: number): Curve | undefined {
  const xs = points.map(([x]) => x);
  const [low, high] = [Math.min(...xs), Math.max(...xs)];
  /** Between -1 and 1, so that high powers stay in reach. */
  const near = (x: number): number => (2 * x - low - high) / (high - low || 1);
  const size = order + 1;
  const total = (of: (x: number, y: number) => number): number => points.reduce((all, [x, y]) => all + of(near(x), y), 0);
  const rows = Array.from({ length: size }, (_, i) => [
    ...Array.from({ length: size }, (_, j) => total((x) => x ** (i + j))),
    total((x, y) => y * x ** i),
  ]);
  for (let i = 0; i < size; i++) {
    const lead = rows[i]![i]!;
    if (!(Math.abs(lead) > 1e-12)) return undefined;
    for (let below = i + 1; below < size; below++) {
      const share = rows[below]![i]! / lead;
      for (let j = i; j <= size; j++) rows[below]![j]! -= share * rows[i]![j]!;
    }
  }
  const factors = new Array<number>(size).fill(0);
  for (let i = size - 1; i >= 0; i--) {
    let rest = rows[i]![size]!;
    for (let j = i + 1; j < size; j++) rest -= rows[i]![j]! * factors[j]!;
    factors[i] = rest / rows[i]![i]!;
  }
  return (x) => factors.reduceRight((value, factor) => value * near(x) + factor, 0);
}

/** The slope of the line through a fixed start at x = 0. */
function lineFrom(start: number, points: readonly Spot[]): Curve | undefined {
  let [products, squares] = [0, 0];
  for (const [x, y] of points) {
    products += x * (y - start);
    squares += x * x;
  }
  const slope = products / squares;
  return Number.isFinite(slope) ? (x) => start + slope * x : undefined;
}

/** The points a series' trend runs through. `ends` are the furthest it may go; `log` spaces them for such an axis. */
export function trendPoints(points: readonly Spot[], series: ChartSeriesSpec, ends: Spot, log = false): Spot[] {
  const { trendKind: kind, trendBefore = 0, trendAfter = 0 } = series;
  const order = Math.round(series.trendOrder ?? 2);
  const growsX = kind === 'log' || kind === 'power';
  const growsY = kind === 'exp' || kind === 'power';
  const usable = points.filter(([x, y]) => (x > 0 || !(growsX || log)) && (y > 0 || !growsY));
  if (kind === 'average') {
    return usable.slice(order - 1).map(([x], i) => [x, usable.slice(i, i + order).reduce((all, [, y]) => all + y, 0) / order]);
  }
  if (usable.length < 2) return [];
  const straight = kind === undefined && series.trendFrom !== undefined ? lineFrom(series.trendFrom, usable) : undefined;
  const flat = usable.map(([x, y]): Spot => [growsX ? Math.log(x) : x, growsY ? Math.log(y) : y]);
  const curve = straight ?? closestCurve(flat, kind === 'poly' ? Math.min(order, HIGHEST_ORDER, usable.length - 1) : 1);
  if (!curve) return [];

  const xs = usable.map(([x]) => x);
  const [first, last] = [Math.min(...xs), Math.max(...xs)];
  const start = Math.max(ends[0], growsX && trendBefore >= first ? first : first - trendBefore);
  const end = Math.min(ends[1], last + trendAfter);
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const x = log ? start * (end / start) ** (i / STEPS) : start + ((end - start) * i) / STEPS;
    const y = curve(growsX ? Math.log(x) : x);
    return [x, growsY ? Math.exp(y) : y];
  });
}
