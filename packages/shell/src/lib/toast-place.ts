/**
 * Where the Shell's toasts go over a page that says where (`toastPlace` in its report): in the page's column of
 * notices, under them, as wide as the page's own toasts. Pure: no DOM, no store.
 */

import type { ChromeToastPlace } from '@openartifactsai/protocol';

/** A page's toasts are this wide at most, px. */
export const TOAST_COLUMN_MAX = 360;
/** A page's toasts are this wide at least, however narrow the page, px. */
export const TOAST_COLUMN_MIN = 160;
/** Space kept between the column and the frame's start side, and between the toasts and the frame's foot, px. */
export const TOAST_COLUMN_EDGE = 16;
/** The least height the toasts' text is given, px: a place lower than that leaves is moved up. */
export const TOAST_COLUMN_ROOM_MIN = 48;

/** A box on the Shell's page, from its rect: px from the window's top and left edges. */
export interface FrameBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The Shell's toasts' column: its top, its end side's distance from the window's end edge, its width, and how tall its toasts may grow (`room`), px. */
export interface ToastColumn {
  top: number;
  end: number;
  width: number;
  room: number;
}

/**
 * The column for `place`, given in the frame at `frame` on a page `view` wide and tall; `rtl`: the page reads right
 * to left, so the end edge is the left.
 */
export function toastColumn(place: ChromeToastPlace, frame: FrameBox, view: { width: number; height: number }, rtl: boolean): ToastColumn {
  const floor = Math.min(frame.bottom, view.height) - TOAST_COLUMN_EDGE;
  const top = Math.max(frame.top, Math.min(frame.top + place.top, floor - TOAST_COLUMN_ROOM_MIN));
  const free = frame.right - frame.left - place.end - TOAST_COLUMN_EDGE;
  return {
    top,
    end: (rtl ? frame.left : view.width - frame.right) + place.end,
    width: Math.min(TOAST_COLUMN_MAX, Math.max(TOAST_COLUMN_MIN, free)),
    room: Math.max(TOAST_COLUMN_ROOM_MIN, floor - top),
  };
}
