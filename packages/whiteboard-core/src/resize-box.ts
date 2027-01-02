/**
 * The box a resize drag makes: how far the dragged handle went and the keys
 * held turn into the selection's new box. What stays the same for the whole
 * drag is settled once ({@link planResize}); each step then only needs the
 * distance and the keys ({@link resizedBox}).
 */

import { type Box } from './geometry.ts';
import { selectionKeepsRatio, keepsRatio } from './keep-ratio.ts';
import { ARTIFACT_FRAME_RANGE } from './links.ts';
import { MAX_ELEMENT_SIZE, elementTurn, isElementLocked, type BoardElement, type NoteElement, type TextElement } from './schema.ts';
import { MIN_DRAG_TEXT_WIDTH, shrinkingSoloContainer, supportsResize, type ResizeDrag, type ResizeEdge } from './selection.ts';
import { resizeRectFromEdges, resizeRectKeepingAspect, resizeRotatedRect, type SizeLimit } from './snapping.ts';
import { minResizeSizeForText, smallestTextScale } from './text/fit.ts';

/** The keys held at a step of a resize (`command`: ⌘ or Ctrl). */
export interface ResizeKeys {
  shift: boolean;
  alt: boolean;
  command: boolean;
}

/** When a resize keeps its proportions: always, unless ⌘/Ctrl is held, while Shift is held, or never. */
export type ResizeProportion = 'always' | 'unlessCommand' | 'withShift' | 'never';

/** What a resize drag starts from and may reach. */
export interface ResizePlan {
  start: Box;
  /** Degrees the box is turned. */
  turn: number;
  edge: ResizeEdge;
  proportion: ResizeProportion;
  /** Whether Alt resizes about the middle. */
  altCenters: boolean;
  /** The smallest and largest box when the sides move on their own. */
  least: SizeLimit;
  most: SizeLimit;
  /** The smallest scale in proportion. */
  leastScale: number;
  /** A box resized about its middle, held at the least size its words need. */
  roomForWords?: (size: SizeLimit) => SizeLimit;
  /** A lone note or text: how tall its words are in a box `width` wide, and how tall it is however few they are. */
  words?: { height(width: number): number; atLeast: number };
}

/** What {@link planResize} cannot tell from the drag. */
export interface ResizeContext {
  /** Degrees the resized box is turned. */
  turn: number;
  /** Whether more than one item is selected (arrows and locked items too). */
  several: boolean;
  /** The height the words of a lone note or text take at a width. */
  wordsHeight(element: NoteElement | TextElement, width: number): number;
}

/**
 * Whether items only ever scale: with a picture among them, all stickers,
 * or, when `several` items are selected, with a turned one or shapes that
 * keep their ratio. They have no handles on their sides (a picture alone does).
 */
export function resizesInProportion(elements: readonly BoardElement[], several: boolean): boolean {
  if (elements.some((element) => element.type === 'image' || (several && elementTurn(element) !== 0))) return true;
  const resized = elements.filter((element) => supportsResize(element) && !isElementLocked(element));
  if (resized.length === 0) return false;
  return resized.every((element) => element.type === 'sticker') || (several && selectionKeepsRatio(resized));
}

/** Whether a resize step keeps its proportions with these keys held. */
export function keepsProportion(proportion: ResizeProportion, keys: ResizeKeys): boolean {
  switch (proportion) {
    case 'always':
      return true;
    case 'unlessCommand':
      return keys.shift || !keys.command;
    case 'withShift':
      return keys.shift;
    case 'never':
      return false;
  }
}

/** Settles what a resize drag may do before its first step. */
export function planResize(drag: ResizeDrag, context: ResizeContext): ResizePlan {
  const { start, edge, members } = drag;
  const { turn, several } = context;
  const resized = drag.before.elements.filter((element) => members.has(element.id));
  const lone = resized.length === 1 ? resized[0] : undefined;
  const tight = shrinkingSoloContainer(drag);
  const together = resizesInProportion(resized, several);
  const locked = several && selectionKeepsRatio(resized.filter(supportsResize));
  const floor = lone?.type === 'link' ? ARTIFACT_FRAME_RANGE.min : MIN_DRAG_TEXT_WIDTH;
  const least: SizeLimit = {
    w: tight?.right ? start.w : Math.min(floor, start.w),
    h: tight?.bottom ? start.h : Math.min(floor, start.h),
  };
  return {
    start,
    turn,
    edge,
    proportion: together ? 'always' : proportionAlone(lone, edge, several),
    altCenters: tight === undefined && lone?.type !== 'note' && lone?.type !== 'text' && lone?.type !== 'table',
    least,
    most: { w: MAX_ELEMENT_SIZE, h: lone?.type === 'table' ? Math.max(MAX_ELEMENT_SIZE, start.h) : MAX_ELEMENT_SIZE },
    leastScale: tight?.right || tight?.bottom ? 1 : Math.max(smallestScale(start, floor, lone?.type === 'image'), textScale(drag, locked)),
    ...(lone?.type === 'shape' ? { roomForWords: (size) => minResizeSizeForText(lone, start, size.w, size.h) } : {}),
    ...(lone?.type === 'note' ? { words: { height: (width) => context.wordsHeight(lone, minResizeSizeForText(lone, start, width, 0).w), atLeast: lone.h } } : {}),
    ...(lone?.type === 'text' ? { words: { height: (width) => context.wordsHeight(lone, Math.round(width)), atLeast: 0 } } : {}),
  };
}

/** When a resize that is not held in proportion by what is selected keeps its proportions. */
function proportionAlone(lone: BoardElement | undefined, edge: ResizeEdge, several: boolean): ResizeProportion {
  if (lone === undefined) return 'withShift';
  if (lone.type === 'shape') return !several && keepsRatio(lone) ? 'unlessCommand' : 'withShift';
  // A side only stretches what is not a shape, and a note's words set how tall it is.
  return lone.type === 'note' || edge.x === null || edge.y === null ? 'never' : 'withShift';
}

/** The smallest scale that keeps both sides at least `floor` long; a box thinner than that shrinks until neither is, a picture not at all. */
function smallestScale(start: Box, floor: number, picture: boolean): number {
  if (Math.min(start.w, start.h) >= floor) return floor / Math.min(start.w, start.h);
  return picture ? 1 : Math.min(1, floor / Math.max(start.w, start.h));
}

/** The smallest scale that keeps the words of a lone shape, or of each shape locked among others, inside it. */
function textScale(drag: ResizeDrag, locked: boolean): number {
  return drag.before.elements.reduce((most, element) => {
    const box = drag.members.get(element.id);
    if (box === undefined || element.type !== 'shape' || !(drag.members.size === 1 || (locked && keepsRatio(element)))) return most;
    return Math.max(most, smallestTextScale(element, box));
  }, 0);
}

/** The box after the dragged edges went `dx, dy` with `keys` held. */
export function resizedBox(plan: ResizePlan, dx: number, dy: number, keys: ResizeKeys): Box {
  const scaled = keepsProportion(plan.proportion, keys);
  if (!keys.alt || !plan.altCenters) return scaled ? scaledBox(plan, dx, dy) : stretchedBox(plan, dx, dy);
  // The far side moves as much the other way.
  const size = scaled ? scaledBox(plan, 2 * dx, 2 * dy) : stretchedBox(plan, 2 * dx, 2 * dy);
  return aroundMiddle(plan.start, scaled ? size : (plan.roomForWords?.(size) ?? size));
}

/** A box of `size` with the middle of `box`. */
function aroundMiddle(box: Box, { w, h }: SizeLimit): Box {
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** Both sides grow alike; dragged by one side, the box grows both ways along the other. */
function scaledBox(plan: ResizePlan, dx: number, dy: number): Box {
  const { start, turn, edge, leastScale, most } = plan;
  const least = { w: start.w * leastScale, h: start.h * leastScale };
  if (turn !== 0) return resizeRotatedRect(start, turn, edge, dx, dy, least, most, true);
  const box = resizeRectKeepingAspect(start, edge, edge.x === null ? 0 : dx, edge.y === null ? 0 : dy, least, most);
  const middle = aroundMiddle(start, box);
  return { ...box, ...(edge.x === null ? { x: middle.x } : {}), ...(edge.y === null ? { y: middle.y } : {}) };
}

/** Each dragged side goes its own way; a lone note stays as tall as its words. */
function stretchedBox(plan: ResizePlan, dx: number, dy: number): Box {
  const { start, turn, edge, least, most, words } = plan;
  const stretch = (floor: SizeLimit): Box => (turn !== 0 ? resizeRotatedRect(start, turn, edge, dx, dy, floor, most) : resizeRectFromEdges(start, edge, dx, dy, floor, most));
  const box = stretch(least);
  if (words === undefined) return box;
  // Turned, the box is placed by the height it will show.
  if (edge.y === null) return turn === 0 ? box : { ...box, h: Math.max(words.atLeast, words.height(box.w)) };
  const tall = Math.min(most.h, words.height(box.w));
  return box.h >= tall ? box : stretch({ ...least, h: Math.max(least.h, tall) });
}
