/** Fonts chosen in a menu or a dialog: put on what was picked, with the deck carrying them from the same undo step on. */

import { uiText } from '../i18n/locale.ts';
import { faceOrigin, nodeAt, samePath, type DeckFace, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { keyOf } from '../lib/font-options.ts';
import { FACE_LIMIT_SENTENCE } from '../lib/font-words.ts';
import { carryFaces, faceNamed } from '../lib/fonts.ts';
import { placeAt, placeHolds, putFont, replaceFont, type FontPlace, type PickedWords } from '../lib/font-put.ts';
import { changeInnerStacks, usedFamilies } from '../lib/font-use.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { usePickedLines } from '../state/started.ts';
import { useView } from '../state/view.ts';
import { canChange, editableEntry, SOME_SLIDES_HELD } from './commands.ts';
import { composing, flushTyping } from './typing.ts';

/** A font chosen: the stack to write ('' for the inherited one), and what the deck must carry for it. */
export interface FontPick {
  css: string;
  face?: DeckFace | null;
  /** Typefaces to carry besides, as far as there is room. */
  others?: readonly DeckFace[];
}

/** How that went: 'moved' when nothing there reads as it did, 'full' when the deck has no room for the font. */
export type PutResult = 'put' | 'moved' | 'full';

/** Puts a font where it was asked for. */
export type PutFont = (pick: FontPick) => PutResult;

/** What a font goes on: elements of the slide on stage, or whole slides. */
export interface FontTarget {
  paths: readonly NodePath[];
  slideIds?: readonly string[] | undefined;
  /** The words selected in the text being typed in, when not all of them are. */
  words?: readonly PickedWords[] | undefined;
}

/** `faces` with `face` in them; one that brings its files takes the place of whatever stood for the family. */
function carrying(faces: Record<string, DeckFace>, face: DeckFace, used: ReadonlySet<string>): Record<string, DeckFace> | null {
  const held = faceNamed(faces, face.family);
  if (!held || faceOrigin(face) !== 'files') return carryFaces(faces, [face], used);
  return { ...faces, [keyOf(faces, face.family)]: { ...face, family: held.family } };
}

/**
 * The deck's faces with those a pick needs carried too, once `changed` slides
 * are in. Says so when they do not all fit; null when the first does not.
 */
export function facesCarrying({ face, others = [] }: Pick<FontPick, 'face' | 'others'>, changed: Readonly<Record<string, Slide>> = {}): Record<string, DeckFace> | null {
  const { index, slides } = useDeck.getState();
  const wanted = [...(face ? [face] : []), ...others];
  const used = usedFamilies(Object.entries(slides).map(([id, entry]) => changed[id] ?? entry.slide));
  for (const one of wanted) used.add(one.family.toLowerCase());
  let faces = index.faces;
  for (const one of wanted) {
    const next = carrying(faces, one, used);
    if (!next) {
      toast.add({ title: FACE_LIMIT_SENTENCE });
      return one === face ? null : faces;
    }
    faces = next;
  }
  return faces;
}

/** True when the deck can take another font (possibly by dropping an unused one). */
export function hasFontRoom(): boolean {
  const { index, slides } = useDeck.getState();
  return carryFaces(index.faces, [{ family: '\u0000' }], usedFamilies(Object.values(slides).map((entry) => entry.slide))) !== null;
}

/**
 * Rewrites every slide that can be edited for a chosen font, with the
 * typefaces it needs carried from the same undo step on.
 */
export function putFontOnDeck(label: string, { face, others }: FontPick, rewrite: (slide: Slide) => Slide): PutResult {
  if (!canChange()) return 'moved';
  const { index, slides, apply } = useDeck.getState();
  const changed: Record<string, Slide> = {};
  for (const id of deckOrder({ index, slides })) {
    const entry = editableEntry(id);
    const next = entry && rewrite(entry.slide);
    if (next && next !== entry.slide) changed[id] = next;
  }
  const faces = facesCarrying({ face, others }, changed);
  if (!faces) return 'full';
  apply(label, { slides: changed, ...(faces === index.faces ? {} : { index: { ...index, faces } }) });
  return 'put';
}

function placesOf({ paths, slideIds, words }: FontTarget): FontPlace[] {
  const { current, textEdit } = useView.getState();
  const { slides } = useDeck.getState();
  if (slideIds) return slideIds.flatMap((id) => (slides[id] ? [placeAt(id, slides[id].slide, [])] : []));
  const slide = current ? slides[current]?.slide : undefined;
  if (!current || !slide) return [];
  if (textEdit && textEdit.slideId === current && nodeAt(slide, textEdit.path)) {
    return [placeAt(current, slide, textEdit.path, { ...(words ? { words } : {}), ...(textEdit.cell ? { cells: { cell: textEdit.cell } } : {}) })];
  }
  const { picked } = usePickedLines.getState();
  return paths.map((path) => placeAt(current, slide, path, picked && picked.path === path.join('.') ? { cells: picked } : {}));
}

/**
 * Remembers what is picked now and returns what puts a font on it, however
 * much later. Elements gone, retyped or turned into another kind since are
 * left alone, and so is everything while another text is being typed in.
 * With `replaced`, only the parts set in that family change.
 */
export function fontPutter(target: FontTarget, replaced?: string): PutFont {
  flushTyping();
  const typedIn = useView.getState().textEdit;
  const places = placesOf(target);
  return ({ css, face, others }) => {
    flushTyping();
    const { textEdit } = useView.getState();
    const kept = places.filter((place) => placeHolds(place, useDeck.getState().slides[place.slideId]?.slide));
    const typedHere = typedIn && textEdit && kept.some((place) => place.slideId === textEdit.slideId && samePath(place.path, textEdit.path));
    if (!canChange() || !kept.length || (textEdit && (!typedHere || composing(textEdit.slideId)))) return 'moved';
    const { index, slides } = useDeck.getState();
    const known = face ? { ...index.faces, '\u0000': face } : index.faces;
    const changed: Record<string, Slide> = {};
    let words = false;
    for (const place of kept) {
      if (!editableEntry(place.slideId)) continue;
      const slide = changed[place.slideId] ?? slides[place.slideId]!.slide;
      const node = place.path.length ? nodeAt(slide, place.path) : undefined;
      words ||= Boolean(place.words || place.cells || (node && changeInnerStacks(node, () => '') !== node));
      changed[place.slideId] = replaced === undefined ? putFont(slide, place, css, known) : replaceFont(slide, place, replaced, css, known);
    }
    if (kept.some((place) => !changed[place.slideId])) toast.add({ title: SOME_SLIDES_HELD });
    if (!Object.keys(changed).length) return 'moved';
    const faces = facesCarrying({ face, others }, changed);
    if (!faces) return 'full';
    // The open editor holds the words itself and would write their old fonts back.
    if (textEdit && words) useView.getState().endTextEdit();
    useDeck.getState().apply(uiText('Font'), { slides: changed, ...(faces === index.faces ? {} : { index: { ...index, faces } }) }, { focus: useView.getState().current ?? kept[0]!.slideId });
    return 'put';
  };
}
