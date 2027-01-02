/** Fonts that travel with copied slides and elements, taken on by the deck in the same undo step as the paste. */

import type { DeckFace, DeckIndex, Slide, SlideNode } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { facesLeftOut } from '../lib/font-words.ts';
import { familiesOf, nodeStacks, usedFamilies } from '../lib/font-use.ts';
import { GOOGLE_FONTS } from '../lib/fonts.ts';
import { copiedFaces, pastedFaces, readCopiedFaces, takeOnFaces } from '../lib/pasted-fonts.ts';
import { useDeck } from '../state/deck.ts';
import { useDesignSystems } from './design-systems.ts';
import { keepChosenFont } from './font-copies.ts';
import { isInstalledHere } from './installed-fonts.ts';
import { systemFace } from './theme/system-face.ts';

/** Time to read which fonts were left out, and what to do. */
const LEFT_OUT_MS = 12_000;

/** The families copied or pasted content is set in, in lower case. */
function familiesIn(content: readonly (Slide | SlideNode)[]): Set<string> {
  return new Set(content.flatMap((one) => [...('kind' in one ? familiesOf(nodeStacks(one)) : usedFamilies([one]))]));
}

/** The part of a clipboard payload that says which fonts the copied content needs; empty when it needs none. */
export function fontsToCopy(content: readonly (Slide | SlideNode)[]): { faces?: DeckFace[] } {
  const faces = copiedFaces(useDeck.getState().index.faces, familiesIn(content));
  return faces.length ? { faces } : {};
}

/** Each design system's font files, as faces. */
const systemFaces = (): DeckFace[] =>
  useDesignSystems.getState().systems.flatMap(({ namespace, look }) => [look.heading, look.body].flatMap((family) => (family ? (systemFace(family, namespace) ?? []) : [])));

/**
 * Reads pasted content with the fonts it brings: `compile` is given the
 * families it may keep. Fonts neither side has are gone from the text, the
 * second one of a pair too.
 */
export function withPastedFonts<T extends Slide | SlideNode>(copied: unknown, compile: (families: readonly string[]) => T[]): { content: T[]; faces: DeckFace[] } {
  const brought = readCopiedFaces(copied);
  const systems = systemFaces();
  const known = [...brought, ...systems, ...GOOGLE_FONTS].map((font) => font.family);
  const faces = pastedFaces(familiesIn(compile(known)), { faces: useDeck.getState().index.faces, systems, copied: brought, installedHere: isInstalledHere });
  return { content: compile(faces.map((face) => face.family)), faces };
}

/** The index of the deck once it carries the fonts of the pasted `added` slides; says which ones found no room. */
export function indexCarrying(faces: readonly DeckFace[] = [], added: Readonly<Record<string, Slide>>): DeckIndex {
  const { index, slides } = useDeck.getState();
  if (!faces.length) return index;
  const used = usedFamilies([...Object.entries(slides).flatMap(([id, entry]) => (added[id] ? [] : [entry.slide])), ...Object.values(added)]);
  const next = takeOnFaces(index.faces, faces, used);
  if (next.leftOut.length) toast.add({ title: facesLeftOut(next.leftOut), type: 'error', timeout: LEFT_OUT_MS });
  // An installed font is kept like one chosen in the menu, once the paste is in.
  queueMicrotask(() => faces.forEach((face) => face.installed && keepChosenFont(face.family)));
  return next.faces === index.faces ? index : { ...index, faces: next.faces };
}
