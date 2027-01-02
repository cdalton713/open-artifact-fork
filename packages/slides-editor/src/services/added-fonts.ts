/** Font files someone adds: kept with the deck, each family as one of its typefaces, and put where the menu was opened. */

import { FONT_FILE_TYPES, storeFontFile, type FontRefusal, type StoredFontFace } from '@openartifactsai/editor-kit';
import type { DeckFace } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { faceWithFiles, regularFirst } from '../lib/added-faces.ts';
import { faceNamed, faceStack } from '../lib/fonts.ts';
import { fontRefusal, fontsAdded, refusalOf, stillLinked } from '../lib/font-words.ts';
import { addedFamily } from '../lib/installed-names.ts';
import { fileGeneric } from '../lib/letterforms.ts';
import { useDeck } from '../state/deck.ts';
import { pickFiles } from './assets.ts';
import { canChange } from './commands.ts';
import { facesCarrying, type PutFont } from './font-put.ts';
import { useInstalledFonts } from './installed-fonts.ts';
import { maybeSession } from './session.ts';

/** Stores one file; its original comes back with it, to draw the letters from. */
async function keepFile(file: File, known: readonly string[]): Promise<(StoredFontFace & { original: File }) | FontRefusal> {
  const stored = await storeFontFile(file, maybeSession()?.assets, { known, named: addedFamily }).catch((): FontRefusal => 'failed');
  return typeof stored === 'string' ? stored : { ...stored, original: file };
}

function sayRefusal(results: readonly (FontRefusal | null)[]): void {
  const reason = refusalOf(results);
  if (reason) toast.add({ title: fontRefusal(reason, results.length), ...(reason === 'failed' ? { type: 'error' } : {}) });
}

/**
 * Adds font files and puts the first family on what `put` stands for, all as
 * one undo step; without one the deck just carries them. Returns the families
 * the files hold.
 */
export async function addFontFiles(files: readonly File[], put: PutFont | null): Promise<string[]> {
  const carried = Object.values(useDeck.getState().index.faces).map((face) => face.family);
  const known = [...carried, ...useInstalledFonts.getState().families];
  const results = await Promise.all(files.map((file) => keepFile(file, known)));
  const stored = regularFirst(results.filter((result) => typeof result !== 'string'));
  const main = stored[0];
  const generic = main ? await fileGeneric(main.original) : 'sans-serif';
  if (!canChange()) {
    sayRefusal(files.map(() => 'failed'));
    return [];
  }

  const families = new Map<string, typeof stored>();
  for (const file of stored) families.set(file.family.toLowerCase(), [...(families.get(file.family.toLowerCase()) ?? []), file]);
  const faces: DeckFace[] = [];
  const linked: string[] = [];
  for (const members of families.values()) {
    const { family } = members[0]!;
    const held = faceNamed(useDeck.getState().index.faces, family);
    const face = faceWithFiles(held, family, members);
    if (face === held) linked.push(face.family);
    else faces.push(face);
  }
  for (const family of linked) toast.add({ title: stillLinked(family) });

  if (main) {
    const first = faces.find((face) => face.family.toLowerCase() === main.family.toLowerCase());
    const css = faceStack(first?.family ?? linked[0]!, generic);
    const done = put?.({ css, ...(first ? { face: first } : {}), others: faces.filter((face) => face !== first) });
    if (done !== 'put' && done !== 'full' && faces.length) keepUnused(faces, put !== null);
  }
  sayRefusal(results.map((result) => (typeof result === 'string' ? result : null)));
  return [...families.values()].map((members) => members[0]!.family);
}

/** Lets the deck carry typefaces nothing was set in, so that the Font menus list them. */
function keepUnused(added: readonly DeckFace[], announced: boolean): void {
  const { index, apply } = useDeck.getState();
  const faces = facesCarrying({ face: added[0]!, others: added.slice(1) });
  if (!faces) return;
  apply(uiText('Font'), { index: { ...index, faces } });
  if (announced) toast.add({ title: fontsAdded(added.filter((face) => faceNamed(faces, face.family)).length) });
}

/** Lets someone choose font files; null when they chose none. */
export async function chooseFontFiles(put: PutFont | null): Promise<string[] | null> {
  const files = await pickFiles(FONT_FILE_TYPES, true);
  return files.length ? addFontFiles(files, put) : null;
}
