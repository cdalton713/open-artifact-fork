/**
 * The typefaces a look is shown in before the deck carries them. One with a
 * font file is loaded under a name of its own, so the deck's own words do not
 * change face while a look is only being looked at. Any other is asked for by
 * its family, with the generic it falls back to: nothing is fetched for it.
 */

import { drawnFontFiles, familyList, formatFamilies, type DeckFace } from '@openartifactsai/slides-core';
import { faceNamed } from '../../lib/fonts.ts';
import { fontDescriptors } from '../../render/fonts.ts';
import type { InstalledSystem } from '../design-systems.ts';
import { systemFace } from './system-face.ts';

/** The name a face of a look is loaded under. */
const shownName = (family: string): string => `Look ${family}`;

/** The faces of the installed systems that come as files the deck does not carry yet, each family once. */
export function facesToShow(systems: readonly InstalledSystem[], faces: Readonly<Record<string, DeckFace>>): DeckFace[] {
  const found = new Map<string, DeckFace>();
  for (const { namespace, look } of systems) {
    for (const type of [look.heading, look.body]) {
      const face = type && !found.has(type.family.toLowerCase()) && !faceNamed(faces, type.family) ? systemFace(type, namespace) : null;
      if (face) found.set(face.family.toLowerCase(), face);
    }
  }
  return [...found.values()];
}

/** What draws a stack while `shown` are loaded for looking only. */
export function drawnWith(shown: readonly DeckFace[]): (stack: string) => string {
  const names = new Set(shown.map((face) => face.family.toLowerCase()));
  return (stack) => {
    const [family, ...rest] = familyList(stack);
    return family && names.has(family.toLowerCase()) ? formatFamilies([shownName(family), ...rest]) : stack;
  };
}

/** Where a page keeps the fonts scripts give it. */
interface FontHolder {
  fonts: { add(face: FontFace): unknown; delete(face: FontFace): unknown };
}

/** Makes `shown` available to the page, each file read once something is drawn in it. Returns what takes them away. */
export function loadShown(shown: readonly DeckFace[], resolveSrc: (src: string) => string, doc: FontHolder = document): () => void {
  const loaded = shown.flatMap((face) => drawnFontFiles(face).map((file) => new FontFace(shownName(face.family), `url("${resolveSrc(file.src)}")`, fontDescriptors(file))));
  for (const face of loaded) doc.fonts.add(face);
  return () => {
    for (const face of loaded) doc.fonts.delete(face);
  };
}
