/**
 * Boxes that repeat from slide to slide (a logo, a footer): telling whether
 * two look the same, making one like another, changing the matching ones on
 * every other slide, or none when one of the slides cannot take it, and
 * carrying the footers over to a new slide.
 */

import {
  countSlideCells,
  countSlideEmbeds,
  isGenerated,
  isPinned,
  LIMITS,
  nodeAt,
  pinnedRectOf,
  pinnedSpan,
  restsOffSlide,
  SLIDE_HEIGHT,
  slideBodyBytes,
  slideTooLarge,
  unlockedCopy,
  updateNodeAt,
  walkNodes,
  type NodePath,
  type Rect,
  type Slide,
  type SlideNode,
} from '@openartifactsai/slides-core';
import type { SlideEntry } from '../state/deck.ts';

/** `node` with `change` made to it and to everything in it. */
function changedThroughout(node: SlideNode, change: (part: SlideNode) => SlideNode): SlideNode {
  const next = change(node);
  return next.kind === 'box' ? { ...next, children: next.children.map((child) => changedThroughout(child, change)) } : next;
}

/** What a box looks like, apart from what each slide has for itself: its place in the file, locks and page numbers. */
export function boxLook(box: SlideNode): string {
  return JSON.stringify(
    changedThroughout(box, (part) => {
      const bare: SlideNode = { ...part, origin: undefined, locked: undefined };
      return isGenerated(part) && bare.kind === 'text' ? { ...bare, runs: [] } : bare;
    }),
  );
}

/** Whether the stylesheet writes a line in the box, such as its page number. */
const hasWrittenLine = (node: SlideNode): boolean => isGenerated(node) || (node.kind === 'box' && node.children.some(hasWrittenLine));

function sameParts(a: SlideNode, b: SlideNode): boolean {
  if (a.kind !== b.kind || isGenerated(a) !== isGenerated(b)) return false;
  if (a.kind !== 'box' || b.kind !== 'box') return true;
  const others = b.children;
  return a.children.length === others.length && a.children.every((child, i) => sameParts(child, others[i]!));
}

/** `box` made like `other`. Its places in the file, locks and page numbers stay its own. */
export function madeLike(box: SlideNode, other: SlideNode): SlideNode {
  if (sameParts(box, other)) return withOwn(other, box);
  if (box.kind !== other.kind || hasWrittenLine(box) || hasWrittenLine(other)) return box;
  const copy = changedThroughout(other, (part) => ({ ...part, origin: undefined, locked: undefined }));
  return { ...copy, origin: box.origin, locked: box.locked };
}

function withOwn(other: SlideNode, own: SlideNode): SlideNode {
  const next: SlideNode = { ...other, origin: own.origin, locked: own.locked };
  if (next.kind === 'box' && own.kind === 'box') return { ...next, children: next.children.map((child, i) => withOwn(child, own.children[i]!)) };
  return isGenerated(own) && next.kind === 'text' && own.kind === 'text' ? { ...next, runs: own.runs } : next;
}

function rectsClose(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) <= 12 && Math.abs(a.y - b.y) <= 12 && Math.abs(a.w - b.w) <= 24 && Math.abs(a.h - b.h) <= 24;
}

/** Finds a matching element on `slide` by id or kind + pinned box proximity. */
export function findMatchingOnSlide(slide: Slide, source: SlideNode): NodePath | null {
  const sourceRect = pinnedRectOf(source);
  let byId: NodePath | null = null;
  let byRect: NodePath | null = null;
  walkNodes(slide, (node, path) => {
    if (byId) return;
    if (source.id && node.id === source.id && node.kind === source.kind) {
      byId = path;
      return;
    }
    if (!byRect && node.kind === source.kind && sourceRect && rectsClose(sourceRect, pinnedRectOf(node))) {
      byRect = path;
    }
  });
  return byId ?? byRect;
}

/** `slide` with its box that matches `source` made like it; null when it has none or that box looks the same already. */
export function slideWithMatch(slide: Slide, source: SlideNode): Slide | null {
  const path = findMatchingOnSlide(slide, source);
  const box = path && nodeAt(slide, path);
  if (!path || !box) return null;
  const like = madeLike(box, source);
  const next: SlideNode = box.id ? { ...like, id: box.id } : like;
  return boxLook(next) === boxLook(box) ? null : updateNodeAt(slide, path, () => next);
}

/** How far from the slide's lower edge a box may start and still be a footer. */
const FOOT = 160;

/** A box's look without the ids in it, which differ from slide to slide. */
const lookOnly = (box: SlideNode): string => boxLook(changedThroughout(box, (part) => ({ ...part, id: undefined })));

/** Whether an element comes in, moves or goes while presenting. */
const isAnimated = (node: SlideNode): boolean => Boolean(node.buildIn || node.buildOut || (node.timing && node.timing !== 'none'));

/** Whether a box is as high as the slide leaves it, whatever it holds. */
const isStretched = ({ style }: SlideNode): boolean => style.top !== undefined && style.bottom !== undefined && style.height === undefined;

/**
 * Copies of the boxes at the foot of `slide` that another of the `slides` has too, same place, look and words, page
 * numbers aside. `drawn` is where the box at a path is drawn, for one whose style leaves its place open.
 */
export function repeatedFooters(slide: Slide, slides: readonly Slide[], drawn: (path: NodePath) => Rect | null = () => null): SlideNode[] {
  const elsewhere = new Set(slides.flatMap((other) => (other.id === slide.id ? [] : other.children.filter(isPinned).map(lookOnly))));
  return slide.children
    .filter((node, i) => {
      if (!isPinned(node) || isAnimated(node) || isStretched(node) || restsOffSlide(node)) return false;
      if (node.kind === 'connector' && (node.startTarget || node.endTarget)) return false;
      if (!elsewhere.has(lookOnly(node))) return false;
      const top = drawn([i])?.y ?? pinnedSpan(node.style, 'y', SLIDE_HEIGHT).start;
      return top !== undefined && top >= SLIDE_HEIGHT - FOOT;
    })
    .map((node) => unlockedCopy(node));
}

/** One slide of the deck; without `entry` while its file has not been read. */
export interface DeckPlace {
  id: string;
  entry?: Pick<SlideEntry, 'slide' | 'held' | 'conflict'>;
}

export type MatchUpdate = { slides: Record<string, Slide> } | { refused: 'unreadable' | 'full'; number: number };

/**
 * The slides other than `from` with their box that matches `source` made like
 * it. One slide that cannot take it, or whose content is not known, refuses
 * the whole change.
 */
export function updateMatches(deck: readonly DeckPlace[], from: string, source: SlideNode, isFull: (slide: Slide) => boolean): MatchUpdate {
  const slides: Record<string, Slide> = {};
  for (const [i, { id, entry }] of deck.entries()) {
    if (id === from) continue;
    const next = entry ? slideWithMatch(entry.slide, source) : null;
    const unknown = !entry || (Boolean(entry.held) && entry.slide.children.length === 0);
    if (unknown || (next && (entry.held || entry.conflict))) return { refused: 'unreadable', number: i + 1 };
    if (!next) continue;
    if (isFull(next)) return { refused: 'full', number: i + 1 };
    slides[id] = next;
  }
  return { slides };
}

/** Whether a slide is over a limit of its own. `text` is its file, `elements` the most elements it may have. */
export function isSlideFull(slide: Slide, text: string): boolean {
  let count = 0;
  walkNodes(slide, () => {
    count++;
  });
  return (
    count > LIMITS.elementsHard ||
    countSlideCells(slide) > LIMITS.slideCells ||
    countSlideEmbeds(slide) > LIMITS.embedsPerSlide ||
    slideTooLarge(text) !== undefined ||
    slideBodyBytes(text) > LIMITS.slideBodyBytes
  );
}
