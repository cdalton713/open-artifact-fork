/**
 * The fonts of copied text: which declarations go along with it, and which
 * ones a deck takes on when it is pasted there. Font files stay behind, as
 * they belong to the deck they were copied from.
 */

import { faceOrigin, FAMILY_PATTERN, isFontHref, readDeckFace, type DeckFace } from '@openartifactsai/slides-core';
import { carryFaces, faceNamed, googleFace, googleFont } from './fonts.ts';
import { singleFamilyLink } from './google-links.ts';

type Faces = Readonly<Record<string, DeckFace>>;

/** What a copy says about its fonts, `families` in lower case: the links as they are, and the names of installed ones. */
export function copiedFaces(faces: Faces, families: ReadonlySet<string>): DeckFace[] {
  return Object.values(faces).flatMap((face): DeckFace[] => {
    if (!families.has(face.family.toLowerCase())) return [];
    if (face.installed) return [{ family: face.family, installed: [] }];
    return faceOrigin(face) === 'link' ? [{ family: face.family, href: face.href! }] : [];
  });
}

/** The fonts named in a clipboard, whoever wrote it. */
export function readCopiedFaces(raw: unknown): DeckFace[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((one) => readDeckFace(one) ?? []).filter((face) => FAMILY_PATTERN.test(face.family));
}

function linkedAlone({ family, href }: DeckFace): DeckFace | undefined {
  const link = href && isFontHref(href) ? singleFamilyLink(href, family) : null;
  return link ? { family, href: link } : undefined;
}

/** Where a deck finds a font that pasted text is set in. */
export interface PastedFontSources {
  faces: Faces;
  /** Those of its design systems, with their files. */
  systems: readonly DeckFace[];
  copied: readonly DeckFace[];
  installedHere(family: string): boolean;
}

/**
 * The faces to carry for pasted text set in `families`: a design system's own
 * file before the copied link, that before a font of the menu, and last a font
 * installed on both computers. A family found nowhere is left out.
 */
export function pastedFaces(families: Iterable<string>, { faces, systems, copied, installedHere }: PastedFontSources): DeckFace[] {
  const named = (list: readonly DeckFace[], family: string): DeckFace | undefined => list.find((face) => face.family.toLowerCase() === family.toLowerCase());
  return [...new Set(families)].flatMap((family) => {
    if (faceNamed(faces, family)) return [];
    const brought = named(copied, family);
    const catalog = googleFont(family);
    const found =
      named(systems, family) ??
      (brought && linkedAlone(brought)) ??
      (catalog && googleFace(catalog)) ??
      (brought?.installed && installedHere(brought.family) ? { family: brought.family, installed: [] } : undefined);
    return found ? [found] : [];
  });
}

/** The deck's faces with the pasted ones, as far as there is room; `used` are the families of the deck with the paste in it. */
export function takeOnFaces(faces: Record<string, DeckFace>, pasted: readonly DeckFace[], used: ReadonlySet<string>): { faces: Record<string, DeckFace>; leftOut: string[] } {
  const leftOut: string[] = [];
  let next = faces;
  for (const face of pasted) {
    if (!used.has(face.family.toLowerCase())) continue;
    const carried = carryFaces(next, [face], used);
    if (carried) next = carried;
    else leftOut.push(face.family);
  }
  return { faces: next, leftOut };
}
