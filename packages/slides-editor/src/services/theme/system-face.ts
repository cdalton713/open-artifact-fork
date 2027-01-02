/**
 * The face a deck carries for a typeface of a design system: the system's
 * font files, the one its type styles mostly use as the main file.
 */

import { DS_DIR, LIMITS, weightSpan, type DeckFace, type DeckFaceFile } from '@openartifactsai/slides-core';
import type { LookFamily, SystemFontFile } from './system.ts';

const isVariable = (file: SystemFontFile): boolean => {
  const [low, high] = weightSpan(file.weight) ?? [400, 400];
  return low !== high;
};

/** How far a file is from the weight its family is mostly set in; a variable one is always spot on. */
function distance(file: SystemFontFile, weight: number): number {
  return isVariable(file) ? -1 : Math.abs((weightSpan(file.weight)?.[0] ?? 400) - weight);
}

/**
 * The face of `look`, a typeface of the system in `folder`; null when the
 * system ships no upright file of it. Only files that hold the same letters
 * as the main one come along, one for each weight and slant.
 */
export function systemFace(look: LookFamily, folder: string): DeckFace | null {
  const upright = (look.files ?? []).filter((file) => file.style === 'normal');
  const main = upright.reduce<SystemFontFile | null>((best, file) => (best && distance(best, look.weight) <= distance(file, look.weight) ? best : file), null);
  if (!main) return null;
  const others = look.files!.filter((file) => file !== main && file.unicodeRange === main.unicodeRange).sort((a, b) => a.file.length - b.file.length);
  const cuts = new Map<string, SystemFontFile>();
  for (const file of [main, ...others]) {
    const cut = `${file.weight} ${file.style === 'normal'}`;
    if (!cuts.has(cut)) cuts.set(cut, file);
  }
  const taken = [...cuts.values()].slice(0, LIMITS.faceFiles);
  // A lone upright file is left to say itself which weights it holds.
  const weighed = taken.filter((file) => file.style === 'normal').length > 1;
  const files = taken.map((file): DeckFaceFile => ({
    src: `${DS_DIR}${folder}/${file.file}`,
    ...(weighed ? { weight: file.weight } : {}),
    ...(file.style === 'normal' ? {} : { style: 'italic' }),
  }));
  const src = files[0]!.src;
  return { family: look.family, src, ...(files.length > 1 ? { files: weighed ? files : files.slice(1) } : {}) };
}
