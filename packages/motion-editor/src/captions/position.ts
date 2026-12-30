import { captionInset, captionValue, movedCaption, placedCaption, resizeCaption, type CaptionPlace } from '@openartifactsai/motion-core';
import { resizeCentered, snapRect, type Guide, type Point, type Rect } from '../snap/geometry.ts';

export type Grip = 'move' | 'corner' | 'w' | 'e';

export interface CaptionGrab {
  grip: Grip;
  start: Point;
  place: CaptionPlace;
  box: Rect;
  width: number;
  height: number;
  scale: number;
}

export const relativeBox = (box: Rect, scale: number): Rect => ({ x: box.x * scale, y: box.y * scale, w: box.w * scale, h: box.h * scale });

/** Drag coordinates and snap distances use CSS pixels. The stored caption uses the film's own units. */
export function dragCaption(grab: CaptionGrab, pointer: Point, guides: readonly Guide[]): { place: CaptionPlace; hits: Guide[] } {
  const { grip, start, place, scale, width } = grab;
  const from = relativeBox(grab.box, scale);
  const dx = pointer.x - start.x;
  const dy = pointer.y - start.y;
  const center = from.x + from.w / 2;
  if (grip === 'corner') {
    const x = start.x - center;
    const y = start.y - from.y - from.h / 2;
    const amount = (dx * x + dy * y) / Math.max(1, x * x + y * y);
    return { place: resizeCaption(place, (place.size ?? 1) * (1 + amount)), hits: [] };
  }
  const position = (box: Rect) => movedCaption(relativeBox(box, 1 / scale), grab);
  if (grip === 'move') {
    const bounded = position({ ...from, x: from.x + dx, y: from.y + dy });
    const at = relativeBox(placedCaption(bounded, grab.box, grab), scale);
    const snap = snapRect(at, guides);
    return { place: { ...place, ...position({ ...at, x: at.x + snap.dx, y: at.y + snap.dy }) }, hits: snap.hits };
  }
  const { rect, hits } = resizeCentered(from, grip, dx, guides, {
    margin: captionInset(grab) * scale,
    least: width * scale * 0.15,
    picture: width * scale,
  });
  const x = position(rect).x;
  return { place: { ...place, x, wide: captionValue('wide', rect.w / (width * scale)) }, hits };
}

export function captionOpensMenu(event: Pick<MouseEvent, 'detail' | 'buttons'> & { mozInputSource?: number }, touch: boolean): boolean {
  return touch || event.detail === 0 || event.buttons === 1 || event.mozInputSource === 0;
}

export function historyKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
  if (event.altKey || !(event.metaKey || event.ctrlKey)) return false;
  const key = event.key.toLowerCase();
  return key === 'z' || (key === 'y' && !event.shiftKey);
}
