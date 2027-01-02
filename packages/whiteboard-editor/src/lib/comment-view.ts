/** Where the view goes to show a comment: the thing it is on, its pin, and room beside the pin for its card. */

import { centerCameraOn, fitsInViewport, panCameraBy, panCameraToReveal, type Box, type Camera, type ViewInsets, type ViewSize } from '@openartifactsai/whiteboard-core';
import type { Point } from './camera.ts';

/** Below this zoom text is too small to read, so showing a comment zooms in. */
export const READABLE_ZOOM = 0.6;
/** The room kept around the thing the comment is on, in screen pixels. */
const MARGIN = 48;

export interface CommentView extends ViewSize {
  insets: ViewInsets;
  zoom: { min: number; max: number };
  /** The screen pixels a pin and the card opened beside it take. */
  cardRoom: number;
}

/** The view's width left of the open comments list; the whole width when what is left could not hold a comment's card. */
export function widthBesideList(width: number, list: number, cardRoom: number): number {
  return width - list >= cardRoom ? width - list : width;
}

function isOutOfSight(camera: Camera, box: Box, view: CommentView): boolean {
  const right = camera.x + view.w / camera.zoom;
  const bottom = camera.y + Math.max(1, view.h - view.insets.bottom) / camera.zoom;
  return box.x > right || box.x + box.w < camera.x || box.y > bottom || box.y + box.h < camera.y;
}

/** The view that shows `box` large enough to read: the least pan when the zoom already does, else centered. */
function showReadably(camera: Camera, box: Box, view: CommentView): Camera {
  const height = Math.max(1, view.h - view.insets.top - view.insets.bottom);
  const margin = Math.min(MARGIN, view.w / 6, height / 6);
  const whole = Math.min((view.w - margin * 2) / Math.max(1, box.w), (height - margin * 2) / Math.max(1, box.h));
  const wanted = Math.min(whole, camera.zoom < READABLE_ZOOM ? 1 : camera.zoom);
  const least = Math.min(camera.zoom, READABLE_ZOOM);
  const zoom = Math.min(view.zoom.max, Math.max(view.zoom.min, wanted, least));
  if (zoom === camera.zoom && whole >= zoom && !isOutOfSight(camera, box, view)) return panCameraToReveal(camera, box, view, view.insets, margin);
  const centered = {
    x: box.x + box.w / 2 - view.w / 2 / zoom,
    y: box.y + box.h / 2 - (view.insets.top + height / 2) / zoom,
    zoom,
  };
  return zoom > whole ? panCameraToReveal(centered, box, view, view.insets, margin) : centered;
}

/**
 * The view for a comment on `box` with its pin at `pin`; the same camera when
 * both, and the card's room, already show. A box too large to show whole
 * gives way to its pin.
 */
export function cameraForComment(camera: Camera, box: Box, pin: Point, view: CommentView): Camera {
  const { insets, cardRoom } = view;
  const shown = showReadably(camera, box, view);
  const whole = fitsInViewport(shown, box, view, insets, 0);
  const pinBox = { ...pin, w: 0, h: 0 };
  if (whole && shown === camera && (pin.x - camera.x) * camera.zoom + cardRoom <= view.w) return camera;
  if (!whole && camera.zoom >= READABLE_ZOOM && panCameraToReveal(camera, pinBox, view, insets, MARGIN) === camera) return camera;

  const centered = whole ? centerCameraOn(shown, box, view, insets) : centerCameraOn({ ...camera, zoom: Math.max(camera.zoom, READABLE_ZOOM) }, pinBox, view, insets);
  const { zoom } = centered;
  const short = (pin.x - centered.x) * zoom + cardRoom - view.w;
  if (short <= 0) return centered;
  const spare = ((whole ? box.x : pin.x) - centered.x) * zoom - MARGIN / 2;
  if (short <= spare) return panCameraBy(centered, -short, 0);
  // No room beside the pin: a pin near the top of something narrow keeps the space above and left of it for the card.
  if (!whole || box.w * zoom >= cardRoom || pin.y >= box.y + box.h / 2) return centered;
  return {
    zoom,
    x: Math.min(centered.x, box.x + box.w - (view.w - MARGIN / 2) / zoom),
    y: Math.min(centered.y, box.y + box.h - (view.h - insets.bottom - MARGIN / 2) / zoom),
  };
}
