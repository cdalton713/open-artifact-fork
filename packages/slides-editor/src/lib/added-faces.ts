/** Font files someone adds, made into the face the deck carries for their family. */

import { faceOrigin, LIMITS, readDeckFace, weightSpan, type DeckFace, type DeckFaceFile } from '@openartifactsai/slides-core';

const REGULAR = 400;
/** Puts every slanted file behind every upright one. */
const BEHIND = 1000;

const spanOf = (file: DeckFaceFile): readonly [number, number] => weightSpan(file.weight) ?? [REGULAR, REGULAR];

/** Where a file stands in a face: a variable one first, then by distance from regular; slanted ones last. */
function standing(file: DeckFaceFile): number {
  const [low, high] = spanOf(file);
  return (file.style ? BEHIND : 0) + (low < high ? -1 : Math.abs(low - REGULAR));
}

/** True when `file` draws all that `held` does. */
function covers(file: DeckFaceFile, held: DeckFaceFile): boolean {
  const [low, high] = spanOf(file);
  return Boolean(file.style) === Boolean(held.style) && (low < high || (spanOf(held)[0] === low && spanOf(held)[1] === low));
}

/** Files in the order a face lists them, so that the first is the one to judge a family by. */
export const regularFirst = <File extends { weight: string; style: string }>(files: readonly File[]): File[] => files.toSorted((a, b) => standing(listing({ src: '', ...a })) - standing(listing({ src: '', ...b })));

/** A file as a face lists it: what is regular goes unsaid. */
function listing({ src, weight, style }: { src: string; weight?: number | string | undefined; style?: string | undefined }): DeckFaceFile {
  return { src, ...(weight === undefined || String(weight) === String(REGULAR) ? {} : { weight: String(weight) }), ...(style && style !== 'normal' ? { style: 'italic' } : {}) };
}

function heldFiles(face: DeckFace): DeckFaceFile[] {
  if (face.installed) return face.installed.map(listing);
  if (faceOrigin(face) !== 'files') return [];
  const listed = (face.files ?? []).map((file) => ({ ...listing(file), ...(file.stretch ? { stretch: file.stretch } : {}) }));
  return face.src === undefined || listed.some((file) => file.src === face.src) ? listed : [{ src: face.src }, ...listed];
}

/**
 * The face for a family some `files` were added to. A file added later takes
 * the place of those of the same slant and weight, a variable one of all of
 * that slant. A face drawn from a link stays as it is (`held` itself comes
 * back) unless a regular upright file is among them.
 */
export function faceWithFiles(held: DeckFace | undefined, family: string, files: readonly { src: string; weight: string; style: string }[]): DeckFace {
  const added = files.map(listing);
  if (held && faceOrigin(held) === 'link' && !added.some((file) => standing(file) <= 0)) return held;
  const kept = held ? heldFiles(held).filter((one) => !added.some((file) => covers(file, one))) : [];
  const all = [...added, ...kept].sort((a, b) => standing(a) - standing(b)).slice(0, LIMITS.faceFiles);
  const name = held?.family ?? family;
  return readDeckFace({ family: name, src: all[0]?.src, files: all }) ?? { family: name };
}
