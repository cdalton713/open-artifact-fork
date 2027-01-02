/**
 * Where a diagram opened on its own is drawn (DiagramView.tsx): how large, and where its top left corner is in the
 * window. Pure.
 */

export interface Size {
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A diagram's top left corner in the window and how large it is drawn (1: its own size). */
export interface Place extends Point {
  zoom: number;
}

/** A pinch as it began: where the diagram was, how far apart the fingers were, and the point between them. */
export interface PinchStart {
  place: Place;
  apart: number;
  middle: Point;
}

/** The largest a diagram is drawn. */
const MOST = 4;
/** The largest a small diagram is drawn to fill the window. */
const FIT_MOST = 2;
/** What + and − change the size by. */
const STEP = 1.5;

/** The window's edges a diagram stands clear of: the close button is above it, the zoom buttons are below. */
const edges = (room: Size) => ({ side: room.w < 640 ? 16 : 40, top: 56, bottom: 72 });

/** The size at which the whole diagram shows. */
export function fitZoom(drawing: Size, room: Size): number {
  const { side, top, bottom } = edges(room);
  return Math.min(FIT_MOST, Math.max(1, room.w - 2 * side) / drawing.w, Math.max(1, room.h - top - bottom) / drawing.h);
}

/** Between the whole diagram (or its own size, for a small one) and four times its size. */
export function zoomLimits(drawing: Size, room: Size): { least: number; most: number } {
  return { least: Math.min(1, fitZoom(drawing, room)), most: MOST };
}

/** One direction of {@link settled}: in the middle while it fits, else no further than its own ends. */
function settledAlong(at: number, drawn: number, from: number, to: number): number {
  const free = to - from - drawn;
  return free >= 0 ? from + free / 2 : Math.min(from, Math.max(to - drawn, at));
}

/** `place`, moved so that no part of the window is left empty that the diagram could fill. */
export function settled(place: Place, drawing: Size, room: Size): Place {
  const { side, top, bottom } = edges(room);
  return {
    zoom: place.zoom,
    x: settledAlong(place.x, drawing.w * place.zoom, side, room.w - side),
    y: settledAlong(place.y, drawing.h * place.zoom, top, room.h - bottom),
  };
}

/** The whole diagram, in the middle. */
export const fitted = (drawing: Size, room: Size): Place => settled({ x: 0, y: 0, zoom: fitZoom(drawing, room) }, drawing, room);

export const isFitted = (place: Place, drawing: Size, room: Size): boolean => Math.abs(place.zoom / fitZoom(drawing, room) - 1) < 0.001;

/** Draws the diagram at `zoom`, with the point of it that is at `at` staying there. */
export function zoomedAt(place: Place, zoom: number, at: Point, drawing: Size, room: Size): Place {
  const { least, most } = zoomLimits(drawing, room);
  const next = Math.min(most, Math.max(least, zoom));
  const by = next / place.zoom;
  return settled({ zoom: next, x: at.x - (at.x - place.x) * by, y: at.y - (at.y - place.y) * by }, drawing, room);
}

/** The size one press of + or − leads to; the diagram's own size is never stepped over. */
export function steppedZoom(zoom: number, direction: 'in' | 'out'): number {
  const next = direction === 'in' ? zoom * STEP : zoom / STEP;
  return (zoom < 0.999 && next > 1) || (zoom > 1.001 && next < 1) ? 1 : next;
}

/** What a double-click or double tap leads to: from the whole diagram to its own size (or twice as large, for a small one), else back to the whole of it. */
export function toggledAt(place: Place, at: Point, drawing: Size, room: Size): Place {
  if (!isFitted(place, drawing, room)) return fitted(drawing, room);
  return zoomedAt(place, place.zoom < 0.8 ? 1 : place.zoom * 2, at, drawing, room);
}

/** After the window changed size: still the whole diagram if it was, else the same point in the middle. */
export function resized(place: Place, drawing: Size, before: Size, after: Size): Place {
  if (isFitted(place, drawing, before)) return fitted(drawing, after);
  return zoomedAt({ ...place, x: place.x + (after.w - before.w) / 2, y: place.y + (after.h - before.h) / 2 }, place.zoom, { x: after.w / 2, y: after.h / 2 }, drawing, after);
}

export function pinchStart(place: Place, first: Point, second: Point): PinchStart {
  return { place, apart: Math.hypot(first.x - second.x, first.y - second.y), middle: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } };
}

/** Where two fingers have taken the diagram: the point that was between them still is. */
export function pinched(start: PinchStart, first: Point, second: Point, drawing: Size, room: Size): Place {
  const now = pinchStart(start.place, first, second);
  const { least, most } = zoomLimits(drawing, room);
  const zoom = Math.min(most, Math.max(least, start.apart > 0 ? (start.place.zoom * now.apart) / start.apart : start.place.zoom));
  const by = zoom / start.place.zoom;
  return settled({ zoom, x: now.middle.x - (start.middle.x - start.place.x) * by, y: now.middle.y - (start.middle.y - start.place.y) * by }, drawing, room);
}

export interface ViewerKey {
  key: string;
  code?: string;
  shiftKey: boolean;
  altKey: boolean;
}

/** What a key asks of the viewer. Shift+1 is told by where the key is, since what it types differs between layouts. */
export function viewerKeyOf(event: ViewerKey): 'in' | 'out' | 'fit' | 'reset' | Point | null {
  if (event.altKey) return null;
  if (event.shiftKey && event.code === 'Digit1') return 'fit';
  if (event.key === '+' || event.key === '=') return 'in';
  if (event.key === '-' || event.key === '_') return 'out';
  if (event.key === '0') return 'reset';
  const far = event.shiftKey ? 240 : 80;
  if (event.key === 'ArrowLeft') return { x: far, y: 0 };
  if (event.key === 'ArrowRight') return { x: -far, y: 0 };
  if (event.key === 'ArrowUp') return { x: 0, y: far };
  if (event.key === 'ArrowDown') return { x: 0, y: -far };
  return null;
}
