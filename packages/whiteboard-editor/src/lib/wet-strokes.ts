/**
 * When brush strokes are painted wet, and the cache key of one painting.
 * Pictures of the board always paint them wet; the board and the stroke
 * being drawn need the paint to run here, and draw vector paint in a frame
 * capture. While pictures and embeds are paused after an interrupted load,
 * the board's strokes draw vector paint, and so does a crayon being drawn.
 */

import { BRUSH_REVISION, drawingStrokeDigest, isWetBrush, paintDigest, replaySampleExtent, strokeInside, type StrokeReplay, type ColorScheme, type StrokeBrush, type WetStroke } from '@openartifactsai/whiteboard-core';

/** Where a stroke is drawn: on the board, as it is being drawn, or in a picture of the board. */
export type WetPlace = 'board' | 'drawing' | 'picture';

/** What decides whether a stroke is painted wet. */
export interface WetWay {
  brush: StrokeBrush | undefined;
  place: WetPlace;
  /** Pictures and embeds are paused after an interrupted load. */
  paused: boolean;
  /** The page is being captured frame by frame. */
  capture: boolean;
  /** Wet paint can be laid here. */
  engine: boolean;
}

/** True when a stroke is painted wet; otherwise it is drawn in vector paint. */
export function paintsWet({ brush, place, paused, capture, engine }: WetWay): boolean {
  if (!isWetBrush(brush)) return false;
  if (place === 'picture') return true;
  if (!engine || capture) return false;
  return !paused || (place === 'drawing' && brush !== 'pencil');
}

/** True when the page is being captured frame by frame. One still picture of it (`still`) can wait for its paint. */
export function inFrameCapture(): boolean {
  if (typeof document === 'undefined') return false;
  const capture = document.documentElement.getAttribute('data-frame-capture');
  return capture !== null && capture !== 'still';
}

/** The fields a wet painting is made from. */
export interface WetStrokeFields extends Pick<WetStroke, 'wet' | 'edit'> {
  id: string;
  points: readonly number[];
  width: number;
  color: string;
  brush: StrokeBrush;
}

const pointKeys = new WeakMap<readonly number[], string>();

/** The coordinates participate even when pressure and timing are unavailable. */
export function wetPointsKey(points: readonly number[]): string {
  const cached = pointKeys.get(points);
  if (cached !== undefined) return cached;
  const digest = paintDigest(points.join(','));
  pointKeys.set(points, digest);
  return digest;
}

const recipes = new WeakMap<StrokeReplay, Map<string, string>>();

export function recordingKey({ edit, wet, brush, color }: WetStrokeFields): string {
  if (edit) return drawingStrokeDigest(edit);
  if (!wet) return '';
  const name = brush + color;
  let byInk = recipes.get(wet);
  if (!byInk) {
    byInk = new Map();
    recipes.set(wet, byInk);
  }
  const saved = byInk.get(name);
  if (saved) return saved;
  const { size, seed, zoom, pen, joins, points } = wet;
  const key = paintDigest([name, size, seed, zoom, pen, joins, points].join(','));
  byInk.set(name, key);
  return key;
}

interface Preview {
  left: number;
  top: number;
  w: number;
  h: number;
  scale: number;
}

type RecordedPath = Pick<StrokeReplay, 'points' | 'size'>;

/** Map the painted cell from the current stroke back to the coordinates used by its saved samples. */
export function recordingPreview(cell: Preview & { bounds: readonly number[] }, recorded: readonly number[]): Preview {
  const [x, y, right, bottom] = cell.bounds;
  const [u, v, endU, endV] = recorded;
  const sx = right > x && endU > u ? (endU - u) / (right - x) : 1;
  const sy = bottom > y && endV > v ? (endV - v) / (bottom - y) : 1;
  return {
    left: u + (cell.left - x) * sx,
    top: v + (cell.top - y) * sy,
    w: cell.w * sx,
    h: cell.h * sy,
    scale: cell.scale,
  };
}

export function previewScale(cell: Preview, stroke: RecordedPath): number {
  return strokeInside([cell.left, cell.top, cell.w, cell.h], stroke, stroke.size) ? cell.scale : 0;
}

export function wetPreviewFits(cell: Preview, stroke: RecordedPath, brush: StrokeBrush, scale: number, wash: readonly RecordedPath[] = [stroke]): boolean {
  if (cell.scale <= 0 || cell.scale > 1.01 * scale + 0.001 || !wash.length) return false;
  const { left, top, w, h } = cell;
  if (brush !== 'watercolor' && !strokeInside([left, top, w, h], stroke, -stroke.size * 1.5)) return false;
  const limit = stroke.size * 3 + 40;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const line of wash) {
    const [x, y, right, bottom] = replaySampleExtent(line.points) ?? [0, 0, 0, 0];
    const bleed = line.size * 1.5 + 12;
    x1 = Math.min(x1, x - bleed);
    y1 = Math.min(y1, y - bleed);
    x2 = Math.max(x2, right + bleed);
    y2 = Math.max(y2, bottom + bleed);
  }
  return left >= x1 - limit && top >= y1 - limit && left + w <= x2 + limit && top + h <= y2 + limit;
}

/** The cache key of one wet painting: the stroke, its points, width, color and brush, the scheme and the paint scale. */
export function wetStrokeKey(stroke: WetStrokeFields, scheme: ColorScheme, scale: number, seed?: number): string {
  // Identical coordinates can carry different pressure, tilt or timing.
  const recording = recordingKey(stroke);
  return `${stroke.id}|${BRUSH_REVISION}|${recording}|${wetPointsKey(stroke.points)}|${String(stroke.width)}|${stroke.color}|${stroke.brush}|${scheme}|${String(scale)}${seed === undefined ? '' : `|${seed}`}`;
}
