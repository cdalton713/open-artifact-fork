import type { Point, Rect } from './timing.ts';

export type Sprite = HTMLCanvasElement & { x: number; y: number; see?: number; _m?: Sprite };
export type Picture = HTMLCanvasElement | HTMLImageElement;
export type Paint = string | readonly number[];

export function canvas(width: number, height: number): HTMLCanvasElement {
  return Object.assign(document.createElement('canvas'), { width, height });
}

export function crop(source: CanvasImageSource, x: number, y: number, w: number, h: number): Sprite {
  const image = Object.assign(canvas(w, h), { x, y });
  image.getContext('2d', { willReadFrequently: true })!.drawImage(source, -x, -y);
  return image;
}

function size(source: Picture): Rect {
  return [0, 0, 'naturalWidth' in source && source.naturalWidth || source.width, 'naturalHeight' in source && source.naturalHeight || source.height];
}

const pixels = (surface: HTMLCanvasElement): ImageData => surface.getContext('2d')!.getImageData(0, 0, surface.width, surface.height);
export const at = (source: CanvasImageSource, x: number, y: number): number[] => Array.from(pixels(crop(source, x, y, 1, 1)).data.subarray(0, 3));
export const color = (ink: Paint): string => typeof ink === 'string' ? ink : 'rgb(' + ink.slice(0, 3).join(',') + ')';

/** Recover the smallest opacity consistent with all three colour channels on a flat ground. */
export function cut(source: CanvasImageSource, x: number, y: number, w: number, h: number, ground: number[]): Sprite {
  const image = crop(source, x, y, w, h);
  const region = pixels(image);
  const bytes = region.data;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    let coverage = 0;
    for (let channel = 0; channel !== 3; channel++) {
      const bg = ground[channel]!;
      const difference = bytes[offset + channel]! - bg;
      if (Math.abs(difference) <= 4) continue;
      coverage = Math.max(coverage, difference / (difference < 0 ? -bg : 255.01 - bg));
    }
    bytes[offset + 3] = coverage < 0.02 ? 0 : coverage * 255;
    if (coverage < 0.02) continue;
    for (let channel = 0; channel !== 3; channel++) {
      const bg = ground[channel]!;
      bytes[offset + channel] = bg + (bytes[offset + channel]! - bg) / coverage;
    }
  }
  image.getContext('2d')!.putImageData(region, 0, 0);
  return image;
}

/** A changed pixel belongs to a sprite even if the screenshot is translucent. */
function difference(after: ImageData, before: ImageData, threshold: number): Uint8Array {
  const mask = new Uint8Array(after.width * after.height);
  for (let channel = 0; channel < after.data.length; channel++) {
    if (channel % 4 === 3) continue;
    if (Math.abs(after.data[channel]! - before.data[channel]!) > threshold) mask[channel >>> 2] = 1;
  }
  return mask;
}

/** Flood inward from the four borders. Unvisited pixels enclosed by the new outline stay opaque. */
function solid(mask: Uint8Array, width: number): void {
  const queue = new Uint32Array(mask.length);
  let tail = 0;
  const visit = (index: number): void => {
    if (mask[index] !== 0) return;
    mask[index] = 2;
    queue[tail++] = index;
  };
  for (let i = 0; i < width; i++) {
    visit(i);
    visit(mask.length - i - 1);
  }
  for (let i = 0; i < mask.length; i += width) {
    visit(i);
    visit(i + width - 1);
  }
  for (let head = 0; head < tail; head++) {
    const cell = queue[head]!;
    visit(cell - width);
    visit(cell + width);
    if (cell % width) visit(cell - 1);
    if ((cell + 1) % width) visit(cell + 1);
  }
  for (let i = 0; i < mask.length; i++) mask[i] = Number(mask[i] !== 2);
}

export function diff(after: CanvasImageSource, before: CanvasImageSource, x: number, y: number, w: number, h: number, fill = true, threshold = 14): Sprite {
  const result = crop(after, x, y, Math.ceil(w), Math.ceil(h));
  const region = pixels(result);
  const width = result.width;
  const mask = difference(region, pixels(crop(before, x, y, width, result.height)), threshold);
  if (fill) solid(mask, width);
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const upDown = (mask[pixel - width] ?? 0) + (mask[pixel + width] ?? 0);
    const left = pixel % width ? mask[pixel - 1]! : 0;
    const right = (pixel + 1) % width ? mask[pixel + 1]! : 0;
    region.data[pixel * 4 + 3] = mask[pixel] ? 255 : upDown + left + right >= 2 ? 110 : 0;
  }
  result.getContext('2d')!.putImageData(region, 0, 0);
  result.see = 1;
  return result;
}

/** Group nearby changed 8-pixel tiles. Sparse compression artefacts do not seed a patch. */
export function regions(mask: Uint8Array, width: number, height: number, gap: number): Rect[] {
  const cols = Math.ceil(width / 8);
  const rows = Math.ceil(height / 8);
  const hits = new Uint8Array(cols * rows);
  mask.forEach((value, i) => {
    const bin = Math.floor(i / (width * 8)) * cols + Math.floor((i % width) / 8);
    if (value) hits[bin] = hits[bin]! + 1;
  });
  const result: Rect[] = [];
  hits.forEach((count, index) => {
    if (count < 3) return;
    const stack = [index];
    let x1 = width, y1 = height, x2 = 0, y2 = 0, total = 0;
    while (stack.length) {
      const tile = stack.pop()!;
      const n = hits[tile]!;
      if (n < 3) continue;
      hits[tile] = 0;
      total += n;
      const x = tile % cols;
      const y = Math.floor(tile / cols);
      x1 = Math.min(x1, 8 * x - 6);
      y1 = Math.min(y1, 8 * y - 6);
      x2 = Math.max(x2, 8 * x + 14);
      y2 = Math.max(y2, 8 * y + 14);
      for (let row = Math.max(0, y - gap); row <= Math.min(rows - 1, y + gap); row++) {
        for (let col = Math.max(0, x - gap); col <= Math.min(cols - 1, x + gap); col++) {
          const neighbor = row * cols + col;
          if (hits[neighbor]! >= 3) stack.push(neighbor);
        }
      }
    }
    if (total <= 24) return;
    const left = Math.max(0, x1);
    const top = Math.max(0, y1);
    result.push([left, top, Math.min(width, x2) - left, Math.min(height, y2) - top]);
  });
  return result.sort(([ax, ay], [bx, by]) => Math.abs(ay - by) <= 20 ? ax - bx : ay - by);
}

export function changes(after: Picture, before: Picture, bounds: Rect = size(after), threshold = 24, gap = 2): Sprite[] {
  const [x, y, w, h] = bounds;
  const sample = (image: Picture): ImageData => pixels(crop(image, x, y, Math.ceil(w), Math.ceil(h)));
  const area = sample(after);
  return regions(difference(area, sample(before), threshold), area.width, area.height, gap)
    .map(([left, top, width, height]) => diff(after, before, x + left, y + top, width, height));
}

function nearby(image: Picture, x: number, y: number, width: number, height: number): Point {
  const middle = y + (height >> 1);
  if (x >= 3) return [x - 3, middle];
  if (x + width + 3 < image.width) return [x + width + 3, middle];
  return [x + (width >> 2), y + height + 3 < image.height ? y + height + 3 : y - 3];
}

export function clean(source: Picture, boxes: Rect[], fill?: Paint): Sprite {
  const [x, y, w, h] = size(source);
  const image = crop(source, x, y, w, h);
  const ctx = image.getContext('2d')!;
  for (const [left, top, width, height] of boxes) {
    const [px, py] = nearby(image, left, top, width, height);
    ctx.fillStyle = color(fill || Array.from(ctx.getImageData(px, py, 1, 1).data));
    ctx.fillRect(left, top, width, height);
  }
  return image;
}
