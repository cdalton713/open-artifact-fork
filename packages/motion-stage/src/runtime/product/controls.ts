import { type PaintContext, put, reveal, rr } from './paint.ts';
import { canvas, type Picture, type Sprite } from './pixels.ts';
import { Pointer, type Cursor, type CursorStyle } from './pointer.ts';
import { cubic, interpolate, mix, type Curve, type Point, type Rect } from './timing.ts';

type Timing = Curve | 'linear' | 'step' | 'decay';
export interface Motion extends CursorStyle {
  ease?: Timing;
  easeOut?: Timing;
  ms?: number;
  out?: number;
  delay?: number;
  scale?: number;
  scaleOut?: number;
  origin?: Point | string;
  fade?: boolean;
  dx?: number;
  dy?: number;
  color?: string;
  cps?: number;
  caret?: string | null;
}

type MotionName = string | Motion;
type Options = Motion & { until?: number; x?: number; y?: number };
type ValueKey = [number, number | number[], MotionName?];
type Context = CanvasRenderingContext2D;
export interface Interaction {
  cursor?: Cursor;
  motion?: Record<string, Motion>;
}

const emerge: Curve = [0.165, 0.84, 0.44, 1];
const fade = (ms: number, out = 120): Motion => ({ ease: emerge, ms, out });
const defaults: Record<string, Motion> = {
  now: { ms: 0 },
  menu: { ms: 0, out: 0 },
  popover: { ms: 0, out: 0 },
  tooltip: { ...fade(120, 0), scale: 0.98 },
  box: { ...fade(200), dy: 8, scaleOut: 0.96 },
  dialog: { ...fade(200), scale: 0.98 },
  scrim: fade(200),
  toast: fade(200),
  panel: { ease: [0.32, 0.72, 0, 1], ms: 200, out: 200, dx: 24 },
  fade: fade(120),
  shift: { ease: emerge, ms: 200 },
  pan: { ease: 'decay', ms: 300 },
  hover: { color: 'rgba(128,128,128,.12)', ms: 0 },
  press: { color: 'rgba(128,128,128,.2)', ms: 90 },
  type: { caret: '#111', cps: 22 },
  cursor: { size: 1.35, down: 0.88, pause: 0.22, ring: null },
};

export function progress(time: number, start: number, style: Motion, exit: boolean): number {
  const passed = time - (start + (exit ? 0 : (style.delay ?? 0) / 1000));
  if (passed < 0) return 0;
  const duration = exit ? style.out ?? style.ms : style.ms;
  if (!duration) return 1;
  const fraction = passed * 1000 / duration;
  if (style.ease === 'decay') return fraction > 7 ? 1 : 1 - Math.pow(1 / 3, fraction);
  const curve = exit ? style.easeOut ?? style.ease : style.ease;
  const p = Math.min(1, fraction);
  if (Array.isArray(curve)) return cubic(curve)(p);
  return curve === 'step' ? Number(p > 0) : p;
}

function pivot(part: Sprite, origin = '' as Point | string): Point {
  if (typeof origin !== 'string') return origin;
  const x = origin.includes('left') ? 0 : origin.includes('right') ? 1 : 0.5;
  const y = origin.includes('top') ? 0 : origin.includes('bottom') ? 1 : 0.5;
  return [part.x + part.width * x, part.y + part.height * y];
}

export function interaction(film: () => Interaction) {
  const row = (name: MotionName): Motion => {
    if (typeof name !== 'string') return name;
    const custom = film().motion?.[name];
    const base = defaults[name] ?? (custom ? {} : defaults.now);
    return { ...base, ...custom };
  };
  const p = (time: number, begin: number, spec: MotionName, exit = false): number => progress(time, begin, row(spec), exit);
  const value = (time: number, keys: ValueKey[], style: MotionName = 'shift'): number | number[] => {
    let current = keys[0]![1];
    for (const [start, next, option] of keys.slice(1)) {
      if (time < start) break;
      const t = p(time, start, option ?? style);
      current = Array.isArray(current) ? interpolate(current, next as number[], t) : mix(current, next as number, t);
    }
    return current;
  };
  const hidden: Cursor = { start: [-10000, -10000] };
  const paths = new WeakMap<Cursor, Pointer>();
  const pointer = (): Pointer => {
    const cursor = film().cursor ?? hidden;
    let timeline = paths.get(cursor);
    if (!timeline) {
      timeline = new Pointer(cursor, row('cursor').pause ?? 0.22);
      paths.set(cursor, timeline);
    }
    return timeline;
  };
  const at = (time: number): Point => {
    const [x, y] = pointer().at(time);
    return [x - ui.o[0], y - ui.o[1]];
  };
  const pull = (time: number, begin: number, end: number, axis?: string): Point => {
    const [x, y] = pointer().at(begin);
    const [toX, toY] = pointer().at(Math.max(begin, Math.min(end, time)));
    return [axis === 'y' ? 0 : toX - x, axis === 'x' ? 0 : toY - y];
  };
  const show = (ctx: Context, part: Sprite, time: number, start: number, name: MotionName = 'now', options: Options = {}): number => {
    const style = { ...row(name), ...options };
    let amount = p(time, start, style);
    const end = options.until;
    const closing = end !== undefined && time >= end;
    if (closing) amount = Math.min(amount, 1 - p(time, end, style, true));
    if (amount <= 0) return 0;
    const shrink = closing && !!style.scaleOut;
    const [ox, oy] = pivot(part, style.origin);
    const scale = (shrink ? style.scaleOut : style.scale) ?? 1;
    put(ctx, part, {
      ox, oy, k: 1 - (1 - scale) * (1 - amount), a: style.fade === false ? 1 : Math.min(1, amount),
      dx: (options.x ?? 0) + (shrink ? 0 : (style.dx ?? 0) * (1 - amount)),
      dy: (options.y ?? 0) + (shrink ? 0 : (style.dy ?? 0) * (1 - amount)),
    });
    return amount;
  };

  let meter: Context | undefined;
  const ui = {
    o: [0, 0] as Point, row, p, show, value, at, pull,
    screen(ctx: PaintContext, time: number, keys: [number, Picture | null][]) {
      const selected = (keys.findLast(([when]) => when <= time) ?? keys[0])?.[1];
      if (!selected) return;
      if ('getContext' in selected) {
        const part = selected as Sprite;
        ctx.drawImage(part, part.x || 0, part.y || 0, part.width, part.height);
      } else ctx.drawImage(selected, 0, 0, ...ctx.size);
    },
    swap(ctx: Context, time: number, keys: [number, Sprite | Sprite[] | null][]) {
      const selected = keys.findLast(([when]) => when <= time)?.[1];
      if (selected) for (const piece of Array.isArray(selected) ? selected : [selected]) put(ctx, piece);
    },
    shift(ctx: Context, part: Sprite, time: number, keys: ValueKey[], spec?: MotionName) {
      const [dx, dy] = value(time, keys, spec) as Point;
      put(ctx, part, { dx, dy });
    },
    hide(ctx: Context, part: Sprite, time: number, until: number, name?: MotionName, options?: Options) {
      return show(ctx, part, time, -10000, name, { ...options, until });
    },
    drag(ctx: Context, part: Sprite, time: number, begin: number, end: number, axis?: string) {
      const [dx, dy] = pull(time, begin, end, axis);
      put(ctx, part, { dx, dy });
      return [dx, dy];
    },
    stroke(ctx: Context, part: Sprite | null, time: number, begin: number, end: number, options: { width?: number; color?: string } = {}) {
      if (time <= begin) return;
      if (part && time >= end) return put(ctx, part);
      const until = Math.min(end, time);
      const mask = part && (part._m ??= Object.assign(canvas(part.width, part.height), { x: part.x, y: part.y }));
      const target = mask?.getContext('2d') ?? ctx;
      target.save();
      if (mask) {
        target.clearRect(0, 0, mask.width, mask.height);
        target.translate(-mask.x, -mask.y);
      }
      target.beginPath();
      target.moveTo(...at(begin));
      for (let sample = begin + 1 / 120; sample < until; sample += 1 / 120) target.lineTo(...at(sample));
      target.lineTo(...at(until));
      target.lineCap = target.lineJoin = 'round';
      target.strokeStyle = options.color || '#000';
      target.lineWidth = options.width || (part ? 26 : 4);
      target.stroke();
      if (mask && part) {
        target.globalCompositeOperation = 'source-in';
        target.drawImage(part, part.x, part.y);
        put(ctx, mask);
      }
      target.restore();
    },
    hover(ctx: Context, time: number, bounds: Rect, options: Options & { from?: number; part?: Sprite } = {}) {
      const [left, top, width, height] = bounds;
      const config = { ...row('hover'), ...options };
      const inside = (t: number): boolean => {
        const [x, y] = at(t);
        return t >= (options.from ?? -1e9) && t < (options.until ?? 1e9) && x >= left && x <= left + width && y >= top && y <= top + height;
      };
      let amount = 0;
      for (let i = 0; i < 6; i++) if (inside(time - i * (config.ms ?? 0) / 6000)) amount += 1 / 6;
      if (!amount) return 0;
      ctx.save();
      ctx.globalAlpha *= amount;
      const fill = (ink: string): void => {
        ctx.fillStyle = ink;
        rr(ctx, ...bounds);
        ctx.fill();
      };
      if (options.part) put(ctx, options.part);
      else if (config.color) fill(config.color);
      const press = row('press');
      if (press.color && inside(time) && pointer().pressed(time, press.ms ?? 0)) fill(press.color);
      ctx.restore();
      return amount;
    },
    type(ctx: Context, lines: [Sprite, string][], time: number, begin: number, options: Options & { focus?: number } = {}) {
      const settings = { ...row('type'), ...options };
      if (!meter) {
        meter = canvas(8, 8).getContext('2d')!;
        meter.font = '40px sans-serif';
      }
      let end = begin;
      let caret: [number, number, number] | undefined;
      for (const [part, text] of lines) {
        let count = 0;
        for (let i = 0; i < text.length; i++) {
          const weight = text[i] === ' ' ? 1.5 : 0.7 + 0.05 * ((i * 7919 + text.charCodeAt(i) * 31) % 10);
          end += weight / (settings.cps ?? 22);
          if (end <= time) count++;
        }
        if (!count && caret) continue;
        const portion = count === text.length ? 1 : meter.measureText(text.slice(0, count)).width / meter.measureText(text).width;
        reveal(ctx, part, portion);
        caret = [part.x + portion * part.width, part.y, part.height];
      }
      const ink = settings.caret;
      if (!ink || !caret || time < begin - (options.focus ?? 0.4) || time >= (options.until ?? 1e9)) return end;
      const elapsed = time - end;
      const steady = time > begin && elapsed < 0.5;
      const phase = (elapsed % 1.06 + 1.06) % 1.06;
      if (steady || phase < 0.53) {
        const [x, y, height] = caret;
        ctx.fillStyle = ink;
        ctx.fillRect(x + 1, y + height * 0.08, 1.6, height * 0.84);
      }
      return end;
    },
  };
  return { ui, pointer };
}
