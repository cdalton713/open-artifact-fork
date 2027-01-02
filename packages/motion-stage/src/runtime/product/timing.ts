export type Point = [number, number];
export type View = [number, number, number];
export type Rect = [number, number, number, number, number?];
export type Curve = [number, number, number, number];
export type CameraMove = [number, number, View, ('drift' | { via: View })?];
export type Ease = (position: number) => number;

export function unit(time: number, start: number, length: number): number {
  return Math.min(1, Math.max(0, (time - start) / length));
}

export const mix = (a: number, b: number, p: number): number => a + (b - a) * p;
export const interpolate = (a: readonly number[], b: readonly number[], p: number): number[] => a.map((v, i) => mix(v, b[i]!, p));

const curves = new Map<string, Ease>();
function coordinate(t: number, a: number, b: number): number {
  const other = 1 - t;
  return 3 * other * other * t * a + 3 * other * t * t * b + t * t * t;
}

/** A shared lookup for CSS timing curves. Only evaluate the samples the playhead visits. */
export function cubic(curve: Curve): Ease {
  const key = curve.join(',');
  const cached = curves.get(key);
  if (cached) return cached;
  const resolution = 512;
  const samples: number[] = [];
  const solve = (index: number): number => {
    const found = samples[index];
    if (found !== undefined) return found;
    let left = 0;
    let right = 1;
    let t = 0;
    for (let i = 0; i < 30; i++) {
      t = (left + right) * 0.5;
      if (coordinate(t, curve[0], curve[2]) < index / resolution) left = t;
      else right = t;
    }
    const result = coordinate(t, curve[1], curve[3]);
    samples[index] = result;
    return result;
  };
  const evaluate = (position: number): number => {
    if (position <= 0 || position >= 1) return unit(position, 0, 1);
    const p = position * resolution;
    const index = Math.floor(p);
    return mix(solve(index), solve(index + 1), p - index);
  };
  curves.set(key, evaluate);
  return evaluate;
}

export const steady = (n: number): number => {
  const p = unit(n, 0, 1);
  return p * p * (3 - 2 * p);
};

export const ease = cubic([0.42, 0, 0.12, 1]);
export const out = cubic([0.2, 0.6, 0.2, 1]);
export const move = (t: number, start: number, duration = 1, fn: Ease = ease): number => fn(unit(t, start, duration));

function midway(a: View, through: View, b: View, p: number): View {
  const quadratic = (start: number, mid: number, end: number): number =>
    start * (1 - p) * (1 - 2 * p) + mid * 4 * p * (1 - p) + end * p * (2 * p - 1);
  return [
    quadratic(a[0], through[0], b[0]),
    quadratic(a[1], through[1], b[1]),
    Math.exp(quadratic(Math.log(a[2]), Math.log(through[2]), Math.log(b[2]))),
  ];
}

/** Pan in inverse zoom so the subject stays under the camera through a push-in. */
export function framing(initial: View, track: CameraMove[], time: number): View {
  let view = initial;
  for (const [start, duration, goal, mode] of track) {
    if (start >= time) break;
    const progress = duration ? move(time, start, duration, mode ? steady : ease) : 1;
    if (typeof mode === 'object') {
      view = midway(view, mode.via, goal, progress);
      continue;
    }
    const [x, y, startZoom] = view;
    const [targetX, targetY, endZoom] = goal;
    const zoom = startZoom * (endZoom / startZoom) ** progress;
    let pan = progress;
    if (Math.abs(endZoom - startZoom) >= 0.01) {
      const initialWidth = 1 / startZoom;
      const widthChange = 1 / endZoom - initialWidth;
      pan = (1 / zoom - initialWidth) / widthChange;
    }
    view = [mix(x, targetX, pan), mix(y, targetY, pan), zoom];
  }
  return view;
}

export interface Placement {
  until?: number;
  win?: number;
  box?: Rect;
}

export interface Segment extends Placement {
  asset: string;
  at: number;
  from: number;
  dur: number;
  speed?: number;
}

type Step = number | [number, number, number?];
export type Take = Segment[] & { end: number; when(source: number): number };

/** Holds freeze the last frame. A leading hold shows the first frame of the first cut. */
export function take(asset: string, at: number, steps: Step[], placement: Placement = {}): Take {
  let from = steps.find((step) => typeof step !== 'number')?.[0] ?? 0;
  const segments = steps.map((step): Segment => {
    const hold = typeof step === 'number';
    const speed = hold ? 0 : (step[2] || 1);
    const dur = hold ? step : (step[1] - step[0]) / speed;
    const segment = { ...placement, asset, at, from: hold ? from : step[0], dur, speed };
    if (!hold) from = step[1];
    at += dur;
    return segment;
  });
  return Object.assign(segments, {
    end: at,
    when(source: number) {
      const match = segments.find((part) => part.speed && source <= part.from + part.speed * part.dur);
      return match ? match.at + Math.max(0, source - match.from) / match.speed! : at;
    },
  });
}

export interface Playback extends Segment {
  key: string;
  stop: number;
}

export function schedule(segments: Segment[]): Playback[] {
  const next = new Map<string, number>();
  const list = [...segments].sort((a, b) => a.at - b.at);
  return list.map((_, i) => {
    const segment = list[list.length - i - 1]!;
    const place = [segment.win ?? 0, segment.box].join(':');
    const stop = Math.min(segment.until ?? 1e9, next.get(place) ?? 1e9);
    next.set(place, segment.at);
    return { ...segment, stop, key: segment.asset + ':' + place };
  }).reverse();
}

/** Keep hidden videos parked on the next cut, or on their final frame if there isn't one. */
export function recordingsAt(segments: Playback[], time: number): Map<string, { visible: boolean; second: number }> {
  const states = new Map<string, { visible: boolean; second: number }>();
  const waiting = new Set<string>();
  for (const clip of segments) {
    const elapsed = Math.min(clip.stop, time) - clip.at;
    const next = time < clip.at - 1e-6;
    const previous = states.get(clip.key);
    if (next && (previous?.visible || waiting.has(clip.key))) continue;
    if (next) waiting.add(clip.key);
    const source = clip.from + Math.max(0, Math.min(elapsed, clip.dur)) * (clip.speed ?? 1);
    states.set(clip.key, { visible: !next && time < clip.stop, second: Math.max(source, 0) + 0.002 });
  }
  return states;
}
