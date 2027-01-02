/**
 * How copied elements are sized for the box they take over ("Paste to
 * replace"): a picture fills a box that has a face, words keep their size and
 * take the box's width, the rest scales as one to fit and is centered.
 */

import {
  connectorBounds,
  coverRadius,
  coveringPicture,
  holdsMedia,
  isTextual,
  nodeAt,
  parseTransform,
  stretchConnector,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  TEXT_DEFAULTS,
  translateConnector,
  type NodePath,
  type Rect,
  type Slide,
  type SlideNode,
  type StandIn,
} from '@openartifactsai/slides-core';
import { measuredKey, needsMeasure, scaleLimits, scaleNode, type Measured } from './scale.ts';

/** The size an element had where it was copied, for what its style leaves to its content. */
export interface CopiedSize {
  w: number;
  h: number;
}

/** What an icon draws at when it has no size of its own. */
const ICON_SIDE = 64;

function px(value: string | undefined): number | undefined {
  if (value === '0') return 0;
  const read = /^(-?[\d.]+)px$/.exec(value ?? '');
  return read ? Number(read[1]) : undefined;
}

/** The box a copy brings along. A side it leaves to its content is undefined. */
function ownBox(node: SlideNode, size: CopiedSize | undefined): { x: number; y: number; w?: number; h?: number } {
  const line = node.kind === 'connector' ? connectorBounds(node) : null;
  if (line) return line;
  const { style } = node;
  const fallback = node.kind === 'icon' ? ICON_SIDE : undefined;
  const w = px(style.width) ?? size?.w ?? fallback;
  const h = px(style.height) ?? size?.h ?? fallback;
  const transform = parseTransform(style.transform ?? 'none');
  const { translateX, translateY } = transform.ok ? transform.value : {};
  const moved = (by: number | '-50%' | undefined, length = 0): number => (by === '-50%' ? -length / 2 : by ?? 0);
  const start = (near: string | undefined, far: string | undefined, length: number, room: number): number => {
    const tail = px(far);
    return px(near) ?? (tail === undefined ? 0 : room - tail - length);
  };
  return {
    x: start(style.left, style.right, w ?? 0, SLIDE_WIDTH) + moved(translateX, w),
    y: start(style.top, style.bottom, h ?? 0, SLIDE_HEIGHT) + moved(translateY, h),
    ...(w === undefined ? {} : { w }),
    ...(h === undefined ? {} : { h }),
  };
}

/** Sizes a copy never wrote down, as it would be drawn: it is not on a stage to be measured. */
function unwrittenSizes(node: SlideNode, path: NodePath): Map<string, Measured> {
  const sizes = new Map<string, Measured>();
  const visit = (at: SlideNode, key: NodePath, inherited: number | undefined): void => {
    const own = px(at.style['font-size']) ?? inherited;
    const needs = needsMeasure(at);
    if (needs.font) sizes.set(measuredKey(key), { fontSize: own ?? TEXT_DEFAULTS[at.kind === 'text' ? at.tag : 'p'].fontSize });
    if (needs.size && at.kind === 'icon') sizes.set(measuredKey(key), { w: ICON_SIDE, h: ICON_SIDE });
    if (at.kind === 'box') at.children.forEach((child, i) => visit(child, [...key, i], own));
  };
  visit(node, path, undefined);
  return sizes;
}

function hasWords(node: SlideNode): boolean {
  if (node.kind === 'box') return node.children.some(hasWords);
  return isTextual(node) || node.kind === 'table' || (node.kind === 'shape' && node.label !== undefined);
}

/** Charts, embeds and live cards lay themselves out in whatever box they get. */
function fillsAnyBox(node: SlideNode): boolean {
  return node.kind === 'chart' || node.kind === 'embed' || (node.kind === 'box' && Boolean(node.artifact?.live || node.artifact?.call));
}

/**
 * The copies as they go into `box`, the box of `old`. `sizes` are what they
 * measured where they were copied. Empty when nothing has a size to fit.
 */
export function fitInto(slide: Slide, copies: readonly SlideNode[], sizes: readonly (CopiedSize | undefined)[], old: SlideNode, box: Rect): StandIn[] {
  const boxes = copies.map((node, i) => ownBox(node, sizes[i]));
  const only = copies.length === 1 ? copies[0]! : null;
  if (only) {
    const radius = only.kind === 'image' && holdsMedia(only) ? coverRadius(old, box) : null;
    if (only.kind === 'image' && radius !== null) return [{ node: coveringPicture(only, radius), rect: box }];
    if (fillsAnyBox(only)) return [{ node: only, rect: box }];
    const { w, h } = boxes[0]!;
    if (only.kind !== 'connector' && (isTextual(only) || only.kind === 'table' || w === undefined || !h)) return [{ node: only, rect: { x: box.x, y: box.y, w: box.w } }];
  }

  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const outer: Rect = {
    x: left,
    y: top,
    w: Math.max(...boxes.map((b) => b.x + (b.w ?? 0))) - left,
    h: Math.max(...boxes.map((b) => b.y + (b.h ?? 0))) - top,
  };
  if (!outer.w && !outer.h) return [];

  const units = copies.map((node, i) => ({ path: [i], host: { x: 0, y: 0 }, rect: { ...boxes[i]!, w: boxes[i]!.w ?? 0, h: boxes[i]!.h ?? 0 }, measured: unwrittenSizes(node, [i]) }));
  const limits = scaleLimits({ ...slide, children: [...copies] }, { units, box: outer }, nodeAt);
  const factor = Math.max(limits.min, Math.min(copies.some(hasWords) ? 1 : limits.max, box.w / outer.w, box.h / outer.h));
  const origin = { x: box.x + (box.w - outer.w * factor) / 2, y: only && !outer.h ? box.y : box.y + (box.h - outer.h * factor) / 2 };

  return copies.map((copy, i): StandIn => {
    const own = boxes[i]!;
    const side = (length: number | undefined, written: string | undefined): number | undefined =>
      length === undefined || (written === undefined && isTextual(copy)) ? undefined : length * factor;
    const rect: StandIn['rect'] = {
      x: origin.x + (own.x - left) * factor,
      y: origin.y + (own.y - top) * factor,
      w: side(own.w, copy.style.width),
      h: side(own.h, copy.style.height),
    };
    if (copy.kind === 'connector' && copy.points) {
      const inPx = translateConnector(copy, -left, -top, undefined, undefined, true);
      const sized = scaleNode(stretchConnector(inPx, SLIDE_WIDTH, SLIDE_HEIGHT, factor, factor), factor, [i], new Map(), true);
      return { node: sized.kind === 'connector' ? translateConnector(sized, origin.x, origin.y, undefined, undefined, true) : sized, rect };
    }
    return { node: factor === 1 ? copy : scaleNode(copy, factor, [i], units[i]!.measured, true), rect };
  });
}
