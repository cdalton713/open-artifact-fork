/** Fonts the deck names that are installed on the author's computer only, and what text set in them turns into without them. */

import { familyList, isTextual, nodeAt, textSubject, type DeckFace, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { changeNodeStacks, changeSlideStacks, nodeStacks, stackAbove, type StackChange } from './font-use.ts';
import { faceNamed, firstFamily, type Generic } from './fonts.ts';

/** True when the deck holds a copy with every letter of the font. */
export const hasWholeCopy = (face: DeckFace): boolean => (face.installed ?? []).some((copy) => copy.letters === undefined);

/** True for a font of the deck that only people who have it installed see. */
export const lacksCopies = (faces: Readonly<Record<string, DeckFace>>, family: string): boolean => faceNamed(faces, family)?.installed?.length === 0;

/** The fonts of the deck, in lower case, that are not `installed` here and that no file stands in for. */
export function missingFamilies(faces: Readonly<Record<string, DeckFace>>, installed: (family: string) => boolean): Set<string> {
  return new Set(Object.values(faces).filter((face) => face.installed && !hasWholeCopy(face) && !installed(face.family)).map((face) => face.family.toLowerCase()));
}

/* -------------------------------------------------------------------------- */
/* Text set in them                                                            */
/* -------------------------------------------------------------------------- */

/** A missing font, and the kind of letters its text is drawn with meanwhile. */
export interface MissingFont {
  family: string;
  generic: Generic;
}

const KINDS: readonly Generic[] = ['serif', 'sans-serif', 'monospace'];

function drawnWith(stack: string): Generic {
  const names = familyList(stack).map((name) => name.toLowerCase());
  return KINDS.find((kind) => kind === names.at(-1)) ?? 'sans-serif';
}

/** The missing font a stack asks for first. */
function missingFirst(stack: string | undefined, missing: ReadonlySet<string>): MissingFont | null {
  const family = firstFamily(stack);
  return stack && family && missing.has(family.toLowerCase()) ? { family, generic: drawnWith(stack) } : null;
}

/** Whether an element's own words take over the font around it. */
const takesFont = (node: SlideNode): boolean => isTextual(node) || node.kind === 'table';

/**
 * The first missing font the words of the element at `path` are set in: its
 * own or the one around it, then those of single words, levels and cells. A
 * table counts whole, whichever cell is meant.
 */
export function missingAt(slide: Slide, path: NodePath, missing: ReadonlySet<string>): MissingFont | null {
  const node = missing.size ? nodeAt(slide, path) : undefined;
  if (!node || node.kind === 'box') return null;
  const words = textSubject(node);
  const around = takesFont(words) ? (words.style['font-family'] ?? stackAbove(slide, path)) : undefined;
  for (const stack of [around, ...nodeStacks(node)]) {
    const found = missingFirst(stack, missing);
    if (found) return found;
  }
  return null;
}

const drawable =
  (missing: ReadonlySet<string>): StackChange =>
  (stack) =>
    missingFirst(stack, missing)?.generic ?? stack;

/**
 * An element about to be added where text is set in `around`, with the kind of
 * letters in place of every missing font. The same element when none is.
 */
export function withoutMissing<T extends SlideNode>(node: T, around: string | undefined, missing: ReadonlySet<string>): T {
  if (!missing.size) return node;
  const next = changeNodeStacks(node, drawable(missing));
  const inherited = next.style['font-family'] ? null : missingFirst(around, missing);
  if (!inherited) return next;
  if (takesFont(next) || next.kind === 'box') return { ...next, style: { ...next.style, 'font-family': inherited.generic } };
  return next.kind === 'shape' && next.label && !next.label.style['font-family'] ? { ...next, label: { ...next.label, style: { ...next.label.style, 'font-family': inherited.generic } } } : next;
}

/** A slide about to be added, with the kind of letters in place of every missing font. */
export const slideWithoutMissing = (slide: Slide, missing: ReadonlySet<string>): Slide => (missing.size ? changeSlideStacks(slide, drawable(missing)) : slide);
