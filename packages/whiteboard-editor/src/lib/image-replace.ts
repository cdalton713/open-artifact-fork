/**
 * Where a picture or video put in place of another goes: as large as fits
 * the old one's frame with its own shape, centred there, turned the same way
 * and with the same link. The old one's crop goes with it, and so does alt
 * text that was only its file name.
 */

import { IMAGE_FRAME_PADDING, isSvgBase64DataUrl, type ImageElement } from '@openartifactsai/whiteboard-core';
import { isAutomaticPictureName } from './picture-names.ts';

/** What goes in place of a picture: where it is stored, and its own size (`null` when unknown). */
export interface ReplacementMedia {
  src: string;
  video?: string;
  size: { w: number; h: number } | null;
}

/** The picture `element` with `media` in its place (see the module comment). */
export function replacedImage(element: ImageElement, media: ReplacementMedia, inset = IMAGE_FRAME_PADDING): ImageElement {
  const { crop: _crop, alt, by: _by, video: _video, ...kept } = element;
  const next: ImageElement = {
    ...kept,
    src: media.src,
    ...(media.video !== undefined ? { video: media.video } : {}),
    ...(alt && !isAutomaticPictureName(alt) ? { alt } : {}),
  };
  const { size } = media;
  if (size === null || !(size.w > 0 && size.h > 0)) return next;
  const pad = isSvgBase64DataUrl(media.src) || Math.min(element.w, element.h) <= 2 * inset ? 0 : inset;
  const room = { w: element.w - 2 * pad, h: element.h - 2 * pad };
  const scale = Math.min(room.w / size.w, room.h / size.h);
  const w = Math.max(1, Math.round(size.w * scale)) + 2 * pad;
  const h = Math.max(1, Math.round(size.h * scale)) + 2 * pad;
  return { ...next, x: element.x + (element.w - w) / 2, y: element.y + (element.h - h) / 2, w, h };
}
