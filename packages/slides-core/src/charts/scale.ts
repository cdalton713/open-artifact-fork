/** Where an axis starts and ends, and which values along it get a tick. */

export interface AxisScale {
  min: number;
  max: number;
  ticks: readonly number[];
  log: boolean;
  /** How far along the axis a value is: 0 at `min`, 1 at `max`. A value a logarithmic axis cannot show is at its start. */
  along(value: number): number;
}

export interface AxisWish {
  values: readonly number[];
  /** What the chart's own settings fix. */
  min?: number;
  max?: number;
  step?: number;
  log?: boolean;
  /** The smallest step the axis' number format can show; 0 for any. */
  finest?: number;
  /** How many steps there is room for. */
  room: number;
  /**
   * Where the axis starts: always at zero, at zero unless the values lie
   * bunched far from it, or at the values themselves.
   */
  from: 'zero' | 'near-zero' | 'values';
  /** Bunched values start the axis, without space below them. */
  snug?: boolean;
  /** The axis ends exactly at the outermost values. */
  exact?: boolean;
  /** Steps of the axis across from this one, to have as many. */
  steps?: number;
}

const NEARLY = 1e-9;
const ROUND_STEPS = [1, 2, 5];
/** More steps to choose from where the usual ones do not come out even. */
const MATCHING_STEPS = [...ROUND_STEPS, 2.5, 3, 4, 6, 8].sort((a, b) => a - b);
const MOST_STEPS = 40;
/** Below this a number counts as zero. */
const TINIEST = 1e-250;

const tidy = (value: number): number => Number(value.toPrecision(14));
const isWhole = (value: number): boolean => Math.abs(value - Math.round(value)) < NEARLY;

function makeScale(ticks: readonly number[], max: number, log: boolean): AxisScale {
  const min = ticks[0]!;
  const measure = log ? Math.log10 : Number;
  return { min, max, ticks, log, along: (value) => (log && value <= 0 ? 0 : (measure(value) - measure(min)) / (measure(max) - measure(min))) };
}

/** Whole powers of ten, or a fixed start times whole powers of ten. */
function logScale(low: number, high: number, min: number | undefined, max: number | undefined, room: number): AxisScale {
  const first = Math.min(Math.floor(Math.log10(low) + NEARLY), Math.ceil(Math.log10(max ?? Infinity) - NEARLY) - 1);
  const tick = (decades: number): number => {
    if (min === undefined) return Number(`1e${first + decades}`);
    return decades === 0 ? min : tidy(min * Number(`1e${decades}`));
  };
  const decadesTo = (value: number): number => Math.log10(value) - Math.log10(tick(0));
  const step = Math.max(1, Math.ceil(decadesTo(max ?? high) / room - NEARLY));
  const steps = max === undefined ? Math.max(1, Math.ceil(decadesTo(high) / step - NEARLY)) : Math.floor(decadesTo(max) / step + NEARLY);
  const ticks: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const value = tick(i * step);
    if (Number.isFinite(value)) ticks.push(value);
  }
  return makeScale(ticks, max ?? ticks.at(-1)!, true);
}

/** The range an axis has to cover before it is rounded out to its steps. */
function reach(wish: AxisWish, low: number, high: number, min: number | undefined, max: number | undefined): [number, number] {
  const spread = high - low || Math.abs(high) * (wish.from === 'values' ? 2 : 1);
  const spare = wish.exact ? 0 : spread / 20;
  /** The end closer to zero, for values on one side of it. */
  const inner = (near: number, far: number): number => {
    if (wish.from === 'zero') return 0;
    if (wish.from === 'values' || wish.exact) {
      return wish.from === 'near-zero' && (far === near || far - near > far / 6) ? 0 : Math.max(0, near - spare);
    }
    if (far === near || far - near > far / 6) return 0;
    return Math.max(0, near - (wish.snug ? 0 : spread / 2));
  };
  let from = min ?? (low >= 0 ? inner(low, high) : low - spare);
  let to = max ?? (high <= 0 && low < 0 ? -inner(-high, -low) : high + spare);
  if (from >= to) {
    if (min === undefined && max !== undefined) from = to > 0 && wish.from !== 'values' ? 0 : to - (spread || Math.abs(to) || 1);
    else to = from + (spread || Math.abs(from) || 1);
  }
  return [from, to];
}

export function axisScale(wish: AxisWish): AxisScale {
  const log = wish.log === true;
  const usable = (value: number | undefined): number | undefined => {
    if (value === undefined || !Number.isFinite(value) || (log && value < TINIEST)) return undefined;
    return Math.abs(value) < TINIEST ? 0 : value;
  };
  const min = usable(wish.min);
  let max = usable(wish.max);
  if (max !== undefined && min !== undefined && max <= min) max = undefined;
  const values = wish.values.flatMap((value) => usable(value) ?? []);
  let low = values[0] ?? (log ? 1 : 0);
  let high = values[0] ?? (log ? 10 : 1);
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }

  const room = Math.min(MOST_STEPS, Math.max(2, Math.floor(wish.room) || 2));
  if (log) return logScale(wish.from === 'zero' ? low / 2 : low, high, min, max, Math.min(9, 2 * room));

  const like = wish.steps !== undefined && wish.steps >= 1 && max === undefined && wish.step === undefined ? Math.min(MOST_STEPS, Math.round(wish.steps)) : 0;
  const [from, to] = reach(wish, low, high, min, max);
  const least = Math.max(Math.abs(from), Math.abs(to)) * 1e-12;
  const finest = Math.max(0, wish.finest ?? 0);

  const ends = (step: number): [number, number] => {
    const start = min ?? step * Math.min(Math.floor(from / step + NEARLY), Math.ceil((max ?? Infinity) / step - NEARLY) - 1);
    return [start, max ?? start + step * Math.max(1, Math.ceil((to - start) / step - NEARLY))];
  };
  const count = (step: number): number => {
    const [start, end] = ends(step);
    return Math.floor((end - start) / step + NEARLY);
  };

  const rough = Math.max((to - from) / (like || room), least, finest);
  const unit = 10 ** Math.floor(Math.log10(rough));
  const larger = (steps: readonly number[]): number[] =>
    [1, 10, 100]
      .flatMap((power) => steps.map((step) => tidy(step * power * unit)))
      .filter((step) => step >= rough * (1 - NEARLY) && (steps === ROUND_STEPS || finest === 0 || isWhole(step / finest)));
  const steps = larger(like ? MATCHING_STEPS : ROUND_STEPS);

  const asked = wish.step !== undefined && wish.step > 0 && wish.step >= least && count(wish.step) <= MOST_STEPS ? wish.step : undefined;
  const between = min === undefined || max === undefined ? [] : [...steps, ...larger(MATCHING_STEPS)];
  const step =
    asked ??
    between.find((each) => each <= rough * 2.5 && isWhole((to - from) / each)) ??
    steps.find((each) => count(each) <= (like || room)) ??
    steps[0] ??
    rough;
  if (like && count(step) > like) return axisScale({ ...wish, steps: undefined });

  const clean = (value: number): number => (Math.abs(value) < step * NEARLY ? 0 : tidy(value));
  let [start, end] = ends(step);
  if (like) {
    if (min === undefined && end <= 0) start = end - like * step;
    else end = start + like * step;
  }
  const last = Math.floor((end - start) / step + NEARLY);
  start = min ?? clean(start);
  end = max ?? clean(end);
  const ticks = [start];
  for (let i = 1; i <= last; i++) {
    const tick = start + i * step;
    const closes = (i === last && max === undefined) || Math.abs(tick - end) < step * NEARLY;
    ticks.push(closes ? end : clean(tick));
  }
  return makeScale(ticks, end, false);
}

/** The smallest difference a number format shows: 0.01 for `0.00`, 1000 for `0,K`. 0 when it shows any number. */
export function finestStep(format: string | undefined): number {
  const words = (format ?? '').split(';')[0]!.replace(/"[^"]*"|\[[^\]]*\]|\\.|[_*]./g, ' ');
  if (/^[\s\-/:.,ymdhs]*$/i.test(words)) return 0;
  const digits = /[#0?][#0?,]*(?:\.[#0?]*)?,*|\.[#0?]+,*/.exec(words)?.[0];
  if (digits === undefined || /^E[+-]0/i.test(words.slice(words.indexOf(digits) + digits.length))) return 0;
  const thousands = /,*$/.exec(digits)![0].length;
  const places = digits.replace(/,+$/, '').split('.')[1]?.length ?? 0;
  return (10 ** -places * 1000 ** thousands) / (words.includes('%') ? 100 : 1);
}
