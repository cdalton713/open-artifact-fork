import { color, type Paint, type Sprite } from './pixels.ts';
import type { Point, Rect, View } from './timing.ts';

export type PaintContext = CanvasRenderingContext2D & { z: number; size: Point };
interface Position {
  a?: number;
  k?: number;
  mul?: boolean;
  dx?: number;
  dy?: number;
  ox?: number;
  oy?: number;
}

export function put(ctx: CanvasRenderingContext2D, part: Sprite, position: Position = {}): void {
  const { a = 1, k = 1, ox = part.x + part.width / 2, oy = part.y + part.height / 2, dx = 0, dy = 0 } = position;
  if (a <= 0.003 || k <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= a;
  if (position.mul) ctx.globalCompositeOperation = 'multiply';
  ctx.translate(ox + dx, oy + dy);
  ctx.scale(k, k);
  ctx.drawImage(part, part.x - ox, part.y - oy);
  ctx.restore();
}

export function rr(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, round = 0): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, Math.max(0, round));
}

export function card(ctx: PaintContext, rect: Rect, fill: Paint, shade = 1, border: string | null = 'rgba(0,0,0,.1)', blur = 14, dy = 4): void {
  const frame = rect.length >= 5;
  rr(ctx, ...rect);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,' + (frame ? shade * 0.12 : 0) + ')';
  ctx.shadowBlur = blur * ctx.z;
  ctx.shadowOffsetY = dy * ctx.z;
  ctx.fillStyle = color(fill);
  ctx.fill();
  ctx.restore();
  if (frame && border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
}

export function clip(ctx: CanvasRenderingContext2D, box: Rect, paint: () => void): void {
  ctx.save();
  rr(ctx, ...box);
  ctx.clip();
  paint();
  ctx.restore();
}

export function view(ctx: CanvasRenderingContext2D, [scale, x, y]: View, paint: () => void): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  paint();
  ctx.restore();
}

export function reveal(ctx: CanvasRenderingContext2D, part: Sprite, progress: number, direction = 'x'): void {
  if (progress <= 0) return;
  const w = direction === 'x' ? progress * part.width : part.width;
  const h = direction === 'y' ? progress * part.height : part.height;
  ctx.save();
  ctx.beginPath();
  ctx.rect(part.x, part.y, w, h);
  ctx.clip();
  put(ctx, part);
  ctx.restore();
}

export function box(part: Sprite, round = 0): Rect {
  return [part.x, part.y, part.width, part.height, round];
}
