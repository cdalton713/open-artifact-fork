import { interpolate, move, out, unit, type Point, type Rect } from './timing.ts';

export type Label = [number, string, number?, number?, ('left' | 'right' | 'center')?];
export type Focus = [number, Rect | null];
export interface Beat {
  at: number;
  color: string;
  hold?: number;
  ink?: string;
  text?: string;
  from?: Point;
  to?: Point;
}

export interface Frame {
  width: number;
  height: number;
  scale: number;
  design: Point;
}

export interface Projector {
  x: number;
  y: number;
  zoom: number;
}

export function labels(root: HTMLElement, kind: 'label' | 'keys', lines: Label[], start: number, end: number, frame: Frame) {
  const elements = lines.map(([when, text], i) => {
    const next = lines[i + 1];
    if (!text || when >= end || (next && next[0] + 0.22 <= start)) return null;
    const el = document.createElement('p');
    el.className = kind;
    el.dataset.space = kind;
    el.style.cssText = 'position:absolute;margin:0;white-space:nowrap';
    if (kind === 'keys') {
      for (const word of text.split(' ')) {
        const key = document.createElement('kbd');
        key.textContent = word;
        if (el.childNodes.length) el.append(' ');
        el.append(key);
      }
    } else el.textContent = text;
    root.append(el);
    return el;
  });
  return (time: number): void => {
    const index = lines.findLastIndex(([at]) => at <= time);
    const previous = lines[index - 1];
    const previousVisible = previous?.[1] && time < lines[index]![0] + 0.22;
    const shown = previousVisible ? index - 1 : index;
    const active = elements[shown];
    for (const el of elements) if (el) el.style.display = el === active ? '' : 'none';
    if (!active) return;
    const [at] = lines[index]!;
    const entrance = previousVisible ? 1 : move(time, at + (previous?.[1] ? 0.22 : 0), 0.25, out);
    const opacity = previousVisible ? 1 - unit(time, at, 0.22) : entrance;
    let anchor = shown;
    while (anchor > 0 && lines[anchor]![2] === undefined) anchor--;
    const [, , x, y, align] = lines[anchor]!;
    const share = align === 'left' ? 0 : align === 'right' ? 1 : 0.5;
    const top = frame.height / 2 + ((y ?? frame.design[1] - 70) - frame.design[1] / 2) * frame.scale;
    let left = frame.width / 2 + ((x ?? frame.design[0] / 2) - frame.design[0] / 2) * frame.scale;
    Object.assign(active.style, {
      left: left + 'px', top: top + 'px', opacity: String(opacity),
      transform: `translate(${-100 * share}%,calc(-50% + ${8 * (1 - entrance)}px))`,
    });
    if (frame.scale !== 1 && active.offsetWidth) {
      const available = frame.width - 16;
      const wide = Math.min(active.offsetWidth, available);
      left = Math.min(Math.max(left, 16 + share * wide), available - (1 - share) * wide);
      active.style.left = left + 'px';
    }
  };
}

function withRadius(rect: Rect | null | undefined): [number, number, number, number, number] | null {
  return rect && [rect[0], rect[1], rect[2], rect[3], rect[4] ?? 12] || null;
}

export function focus(ctx: CanvasRenderingContext2D, time: number, track: Focus[], veil?: string): void {
  const index = track.findLastIndex(([when]) => when <= time);
  const current = track[index];
  if (!current) return;
  const t = move(time, current[0], 0.7);
  const previous = withRadius(track[index - 1]?.[1]);
  const next = withRadius(current[1]);
  const shape = previous && next ? interpolate(previous, next, t) : previous ?? next;
  const alpha = previous && next ? 1 : next ? t : 1 - t;
  if (!shape || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = veil || 'rgba(255,255,255,.6)';
  ctx.beginPath();
  ctx.rect(-10000, -10000, 30000, 30000);
  ctx.roundRect(shape[0]!, shape[1]!, shape[2]!, shape[3]!, shape[4]!);
  ctx.fill('evenodd');
  ctx.restore();
}

function wipe(frame: Frame, origin: Point, amount: number, open: boolean): string {
  const [x, y] = origin;
  const { width, height } = frame;
  const radius = amount * (2 + Math.hypot(Math.max(x, width - x), Math.max(y, height - y)));
  if (open) return `circle(${radius}px at ${x}px ${y}px)`;
  const diameter = 2 * radius;
  const arc = `a${radius} ${radius} 0 1 0 `;
  const outer = `M0 0H${width}V${height}H0Z`;
  const hole = `M${x - radius} ${y}${arc}${diameter} 0${arc}${-diameter} 0Z`;
  return `path(evenodd,'${outer} ${hole}')`;
}

export function beatCards(root: HTMLElement, track: Beat[], start: number, end: number, frame: Frame) {
  const cards = track.flatMap((beat) => {
    const hold = beat.hold ?? 1;
    const until = beat.at + hold + 1;
    if (beat.at >= end || until <= start) return [];
    const cover = document.createElement('div');
    cover.className = 'beat';
    cover.dataset.space = 'beat';
    cover.style.cssText = 'position:absolute;inset:0;align-items:center;justify-content:center';
    const words = document.createElement('p');
    words.className = 'beatword';
    words.style.margin = '0';
    words.textContent = beat.text ?? '';
    cover.append(words);
    root.append(cover);
    return [{ beat, cover, words, hold, until }];
  });
  return (time: number, view: Projector): void => {
    const shown = cards.find(({beat, until}) => beat.at <= time && time < until);
    for (const card of cards) card.cover.style.display = card === shown ? 'flex' : 'none';
    if (!shown) return;
    const { beat, cover, words, hold } = shown;
    const open = time < beat.at + 0.5;
    const point = open ? beat.from : beat.to;
    const origin: Point = point ? [view.x + view.zoom * point[0], view.y + view.zoom * point[1]] : [frame.width / 2, frame.height / 2];
    const amount = move(time, open ? beat.at : beat.at + 0.5 + hold, 0.5);
    cover.style.background = beat.color;
    cover.style.clipPath = open || amount > 0 ? wipe(frame, origin, amount, open) : 'none';
    const rise = move(time, beat.at + 0.38, 0.3, out);
    words.style.opacity = String(rise * (1 - unit(time, beat.at + 0.42 + hold, 0.15)));
    words.style.color = beat.ink ?? '';
    words.style.transform = `translateY(${8 * (1 - rise)}px)`;
  };
}
