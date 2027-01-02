/**
 * What a crop starts from: the picture as it is drawn now. One shown whole
 * (`contain`) starts from the picture itself, without the empty room beside
 * it; one stretched to its frame (`fill`) is cropped as it is stretched.
 */

import { canCropPicture, isPinned, marginEdges, nodeAt, parseBorder, pinnedRectOf, readPx, round2, toRgba, type NodePath, type Slide, type StyleMap } from '@openartifactsai/slides-core';
import { CENTER, handleState, type CropPreview, type Size } from './crop.ts';

/** Less empty room than this beside a picture, both sides together, is left as it is. */
const LEAST_SPARE = 2;

export interface CropStart {
  /** The size the picture is cropped at, before any zoom. */
  natural: Size;
  start: CropPreview;
  /** The empty room taken off each side of the frame. */
  spare?: Size;
  /** The picture stays stretched, with a zoom for each axis. */
  stretched?: true;
}

const BORDERS = ['border', 'border-top', 'border-right', 'border-bottom', 'border-left'] as const;

/** True when a color, or anything that is no plain color, would be seen. */
const shows = (paint: string): boolean => paint !== 'none' && (toRgba(paint)?.a ?? 1) > 0;

/** True when a frame draws something itself, so that its empty room can be told apart from the slide. */
function drawsFrame(style: StyleMap): boolean {
  if (style.background && shows(style.background)) return true;
  if (style['box-shadow'] && style['box-shadow'] !== 'none') return true;
  return BORDERS.some((side) => {
    const border = style[side] ? parseBorder(style[side], Infinity) : null;
    return Boolean(border?.ok && border.value.width > 0 && border.value.style !== 'none' && shows(border.value.color));
  });
}

/** The empty room on each side of a picture shown whole, as far as the frame can do without it. */
function spareRoom(slide: Slide, path: NodePath, image: Size, inner: Size, outer: Size): Size {
  const none = { w: 0, h: 0 };
  const node = nodeAt(slide, path);
  if (node?.kind !== 'image' || node.video || node.outline || drawsFrame(node.style) || !handleState(slide, path)) return none;
  const set = isPinned(node) ? pinnedRectOf(node) : { w: readPx(node.style.width) ?? NaN, h: readPx(node.style.height) ?? NaN };
  if (!set || !(Math.abs(set.w - outer.w) < 1 && Math.abs(set.h - outer.h) < 1)) return none;
  const styles = [slide.style, ...path.map((_, depth) => nodeAt(slide, path.slice(0, depth + 1))?.style ?? {})];
  if (styles.some((style) => style['align-items'] === 'baseline' || style['align-self'] === 'baseline')) return none;

  const scale = Math.min(inner.w / image.w, inner.h / image.h);
  const margin = marginEdges(node.style.margin);
  // In a flow the margins take over the room; one that is no length has none to give.
  const spare = (frame: number, drawn: number, sides: string[]): number =>
    frame - drawn >= LEAST_SPARE && (isPinned(node) || sides.every((side) => readPx(side) !== undefined)) ? round2((frame - drawn) / 2) : 0;
  return {
    w: spare(inner.w, image.w * scale, [margin.left, margin.right]),
    h: spare(inner.h, image.h * scale, [margin.top, margin.bottom]),
  };
}

/** Starts a crop of the picture at `path`: `inner` is its frame inside the border, `outer` with it. */
export function cropStart(slide: Slide, path: NodePath, image: Size, inner: Size, outer: Size): CropStart {
  const node = nodeAt(slide, path);
  const window = { x: 0, y: 0, ...inner };
  if (node?.kind !== 'image') return { natural: image, start: { window, crop: CENTER } };
  const fit = node.style['object-fit'];
  if (fit === 'fill' && canCropPicture(node) && (!node.crop || node.crop.down !== undefined)) {
    const { zoom, down = zoom, x, y } = node.crop ?? CENTER;
    return { stretched: true, natural: { w: inner.w * zoom, h: inner.h * down }, start: { window, crop: { zoom: Math.min(zoom, down), x, y } } };
  }
  if (fit !== 'contain') return { natural: image, start: { window, crop: node.crop ?? CENTER } };
  const spare = spareRoom(slide, path, image, inner, outer);
  const start = { window: { x: 0, y: 0, w: inner.w - 2 * spare.w, h: inner.h - 2 * spare.h }, crop: CENTER };
  return { natural: image, start, ...(spare.w || spare.h ? { spare } : {}) };
}
