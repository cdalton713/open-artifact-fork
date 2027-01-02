import type { CanvasNote } from '@openartifactsai/design-core';
import { attributeValue, type HtmlElement, type TemplateModel } from '@openartifactsai/dc';
import { lineElement } from './line-element.ts';

/** The attribute an element keeps its Lock ratio choice in. */
export const KEEP_RATIO_ATTRIBUTE = 'data-keep-ratio';
/** A side never computes below this many pixels. */
const MIN_SIDE = 2;

type Pair = [width: number, height: number];
type Axis = 'width' | 'height';

const hundredths = (value: number): number => Math.round(value * 100) / 100;

export function parseKeepRatio(value: string | null | undefined): boolean | undefined {
  return value === '' || value === 'true' ? true : value === 'false' ? false : undefined;
}

/** Whether a corner radius value is large enough to make the corner a full curve. */
export function isFullyRound(radius: string | undefined): boolean {
  return !!radius && radius.trim().split(/[\s/]+/).every((part) => parseFloat(part) >= (part.endsWith('%') ? 50 : 256));
}

/** The choice, or without one: locked while the shape is a full circle. */
export function ratioLocked(chosen: boolean | undefined, round: boolean, width: number, height: number): boolean {
  return chosen ?? (round && Math.abs(width - height) < 0.5);
}

/** Whether a resize drag keeps the proportions: Shift always does; ⌘ or Ctrl frees a locked object. */
export function dragKeepsRatio(locked: boolean, keys: { shift: boolean; meta: boolean }): boolean {
  return keys.shift || (locked && !keys.meta);
}

/** Whether a canvas note offers Lock ratio at all. */
export const takesRatio = (note: Pick<CanvasNote, 'kind'>): boolean => note.kind === 'rect' || note.kind === 'oval';

export function shapeRatioLocked(note: Pick<CanvasNote, 'kind' | 'keepRatio' | 'css' | 'w' | 'h'>): boolean {
  if (!takesRatio(note)) return false;
  const round = note.kind === 'oval' || isFullyRound(note.css?.['border-radius']);
  return ratioLocked(note.keepRatio, round, note.w ?? 0, note.h ?? 0);
}

/** The largest side a shape's size fields take. */
export const MAX_SHAPE_SIDE = 8000;

/** A shape's new size from one typed side; a locked shape scales the other side with it. */
export function shapeSize(note: Pick<CanvasNote, 'kind' | 'keepRatio' | 'css' | 'w' | 'h'>, axis: 'w' | 'h', typed: number): { w?: number; h?: number } {
  const value = Math.min(MAX_SHAPE_SIDE, Math.max(1, Math.round(typed)));
  const { w = 0, h = 0 } = note;
  if (!shapeRatioLocked(note) || !(w > 0 && h > 0)) return { [axis]: value };
  const scale = Math.min(value / note[axis]!, MAX_SHAPE_SIDE / w, MAX_SHAPE_SIDE / h);
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** An element whose width and height can be locked together, as the panel reads it. */
export interface ElementRatio {
  chosen: boolean | undefined;
  round: boolean;
  /** The inline width and height, px. */
  size: Pair;
  /** Padding and border each side of the size leaves out. */
  edges: Pair;
  min: Pair;
  max: Pair;
  /** The side the flex parent lays out along. */
  main: Axis | undefined;
  /** A flex parent may squeeze it. */
  shrinks: boolean;
}

export interface RatioSubject {
  model: TemplateModel;
  element: HtmlElement;
  inline: Record<string, string>;
  computed: Record<string, string>;
  parentDisplay: string;
  parentDirection: string;
}

const pixels = (value: string | undefined, fallback: number): number => (value?.endsWith('px') ? parseFloat(value) : fallback);
const insideSvg = (element: HtmlElement): boolean => {
  for (let node = element.parent; node; node = node.parent) if (node.tag === 'svg') return true;
  return false;
};

/** The element's ratio state, or `null` when Lock ratio is not offered for it. */
export function elementRatio({ model, element, inline, computed, parentDisplay, parentDirection }: RatioSubject): ElementRatio | null {
  const written = [inline.width ?? '', inline.height ?? ''];
  if (!written.every((value) => /^[\d.]+px$/.test(value) && parseFloat(value) > 0)) return null;
  if (['img', 'video', 'table', 'hr', 'dc-import', 'x-import'].includes(element.tag)) return null;
  if (attributeValue(element, 'data-dc-group') !== undefined) return null;
  if (insideSvg(element) || lineElement(model, element)) return null;
  const inFlex = parentDisplay.includes('flex');
  if (inFlex && (parseFloat(computed['flex-grow'] ?? '') > 0 || (computed['flex-basis'] ?? 'auto') !== 'auto')) return null;
  const extra = (sides: [string, string]): number =>
    computed['box-sizing'] === 'border-box'
      ? 0
      : sides.flatMap((side) => [`padding-${side}`, `border-${side}-width`]).reduce((sum, name) => sum + Math.max(0, pixels(computed[name], 0)), 0);
  const flowing = inFlex && !['absolute', 'fixed'].includes(computed.position ?? '');
  return {
    chosen: parseKeepRatio(attributeValue(element, KEEP_RATIO_ATTRIBUTE)),
    round: ['top-left', 'top-right', 'bottom-right', 'bottom-left'].every((corner) => isFullyRound(computed[`border-${corner}-radius`])),
    size: [parseFloat(written[0]!), parseFloat(written[1]!)],
    edges: [extra(['left', 'right']), extra(['top', 'bottom'])],
    min: [pixels(computed['min-width'], 0), pixels(computed['min-height'], 0)],
    max: [pixels(computed['max-width'], Infinity), pixels(computed['max-height'], Infinity)],
    main: flowing ? (parentDirection?.startsWith('column') ? 'height' : 'width') : undefined,
    shrinks: flowing && computed['flex-shrink'] !== '0',
  };
}

/** What the last size edit started from and left, so a run of edits keeps one ratio. */
export interface RatioMemo {
  from: ElementRatio;
  left: Pick<ElementRatio, 'chosen' | 'round' | 'size'>;
}

export interface SizeWrite {
  patch: Record<string, string | null>;
  /** The new value of `data-keep-ratio`; `null` removes it, `undefined` leaves it. */
  keep?: 'false' | null;
  /** The outer length the typed side came to, whole px, when the ratio set it. */
  said?: number;
  memo: RatioMemo | null;
}

const IN_PX = /^(?:0|\d*\.?\d+px)$/;

/** What setting one side of an element writes; `null` when nothing would change. */
export function sizeWrite(ratio: ElementRatio, memo: RatioMemo | null, axis: Axis, value: string | null): SizeWrite | null {
  if (value === null || !IN_PX.test(value)) {
    const stretches = axis === ratio.main && ratioLocked(ratio.chosen, ratio.round, ...ratio.size);
    return { patch: { [axis]: value, ...(stretches ? { 'flex-shrink': null } : {}) }, memo: null };
  }
  const typed = parseFloat(value);
  const along = axis === 'width' ? 0 : 1;
  const across = 1 - along;
  const otherAxis: Axis = axis === 'width' ? 'height' : 'width';
  const kept = memo && memo.left.chosen === ratio.chosen && memo.left.round === ratio.round && memo.left.size.every((side, i) => Math.abs(side - ratio.size[i]!) < 1);
  const basis = kept ? memo.from : ratio;
  const leaving = (width: number, height: number, chosen: boolean | undefined): RatioMemo => ({ from: basis, left: { chosen, round: basis.round, size: [width, height] } });

  if (ratioLocked(basis.chosen, basis.round, ...basis.size)) {
    const edge = ratio.edges;
    const full: Pair = [basis.size[0] + edge[0], basis.size[1] + edge[1]];
    const floor = Math.max((edge[along] + Math.max(MIN_SIDE, ratio.min[along]!)) / full[along]!, (edge[across] + Math.max(MIN_SIDE, ratio.min[across]!)) / full[across]!);
    const wanted = Math.max(full[along]! * Math.min(1, floor), Math.min(typed, ratio.max[along]!) + edge[along]!);
    const scale = Math.min(wanted / full[along]!, (ratio.max[across]! + edge[across]!) / full[across]!);
    const main = scale === wanted / full[along]! ? wanted : hundredths(full[along]! * scale);
    const other = Math.max(1, hundredths(full[across]! * scale));
    const next: Pair = [0, 0];
    next[along] = hundredths(main - edge[along]!);
    next[across] = hundredths(other - edge[across]!);
    const same = [ratio, memo?.left ?? ratio].every((held) => held.size[0] === next[0] && held.size[1] === next[1]);
    if (same) return null;
    return {
      patch: { [axis]: `${next[along]}px`, [otherAxis]: `${next[across]}px`, ...(basis.shrinks ? { 'flex-shrink': '0' } : {}) },
      said: Math.round(main),
      memo: leaving(next[0], next[1], basis.chosen),
    };
  }
  const patch = { [axis]: value };
  if (basis.chosen !== undefined || !basis.round) return { patch, memo: null };
  // A circle following its default: a side that comes to match must not lock it unasked.
  const size: Pair = [...ratio.size];
  size[along] = typed;
  const chosen = ratioLocked(undefined, true, ...size) ? false : undefined;
  return { patch, keep: chosen === false ? 'false' : null, memo: leaving(size[0], size[1], chosen) };
}
