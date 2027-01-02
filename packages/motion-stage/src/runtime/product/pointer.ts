import { cubic, mix, out, unit, type Point } from './timing.ts';

type Action = 'click' | 'double' | 'point' | 'down' | 'up';
type Waypoint = [number, number, number, Action?, number?];
type PointerIcon = [number, string | CanvasImageSource, number?, number?];

export interface CursorStyle {
  size?: number;
  down?: number;
  ring?: string | null;
  pause?: number;
}

export interface Cursor extends CursorStyle {
  start: Point;
  go?: Waypoint[];
  shape?: PointerIcon[];
  show?: Point[];
  hold?: Point[];
  path?(time: number): Point | null;
}

interface Stroke {
  at: number;
  duration: number;
  start: Point;
  end: Point;
  lift: number;
}

const glide = cubic([0.65, 0, 0.35, 1]);
const pull = cubic([0.35, 0.05, 0.45, 1]);

export class Pointer {
  readonly #clicks: number[] = [];
  readonly #holds: Point[] = [];
  readonly #moves: Stroke[] = [];
  readonly #cursor: Cursor;

  constructor(cursor: Cursor, rest: number) {
    this.#cursor = cursor;
    let start = cursor.start;
    let free = -1e9;
    let drag = 0;
    for (const [time, x, y, action = 'click', seconds] of cursor.go ?? []) {
      const end: Point = [x, y];
      const length = Math.hypot(x - start[0], y - start[1]);
      const release = action === 'up';
      const stop = time - (release ? 0.08 : action === 'point' ? 0 : cursor.pause ?? rest);
      const duration = seconds || (release ? Math.max(0.05, stop - free) : Math.max(0.2, Math.min(stop - free, 0.9, 0.32 + length * 0.00055)));
      if (length > 0.5) this.#moves.push({ at: stop - duration, duration, start, end, lift: release ? 0 : Math.min(length / 20, 24) });
      if (action === 'double') this.#clicks.push(time - 0.16);
      if (action === 'click' || action === 'double') this.#clicks.push(time);
      if (action === 'down') drag = time;
      if (release) this.#holds.push([drag, time]);
      start = end;
      free = time + 0.12;
    }
  }

  at(time: number): Point {
    const path = this.#cursor.path?.(time);
    if (path) return path;
    let result = this.#cursor.start;
    for (const { at, duration, lift, start, end } of this.#moves) {
      if (at >= time) break;
      const progress = (lift ? glide : pull)(unit(time, at, duration));
      const x = mix(start[0], end[0], progress);
      const y = mix(start[1], end[1], progress);
      result = [x, y - lift * Math.sin(3.1416 * progress)];
    }
    return result;
  }

  pressed(time: number, ms: number): boolean {
    const held = ([from, to]: Point): boolean => from < time && time < to;
    return this.#clicks.some((when) => time <= when && time > when - ms / 1000) ||
      this.#holds.some(held) || !!this.#cursor.hold?.some(held);
  }

  draw(ctx: CanvasRenderingContext2D, time: number, zoom: number, style: CursorStyle, ms: number, parts: Record<string, unknown>): void {
    const config = { size: 1.35, down: 0.88, ...style, ...this.#cursor };
    let opacity = 0;
    for (const [from, to] of config.show ?? [[-1, 1e4] as Point]) {
      const fade = unit(time, from, 0.15) * (1 - unit(time, to, 0.15));
      opacity = Math.max(opacity, fade);
    }
    if (!opacity) return;
    const [x, y] = this.at(time);
    if (config.ring) {
      ctx.save();
      ctx.strokeStyle = config.ring;
      ctx.lineWidth = 2;
      for (const click of this.#clicks) {
        const p = unit(time, click, 0.45);
        if (p <= 0 || p >= 1) continue;
        ctx.globalAlpha = (1 - p) / 2;
        ctx.beginPath();
        ctx.arc(x, y, 8 + out(p) * 22, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    const entry = config.shape?.findLast(([when]) => when <= time);
    const kind = entry?.[1] ?? 'arrow';
    const custom = typeof kind === 'string' ? entry && parts[kind] : kind;
    const scale = config.size * (this.pressed(time, ms) ? config.down : 1);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.globalAlpha = opacity;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (custom) {
      ctx.scale(1 / config.size, 1 / config.size);
      ctx.drawImage(custom as CanvasImageSource, -(entry?.[2] ?? 0), -(entry?.[3] ?? 0));
    } else {
      paintCursor(ctx, String(kind), zoom);
    }
    ctx.restore();
  }
}

function paintCursor(ctx: CanvasRenderingContext2D, shape: string, zoom: number): void {
  const arrow = shape === 'arrow';
  const finger = shape === 'hand';
  const path = new Path2D(arrow ? 'M0 0V17L4.2 13.2 7 19.6 9.8 18.4 7 12.2H12.6Z' : '');
  if (finger || shape === 'grab') {
    if (!finger) ctx.translate(0, -8);
    for (let i = 0; i < 4; i++) {
      const x = finger ? [-1.6, 1.6, 4.6, 7.6][i]! : 3 * i - 4.6;
      const y = finger ? [0, 5, 6, 7.2][i]! : (i === 0 || i === 3 ? 3 : 2);
      path.roundRect(x, y, finger ? [3.4, 3, 3, 2.8][i]! : 3, finger ? [12, 8, 8, 7][i]! : 7, 1.6);
    }
    if (finger) {
      path.roundRect(-6, 9, 3.2, 6, 1.6);
      path.roundRect(-4, 10, 14.4, 9, 3.5);
    } else {
      path.roundRect(-7, 7, 3, 5, 1.6);
      path.roundRect(-4.9, 6, 12.3, 8, 3.5);
    }
  } else if (!arrow) {
    const glyph = new Path2D(shape === 'text' ? 'M-3 -9H3M0 -9V9M-3 9H3' :
      shape === 'ew' ? 'M-9 0H9M-5 -4L-9 0M-5 4L-9 0M5 -4L9 0M5 4L9 0' : 'M-8 0H8M0 -8V8');
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3.6;
    ctx.stroke(glyph);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1.5;
    ctx.stroke(glyph);
    return;
  }
  ctx.shadowBlur = zoom * (arrow ? 4 : 3);
  ctx.shadowColor = 'rgba(0,0,0,.3)';
  if (arrow) ctx.shadowOffsetY = zoom * 1.5;
  ctx.lineWidth = arrow ? 2.4 : 2.2;
  ctx.strokeStyle = arrow ? '#fff' : '#111';
  ctx.stroke(path);
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = arrow ? '#111' : '#fff';
  ctx.fill(path);
}
