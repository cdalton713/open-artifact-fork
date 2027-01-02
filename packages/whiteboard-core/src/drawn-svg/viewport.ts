import { coverImageScale, imageCropNormalizedViewport, imageCropRect } from '../image-crop.ts';
import { elementTurn, type ImageElement } from '../schema.ts';
import type { LayerBox } from './layers.ts';
import type { SvgMatrix } from './svg-geometry.ts';
import type { XmlElement } from './xml.ts';

export type DrawingViewport = readonly [x: number, y: number, width: number, height: number];

export interface DrawingSpace {
  view: DrawingViewport;
  page: DrawingViewport;
  corner: [number, number];
  offset: [number, number];
}

const decimal = (s: string): boolean => /^-?[0-9]+(?:\.[0-9]+)?$/.test(s);
const epsilon = 1e-6;

function dimensions(words: string[]): DrawingViewport | undefined {
  if (words.length !== 4 || !words.every(decimal)) return undefined;
  const [x, y, w, h] = words.map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return undefined;
  return [x, y, w, h];
}

function frameInside(frame: DrawingViewport, page: DrawingViewport): boolean {
  return [0, 1].every((axis) => {
    const length = page[axis + 2], extent = frame[axis + 2];
    const before = page[axis] - frame[axis];
    return length >= 1 && 3 * length + epsilon >= extent && before >= -epsilon && before + length <= extent + epsilon;
  });
}

export function drawingSpace(root: Pick<XmlElement, 'getAttribute'>): DrawingSpace | undefined {
  const text = root.getAttribute('viewBox')?.trim();
  if (!text) return undefined;
  const view = dimensions(text.replace(/[ \t\r\n\f]*,[ \t\r\n\f]*/g, ' ').split(/[ \t\r\n\f]+/));
  const tag = root.getAttribute('class');
  if (!view) return undefined;
  const original = tag?.startsWith('of ') && dimensions(tag.substring(3).split(' '));
  const page = original && frameInside(view, original) ? original : view;
  return { view, page, corner: [page[0], page[1]], offset: [page[0] - view[0], page[1] - view[1]] };
}

export function moveDrawingToOrigin(root: XmlElement): void {
  const view = drawingSpace(root)?.view;
  if (view && (view[0] || view[1])) root.setAttribute('viewBox', `0 0 ${view[2]} ${view[3]}`);
}

/** Express an SVG matrix in axes whose origin is x,y. */
export function matrixAtCorner(place: SvgMatrix, x: number, y: number): SvgMatrix {
  if (x === 0 && y === 0) return place;
  const [a, b, c, d, tx, ty] = place;
  return [a, b, c, d, tx + x * (a - 1) + c * y, ty + b * x + (d - 1) * y];
}

const overflowRatio = 0.02;

function paddingAxis(length: number, low: number, high: number, before: number, after: number, bleed: number): [number, number] {
  const pad = (outside: number, reserved: number, other: number): number => {
    if (outside <= length * overflowRatio) return reserved;
    const cap = Math.min(length, length * 2 - other);
    return Math.max(reserved, Math.min(cap, Math.ceil(outside + bleed)));
  };
  return [pad(-low, before, after), pad(high - length, after, before)];
}

/** Measured and retained boxes use coordinates relative to the page. */
export function fitDrawingViewport(page: DrawingViewport, marks: readonly LayerBox[], retained?: LayerBox): DrawingViewport {
  const [x, y, w, h] = page;
  let west = 0, east = w, north = 0, south = h;
  for (const [left, top, right, bottom] of marks) {
    west = Math.min(west, left);
    east = Math.max(east, right);
    north = Math.min(north, top);
    south = Math.max(south, bottom);
  }
  const [x1, y1, x2, y2] = retained ?? [0, 0, w, h];
  const bleed = Math.max(w, h) / 20;
  const [left, right] = paddingAxis(w, west, east, Math.max(0, -x1), Math.max(0, x2 - w), bleed);
  const [top, bottom] = paddingAxis(h, north, south, Math.max(0, -y1), Math.max(0, y2 - h), bleed);
  if (!(left || top || right || bottom)) return page;
  const clean = (n: number) => Math.round(1e8 * n) / 1e8 || 0;
  return [clean(x - left), clean(y - top), clean(w + left + right), clean(h + top + bottom)];
}

function edges([x, y, w, h]: DrawingViewport, page: DrawingViewport): LayerBox {
  return [x - page[0], y - page[1], x + w - page[0], y + h - page[1]];
}

export function cropOnDrawing(image: Pick<ImageElement, 'crop' | 'w' | 'h'>, space: DrawingSpace): LayerBox | undefined {
  if (!image.crop) return undefined;
  const { view, page } = space;
  const crop = imageCropNormalizedViewport(image, { w: view[2], h: view[3] }, image.crop);
  const [left, top, right, bottom] = edges(view, page);
  const outward = (high: number, base: number) => base + Math.ceil(high - base - 0.001);
  const x = left + crop.x * view[2];
  const y = top + crop.y * view[3];
  return [
    Math.max(left, Math.floor(x + 0.001)),
    Math.max(top, Math.floor(y + 0.001)),
    Math.min(right, outward(x + crop.w * view[2], page[2])),
    Math.min(bottom, outward(y + crop.h * view[3], page[3])),
  ];
}

export function preserveDrawingSpace({ view, page }: DrawingSpace, oldMarks: readonly LayerBox[], crop?: LayerBox): LayerBox | undefined {
  if (view.every((n, at) => n === page[at])) return crop;
  const automatic = edges(fitDrawingViewport(page, oldMarks, crop), page);
  const saved = edges(view, page);
  const fallback: LayerBox = crop ?? [0, 0, page[2], page[3]];
  const keep = (i: number): number => {
    const gap = saved[i] - automatic[i];
    const threshold = 1 + overflowRatio * page[2 + i % 2];
    return (i < 2 ? gap < -threshold : gap > threshold) ? saved[i] : fallback[i];
  };
  return [keep(0), keep(1), keep(2), keep(3)];
}

type DrawingFrame = Pick<ImageElement, 'x' | 'y' | 'w' | 'h' | 'crop'>;

/** Keep the paper fixed on the board, even when the drawing is rotated. */
export function resizedDrawing(image: ImageElement, before: DrawingViewport, after: DrawingViewport, contain: boolean): DrawingFrame {
  const { x, y, w, h, crop } = image;
  if (crop) {
    const old = imageCropRect(image, { w: before[2], h: before[3] }, crop);
    const scale = old.w / before[2];
    const pan = (axis: number, origin: number, length: number, last: number) => {
      const travel = length - scale * after[axis + 2];
      return Math.abs(travel) < length * 0.0001 ? last : (origin + (after[axis] - before[axis]) * scale) / travel;
    };
    const zoom = scale / coverImageScale(image, { w: after[2], h: after[3] });
    return { x, y, w, h, crop: { zoom, x: pan(0, old.x, w, crop.x), y: pan(1, old.y, h, crop.y) } };
  }
  const sx = w / before[2], sy = h / before[3];
  const wide = sx * after[2], high = sy * after[3];
  const displacement = (axis: number, factor: number) => {
    const center = (view: DrawingViewport) => view[axis] + view[axis + 2] / 2;
    return (center(after) - center(before)) * (contain ? Math.min(sx, sy) : factor);
  };
  const dx = displacement(0, sx), dy = displacement(1, sy);
  const angle = elementTurn(image) * Math.PI / 180;
  const rounded = (n: number) => Math.round(n * 1e4) / 1e4 || 0;
  return {
    x: rounded(x + (w - wide) / 2 + dx * Math.cos(angle) - dy * Math.sin(angle)),
    y: rounded(y + (h - high) / 2 + dx * Math.sin(angle) + dy * Math.cos(angle)),
    w: rounded(wide), h: rounded(high),
  };
}
