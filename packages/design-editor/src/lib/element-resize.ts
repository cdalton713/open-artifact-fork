/**
 * Resizing elements of an artboard by their handles: what is measured when a
 * drag starts, and the styles each step of it writes.
 */

import { attributeValue, type HtmlElement, type TemplateModel } from '@openartifactsai/dc';
import type { Rect } from '@openartifactsai/design-core';

import { dragKeepsRatio, elementRatio, KEEP_RATIO_ATTRIBUTE, parseKeepRatio, ratioLocked } from './keep-ratio.ts';
import { placedPx } from './placed-px.ts';
import { handleSides, scaledStart, scalingFor, unionOf, type FactorRange, type Handle } from './resize-rect.ts';

/** The smallest side a drag leaves an element with, in px. */
const MIN_SIDE = 8;

export interface Offset {
  side: 'left' | 'top' | 'right' | 'bottom';
  /** Its value when the drag starts, in px. */
  at: number;
  /** How far the element shifts itself back per px it grows (`translate(-50%)`). */
  share: number;
}

export interface ElementBox {
  /** As drawn, in artboard px. */
  rect: Rect;
  /** The border box in the element's own px. */
  size: [number, number];
  /** Drawn px per own px: ancestors may scale the element. */
  scale: number;
  /** Padding and border, per axis. */
  edges: [number, number];
  /** What of `edges` the CSS width and height leave out. */
  inset: [number, number];
  /** `null` on an axis whose placement a resize leaves alone. */
  offsets: { x: Offset | null; y: Offset | null };
  /** Per axis, whether a `{{…}}` value places it. */
  bound: [boolean, boolean];
  /** Whether a `{{…}}` value sets the width, the height. */
  held: [boolean, boolean];
  movable: boolean;
  resizable: boolean;
  /** Placed about a centre by a percentage or `auto` margins. */
  centred: boolean;
  locked: boolean;
  /** `data-keep-ratio` asks for the lock by name. */
  chosen: boolean;
  media: boolean;
  shrinks: boolean;
  /** Rotated or scaled by its own style. */
  turned: boolean;
}

const none = (value: string | undefined) => !value || value === 'none';

/** The uniform scale one element's own transforms add, `null` when they turn, skew, flip or stretch. */
function ownScale(computed: Readonly<Record<string, string>>): number | null {
  let factor = 1;
  if (!none(computed.rotate) && parseFloat(computed.rotate!) !== 0) return null;
  if (!none(computed.scale)) {
    const [x = 1, y = x] = computed.scale!.trim().split(/\s+/).map(Number);
    if (!(x > 0) || Math.abs(x - y) > 1e-6) return null;
    factor *= x;
  }
  if (!none(computed.transform)) {
    const matrix = /^matrix\(([^)]*)\)$/.exec(computed.transform!.trim());
    if (!matrix) return null;
    const [a = 0, b = 0, c = 0, d = 0] = matrix[1]!.split(',').map(Number);
    if (!(a > 0) || Math.abs(a - d) > 1e-6 || Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) return null;
    factor *= a;
  }
  return factor;
}

/** How much larger than its CSS size the ancestors draw an element; `null` when they do more than scale evenly. */
export function uniformScale(ancestors: readonly Readonly<Record<string, string>>[]): number | null {
  let factor = 1;
  for (const computed of ancestors) {
    const own = ownScale(computed);
    if (own === null) return null;
    factor *= own;
  }
  return factor;
}

const REPLACED = new Set(['img', 'video', 'canvas', 'iframe', 'svg', 'input', 'textarea', 'select', 'button', 'object', 'embed']);

export interface ElementSubject {
  model: TemplateModel;
  element: HtmlElement;
  inline: Readonly<Record<string, string>>;
  computed: Readonly<Record<string, string>>;
  /** As drawn, in artboard px. */
  rect: Rect;
  parentDisplay: string;
  parentDirection?: string;
  /** {@link uniformScale} of its ancestors. */
  scale: number;
}

const pixels = (value: string | undefined) => Math.max(0, parseFloat(value ?? '') || 0);

/** True when the inline style shifts the element back by half its own size on an axis. */
function halfBack(inline: Readonly<Record<string, string>>, axis: 'x' | 'y'): boolean {
  const [x = '', y = ''] = (inline.translate ?? '').trim().split(/\s+/);
  if ((axis === 'x' ? x : y) === '-50%') return true;
  const transform = inline.transform ?? '';
  const both = /translate(?:3d)?\(\s*([^,)]+)(?:,\s*([^,)]+))?/.exec(transform);
  if (both && (axis === 'x' ? both[1] : both[2])?.trim() === '-50%') return true;
  return new RegExp(`translate${axis.toUpperCase()}\\(\\s*-50%`).test(transform);
}

export function elementBox({ model, element, inline, computed, rect, parentDisplay, parentDirection, scale }: ElementSubject): ElementBox {
  const edgesOn = (sides: [string, string]) => sides.reduce((sum, side) => sum + pixels(computed[`padding-${side}`]) + pixels(computed[`border-${side}-width`]), 0);
  const edges: [number, number] = [edgesOn(['left', 'right']), edgesOn(['top', 'bottom'])];
  const position = inline.position ?? computed.position ?? '';
  const movable = position === 'absolute' || position === 'fixed';
  const media = element.tag === 'img' || element.tag === 'video';

  let centred = false;
  const offset = (axis: 'x' | 'y'): Offset | null => {
    if (!movable) return null;
    const [near, far] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
    const margins = [inline[`margin-${near}`], inline[`margin-${far}`], inline.margin];
    const auto = margins.some((value) => value?.split(/\s+/).includes('auto'));
    const side = inline[far] && !inline[near] ? far : near;
    if (auto || inline[side]?.includes('%')) centred = true;
    if (auto) return null;
    return { side, at: placedPx(inline[side], computed[side]), share: halfBack(inline, axis) ? 0.5 : 0 };
  };
  const offsets = { x: offset('x'), y: offset('y') };

  const filled = (...properties: string[]) => properties.some((property) => inline[property]?.includes('{{'));

  const ratio = elementRatio({ model, element, inline, computed, parentDisplay, parentDirection: parentDirection ?? '' });
  const chosen = parseKeepRatio(attributeValue(element, KEEP_RATIO_ATTRIBUTE)) === true;
  const size: [number, number] = [rect.w / scale, rect.h / scale];
  let inSvg = false;
  for (let up = element.parent; up && up.tag !== 'foreignobject'; up = up.parent) inSvg ||= up.tag === 'svg';
  return {
    rect,
    size,
    scale,
    edges,
    inset: computed['box-sizing'] === 'border-box' ? [0, 0] : edges,
    offsets,
    bound: [filled('left', 'right', 'inset'), filled('top', 'bottom', 'inset')],
    held: [filled('width'), filled('height')],
    movable,
    resizable: !inSvg && (computed.display !== 'inline' || REPLACED.has(element.tag)),
    centred,
    locked: media || (ratio ? ratioLocked(ratio.chosen, ratio.round, ...size) : chosen),
    chosen,
    media,
    shrinks: ratio?.shrinks ?? false,
    turned: ownScale(computed) !== 1,
  };
}

/** True when several elements can only be resized with their proportions kept. */
export function elementsKeepRatio(boxes: readonly ElementBox[]): boolean {
  const sized = boxes.filter((box) => box.resizable);
  return sized.some((box) => box.turned) || boxes.some((box) => box.chosen) || (sized.length > 0 && sized.every((box) => box.locked));
}

export interface DragModifiers {
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

function factorRange(boxes: readonly ElementBox[]): FactorRange {
  const lowest = (axis: 0 | 1) =>
    Math.max(0.01, ...boxes.filter((box) => box.resizable && box.size[axis] > 0).map((box) => Math.max(box.edges[axis], Math.min(box.size[axis], MIN_SIDE)) / box.size[axis]));
  return { x: [lowest(0), Infinity], y: [lowest(1), Infinity] };
}

/** Whether this drag holds the proportions. */
export function elementsDragKeeps(boxes: readonly ElementBox[], handle: Handle, keys: DragModifiers): boolean {
  const sides = handleSides(handle);
  const corner = sides.x !== 0 && sides.y !== 0;
  if (boxes.length !== 1) return elementsKeepRatio(boxes) || (corner && keys.shift);
  const only = boxes[0]!;
  if (corner) return dragKeepsRatio(only.locked, keys);
  // An image dragged by one edge is cropped to the new shape rather than scaled. A side that a value fills in stays.
  return only.locked && !only.media && !only.held[sides.x !== 0 ? 1 : 0] && dragKeepsRatio(true, keys);
}

const px = (value: number) => `${Math.round(value * 100) / 100}px`;

/**
 * The styles a drag of `handle` by `dx`, `dy` (artboard px, from where it
 * started) gives each element. Only what differs from the start is listed.
 */
export function resizeElements(boxes: readonly ElementBox[], handle: Handle, dx: number, dy: number, keys: DragModifiers): Record<string, string>[] {
  const only = boxes.length === 1 ? boxes[0]! : null;
  const keep = elementsDragKeeps(boxes, handle, keys);
  const center = keys.alt && (!only || (only.movable && !only.centred));
  const dragged = handleSides(handle);
  const scaling = scalingFor(unionOf(boxes.map((box) => box.rect)), handle, dx, dy, { keep, center, range: factorRange(boxes) });

  return boxes.map((box) => {
    const patch: Record<string, string> = {};
    const along = (axis: 0 | 1) => {
      const [name, placement] = axis === 0 ? (['width', box.offsets.x] as const) : (['height', box.offsets.y] as const);
      const factor = axis === 0 ? scaling.fx : scaling.fy;
      const anchor = axis === 0 ? scaling.ax : scaling.ay;
      const start = axis === 0 ? box.rect.x : box.rect.y;
      const drawn = axis === 0 ? box.rect.w : box.rect.h;
      const size = box.size[axis];
      let next = size;
      if (box.resizable) {
        const written = Math.round(size * factor - box.inset[axis]);
        if (written !== Math.round(size - box.inset[axis])) {
          patch[name] = `${written}px`;
          next = written + box.inset[axis];
        }
      }
      const grown = next - size;
      // A turned element scales about its centre; its drawn box is only its bounds.
      const shift = box.turned
        ? ((start + drawn / 2 - anchor) * (factor - 1)) / box.scale - grown / 2
        : (scaledStart(start, drawn, next * box.scale, anchor, factor) - start) / box.scale;
      if (!placement) return;
      // Across the drag, a place that a value fills in is left to it.
      if (only?.bound[axis] && (axis === 0 ? dragged.x : dragged.y) === 0) return;
      const moved = shift + placement.share * grown;
      const far = placement.side === 'right' || placement.side === 'bottom';
      const change = far ? -(moved + grown) : moved;
      if (Math.abs(change) >= 0.005) patch[placement.side] = px(placement.at + change);
    };
    along(0);
    along(1);
    if (keep && box.locked && box.shrinks && (patch.width !== undefined || patch.height !== undefined)) patch['flex-shrink'] = '0';
    return patch;
  });
}
