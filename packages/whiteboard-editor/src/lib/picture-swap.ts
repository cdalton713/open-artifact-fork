/**
 * Which picture a drawing's view shows while its next one is made. A drawing
 * that is to be painted keeps showing its last picture until the painting is
 * there, and a new look wipes over the old one. The last picture only stands
 * in on the same tone of board and in the same crop; a wipe also needs the
 * same frame.
 */

import type { DrawingLook } from '@openartifactsai/whiteboard-core';
import type { DrawnPen } from '../export/drawn-svg.ts';

/** A drawing's picture, ready to show. */
export interface DrawingPicture {
  url: string;
  /** The key its painting is kept by; `undefined` when it was not painted. */
  painting: string | undefined;
  /** The look it is drawn in; `undefined` when it could not be drawn in its own. */
  look: DrawingLook | undefined;
  pen: DrawnPen;
  /** The element's size. */
  w: number;
  h: number;
  /** The element's crop, as text. */
  crop: string;
}

/** The picture a drawing should show now; `url` is `undefined` while it is being painted. */
export type WantedPicture = Omit<DrawingPicture, 'url'> & { url: string | undefined };

/** How long a wipe takes (`data-wb-wipe` in `elements.css`), ms. */
export const WIPE_MS = 500;

/** One picture going while another comes. */
export interface PictureWipe {
  from: DrawingPicture;
  /** The look and pen that come: they stay until the wipe is over, whatever is asked for meanwhile. */
  look: DrawingLook;
  pen: DrawnPen;
}

export interface PictureSwap {
  /** The last picture that really showed. */
  shown?: DrawingPicture;
  wipe?: PictureWipe;
  /** Counts the wipes; it names the `<img>` of the picture that shows. */
  turn: number;
}

export const NO_PICTURE: PictureSwap = { turn: 0 };

const samePicture = (a: DrawingPicture, b: DrawingPicture): boolean =>
  a.url === b.url && a.painting === b.painting && a.look === b.look && a.pen === b.pen && a.crop === b.crop && sameFrame(a, b);

const sameFrame = (a: Pick<DrawingPicture, 'w' | 'h'>, b: Pick<DrawingPicture, 'w' | 'h'>): boolean => a.w === b.w && a.h === b.h;

/** Whether one picture may show in the other's place: on the same tone of board, in the same crop. */
const interchangeable = (a: Pick<DrawingPicture, 'pen' | 'crop'>, b: Pick<DrawingPicture, 'pen' | 'crop'>): boolean =>
  (a.pen === 'ink') === (b.pen === 'ink') && a.crop === b.crop;

/** The pen a drawing is drawn with now: the coming one while a wipe between two dark-board pens is on. */
export function wipingPen(swap: PictureSwap, pen: DrawnPen): DrawnPen {
  const coming = swap.wipe?.pen;
  return coming === undefined || coming === 'ink' || pen === 'ink' ? pen : coming;
}

/**
 * The swap once `wanted` is what the drawing should show; `swap` itself when
 * nothing changes. `still`: the page is captured frame by frame, where every
 * picture shows at once.
 */
export function swapPicture(swap: PictureSwap, wanted: WantedPicture, still: boolean): PictureSwap {
  const { shown, wipe, turn } = swap;
  const { url, look } = wanted;
  if (url === undefined) return wipe === undefined ? swap : endWipe(swap);
  const now: DrawingPicture = { ...wanted, url };
  if (wipe !== undefined && (still || look === undefined || !sameFrame(wipe.from, now) || !interchangeable(wipe.from, now))) return { shown: now, turn };
  if (shown !== undefined && samePicture(shown, now)) return swap;
  if (wipe !== undefined) return { ...swap, shown: now };
  const changed = shown !== undefined && (shown.look !== look || (shown.pen !== now.pen && shown.url !== url));
  if (still || look === undefined || shown === undefined || !changed || !sameFrame(shown, now) || !interchangeable(shown, now)) return { shown: now, turn };
  return { shown: now, wipe: { from: shown, look, pen: now.pen }, turn: turn + 1 };
}

/** The swap with its wipe over: only the new picture shows. */
export function endWipe({ shown, turn }: PictureSwap): PictureSwap {
  return shown === undefined ? { turn } : { shown, turn };
}

/** The swap without the picture at `url`, which can no longer be drawn. */
export function dropPicture(swap: PictureSwap, url: string): PictureSwap {
  if (swap.shown?.url === url) return { turn: swap.turn };
  return swap.wipe?.from.url === url ? endWipe(swap) : swap;
}

/** The address of a picture of the swap whose painting is not kept any more, if there is one. */
export function lostPicture({ shown, wipe }: PictureSwap, painted: ReadonlyMap<string, string>): string | undefined {
  return [shown, wipe?.from].find((picture) => picture?.painting !== undefined && painted.get(picture.painting) !== picture.url)?.url;
}

/** The last picture, when it shows in place of one still being painted. */
export function standIn(swap: PictureSwap, wanted: WantedPicture, still: boolean): DrawingPicture | undefined {
  const { shown } = swap;
  return wanted.url === undefined && !still && shown !== undefined && interchangeable(shown, wanted) ? shown : undefined;
}

/** Whether a picture made for another frame shows whole in this one, rather than filling it. */
export function showsWhole(picture: DrawingPicture, frame: Pick<DrawingPicture, 'w' | 'h'>): boolean {
  return !sameFrame(picture, frame);
}
