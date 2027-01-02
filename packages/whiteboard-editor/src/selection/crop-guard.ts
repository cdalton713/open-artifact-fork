/**
 * Cropping a picture someone else changes: when a change from elsewhere
 * takes the picture away, swaps it, or resizes it, cropping stops, its
 * gestures with it, and a notice says why. The crop is not kept: crops
 * write as they go, so what cropping changed is taken back wherever the
 * change from elsewhere left it as it was. Also what ending a crop says.
 *
 * The crop frame (`SelectionOverlay.tsx`) listens. Also which picture on
 * the board is the one to crop, and whether it shows.
 */

import { uiText } from '../i18n/locale.ts';
import { DEFAULT_IMAGE_CROP, centerUncroppedImageAxes, imageCropsEqual, svgToBase64DataUrl, UNREADABLE_DRAWING_SVG, type Board, type BoardElement, type ElementId, type ImageCrop, type ImageElement } from '@openartifactsai/whiteboard-core';

/** Said when cropping stops because someone else changed the picture. */
export const MISSING_CROP_IMAGE = uiText('This image isn\u2019t showing, so there is nothing to crop.');

const elementSelector = (id: ElementId): string => `.wb-surface [data-wb-id="${CSS.escape(id)}"]`;

/** The picture an image element shows: not what lies under its rubbed out layers, nor a picture being wiped away. */
export function cropPreview(id: ElementId): HTMLImageElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLImageElement>(`${elementSelector(id)} .wb-image-clip:not(.wb-under) > img:not([data-wb-wipe='out'])`);
}

/** Calls `changed` whenever {@link cropPreview} may have another picture; returns a function that stops. */
export function watchCropPreview(id: ElementId, changed: () => void): () => void {
  const element = document.querySelector(elementSelector(id));
  if (element === null) return () => undefined;
  const observer = new MutationObserver(changed);
  observer.observe(element, { subtree: true, childList: true, attributeFilter: ['src'] });
  return () => observer.disconnect();
}

const UNREADABLE_DRAWING_SRC = svgToBase64DataUrl(UNREADABLE_DRAWING_SVG);

/** Whether an `<img>` shows a picture: loaded, and not the grey box of a drawing that cannot be read. */
export function showsPicture(image: Pick<HTMLImageElement, 'src' | 'complete' | 'naturalWidth' | 'naturalHeight'>): boolean {
  return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && image.src !== UNREADABLE_DRAWING_SRC;
}

export function cropAvailable(id: ElementId): boolean {
  const image = cropPreview(id);
  return image !== null && showsPicture(image);
}

export const CROP_IMAGE_CHANGED_ELSEWHERE = uiText('The image changed while you were cropping, so the crop was not kept.');

/** A picture's frame on the board and its crop. */
export interface ImageFraming {
  box: Pick<ImageElement, 'x' | 'y' | 'w' | 'h'>;
  crop: ImageCrop | undefined;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The framing that takes back what cropping changed (`start` → `before`)
 * in each value the change from elsewhere (`before` → `after`) left as it
 * was, so a picture moved elsewhere keeps the move and loses the crop;
 * `undefined` when there is nothing to take back.
 */
export function framingWithoutCrop(start: ImageFraming, before: ImageFraming, after: ImageFraming): ImageFraming | undefined {
  const back = <T>(from: T, was: T, now: T): T => (same(now, was) ? from : now);
  const box = {
    x: back(start.box.x, before.box.x, after.box.x),
    y: back(start.box.y, before.box.y, after.box.y),
    w: back(start.box.w, before.box.w, after.box.w),
    h: back(start.box.h, before.box.h, after.box.h),
  };
  const result: ImageFraming = { box, crop: back(start.crop, before.crop, after.crop) };
  return same(result, after) ? undefined : result;
}

/** The framing of image `id` on `board`, if it is there. */
export function framingIn(board: Board, id: ElementId): ImageFraming | undefined {
  const image = board.content.elements.find((element) => element.id === id);
  return image?.type === 'image' ? { box: { x: image.x, y: image.y, w: image.w, h: image.h }, crop: image.crop } : undefined;
}

/** Whether a change from elsewhere, `previous` → `next`, changed the picture being cropped: removed it, or changed its source or size. */
export function cropPictureChanged(previous: BoardElement | undefined, next: BoardElement | undefined): boolean {
  if (previous === next) return false;
  if (next?.type !== 'image') return true;
  if (previous?.type !== 'image') return true;
  return next.src !== previous.src || next.video !== previous.video || next.w !== previous.w || next.h !== previous.h;
}

/** Whether the remote change `previous` → `next` changed image `id` being cropped. */
export function cropTargetChanged(id: ElementId, next: Board, previous: Board): boolean {
  const find = (board: Board): BoardElement | undefined => board.content.elements.find((element) => element.id === id);
  return cropPictureChanged(find(previous), find(next));
}

/**
 * Said as cropping ends, from how the picture was framed when it began to
 * how it is framed now (`natural`: the picture's own size): "Cropped." when
 * the frame moved or a crop is left, "Crop removed." when a crop was taken
 * off, nothing when it is as it was.
 */
export function cropEndMessage(from: ImageFraming, to: ImageFraming, natural: { w: number; h: number }): string | undefined {
  const crop = (framing: ImageFraming): ImageCrop | undefined => centerUncroppedImageAxes(framing.box, natural, framing.crop ?? DEFAULT_IMAGE_CROP);
  const [before, after] = [crop(from), crop(to)];
  const moved = from.box.x !== to.box.x || from.box.y !== to.box.y || from.box.w !== to.box.w || from.box.h !== to.box.h;
  if (!moved && imageCropsEqual(after, before)) return undefined;
  return moved || after !== undefined ? uiText('Cropped.') : uiText('Crop removed.');
}
