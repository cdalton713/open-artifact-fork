import { isFiniteNumber, isPlainObject } from '../json.ts';
import type { LaidRecord } from './laid.ts';

/** Position in the space the caption can travel. Size multiplies the type. Width is a share of the picture. */
export interface CaptionPlace {
  x: number;
  y: number;
  size?: number;
  wide?: number;
}
export const HOME_CAPTION: Readonly<CaptionPlace> = { x: 0.5, y: 0.94 };

const limits = { x: [0, 1], y: [0, 1], size: [0.5, 3], wide: [0.15, 1] } as const;

function valid(field: keyof CaptionPlace, input: unknown): input is number {
  const [low, high] = limits[field];
  return isFiniteNumber(input) && input >= low && input <= high;
}

export function readCaptionPlace(value: unknown): CaptionPlace | undefined {
  if (!isPlainObject(value) || !valid('x', value.x) || !valid('y', value.y)) return;
  const place: CaptionPlace = { x: value.x, y: value.y };
  if (valid('size', value.size)) place.size = value.size;
  if (valid('wide', value.wide)) place.wide = value.wide;
  return place;
}

/** Snap a drag or key adjustment to thousandths inside the allowed range. */
export function captionValue(field: keyof CaptionPlace, value: number): number {
  const [lo, hi] = limits[field];
  return Math.round(1000 * Math.max(lo, Math.min(hi, value))) / 1000;
}

export function resizeCaption(place: CaptionPlace, desired: number): CaptionPlace {
  const size = captionValue('size', desired);
  const result: CaptionPlace = { x: place.x, y: place.y };
  if (size !== 1) result.size = size;
  if (place.wide !== undefined) result.wide = captionValue('wide', place.wide * size / (place.size ?? 1));
  return result;
}

export function placeCaptions(record: LaidRecord, next: CaptionPlace): LaidRecord {
  const result = { ...record };
  if (next.x === HOME_CAPTION.x && next.y === HOME_CAPTION.y && next.size === undefined && next.wide === undefined) delete result.captionsAt;
  else result.captionsAt = next;
  return result;
}

interface Picture {
  width: number;
  height: number;
}

interface CaptionBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function captionInset(picture: Picture): number {
  return Math.round(0.02 * Math.min(picture.width, picture.height));
}

/** Invert a move using the room left over after subtracting the caption itself. */
export function movedCaption(box: CaptionBox, picture: Picture): Pick<CaptionPlace, 'x' | 'y'> {
  const edge = captionInset(picture);
  const w = Math.max(1, picture.width - box.w - 2 * edge);
  const h = Math.max(1, picture.height - box.h - 2 * edge);
  return {
    x: w < picture.width / 200 ? HOME_CAPTION.x : captionValue('x', (box.x - edge) / w),
    y: captionValue('y', (box.y - edge) / h),
  };
}

export function placedCaption({ x, y, wide }: CaptionPlace, { w, h }: Pick<CaptionBox, 'w' | 'h'>, picture: Picture): CaptionBox {
  const edge = captionInset(picture);
  const whole = picture.width - 2 * edge;
  const width = wide === undefined ? w : Math.min(wide * picture.width, whole);
  return {
    w: width,
    h,
    x: edge + x * Math.max(1, whole - width),
    y: edge + y * Math.max(1, picture.height - h - 2 * edge),
  };
}
