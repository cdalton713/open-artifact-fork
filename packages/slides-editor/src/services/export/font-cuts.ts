/**
 * Which font a presentation names for text of a weight. Office knows a family
 * by its regular and bold only: any other weight is a font with a name of its
 * own ("Inter Medium"), which the font file itself gives.
 */

import { FAMILY_PATTERN, faceOrigin, weightSpan, type DeckFace, type DeckFaceFile } from '@openartifactsai/slides-core';
import { pptxFont, type FontChoice } from './css.ts';
import { readFontTables, statedWeights, type FontTables } from './font-tables.ts';
import { checkWoff2, fontDecoder } from './woff2.ts';

/** One file of a deck's font. */
export interface FontCut {
  src: string;
  /** The lightest and the heaviest weight it draws. */
  weights: readonly [number, number];
  italic: boolean;
  /** What Office calls the file, where that is not the family's name. */
  name?: string;
  /** Under that name it is the bold one. */
  bold?: boolean;
}

/** The files of the deck's own fonts, by family in lower case. */
export type FontCuts = ReadonlyMap<string, readonly FontCut[]>;

export const NO_CUTS: FontCuts = new Map();

/** The font of a run, and whether Office is asked for its bold. */
export interface WrittenFont {
  font: string;
  bold: boolean;
}

/** How long an export waits for the names and weights of font files, ms. */
export const CUTS_WAIT = 6000;

/** Lower is nearer: the order CSS looks for a weight in, then the difference. */
function weightGap([lightest, heaviest]: readonly [number, number], wanted: number): number {
  if (lightest > wanted) {
    const first = wanted > 500 || (wanted >= 400 && lightest <= 500);
    return (first ? 0 : 2000) + lightest - wanted;
  }
  return heaviest < wanted ? 1000 + wanted - heaviest : 0;
}

/** The name and boldness to write for text of `weight` in a font with these files. */
export function fontForWeight(cuts: readonly FontCut[], family: string, weight: number): WrittenFont {
  let nearest: FontCut | undefined;
  for (const cut of cuts) {
    if (!cut.italic && (!nearest || weightGap(cut.weights, weight) < weightGap(nearest.weights, weight))) nearest = cut;
  }
  const heavy = weight >= 600;
  if (!nearest?.name || (heavy && nearest.weights[0] < 600)) return { font: family, bold: heavy };
  return { font: nearest.name, bold: nearest.bold === true };
}

/** What a run set in the stack `stack` at `weight` names. */
export function writtenFont(stack: string | undefined | null, weight: string | number, choice: FontChoice, cuts: FontCuts): WrittenFont {
  const family = pptxFont(stack, choice);
  const files = choice === 'current' ? cuts.get(family.toLowerCase()) : undefined;
  return fontForWeight(files ?? [], family, Number.parseInt(String(weight), 10) || 400);
}

/** The family a written name belongs to and the files listed under it; undefined for a plain family name. */
export function cutsNamed(cuts: FontCuts, name: string): { family: string; files: FontCut[] } | undefined {
  const wanted = name.toLowerCase();
  for (const [family, files] of cuts) {
    const named = files.filter((file) => file.name?.toLowerCase() === wanted);
    if (named.length) return { family, files: named };
  }
  return undefined;
}

export interface CutReading {
  readFile(src: string): Promise<Uint8Array | null>;
  unpackWoff2?(bytes: Uint8Array): Promise<Uint8Array>;
  limitMs?: number;
}

/** Every file of a font the deck brings along. */
export const deckFontFiles = (face: DeckFace): DeckFaceFile[] => {
  const files: DeckFaceFile[] = [...(face.files ?? []), ...(face.installed ?? [])];
  return face.src === undefined || files.some((file) => file.src === face.src) ? files : [{ src: face.src }, ...files];
};

const hasOwnName = ([lightest, heaviest]: readonly [number, number]): boolean => lightest === heaviest && lightest !== 400 && lightest !== 700;

/**
 * Reads what the files of the deck's fonts are called and, where the deck does
 * not say, how heavy they are. A file that cannot be read in time stays without
 * a name, so its text is written under the family's.
 */
export async function readFontCuts(faces: Iterable<DeckFace>, { readFile, unpackWoff2, limitMs = CUTS_WAIT }: CutReading): Promise<FontCuts> {
  const decoder = fontDecoder();
  const unpack = unpackWoff2 ?? decoder.decode;
  const tablesOf = async (src: string): Promise<FontTables | null> => {
    const bytes = await readFile(src);
    if (!bytes) return null;
    const tables = readFontTables(bytes);
    if (tables.flavor !== 'woff2') return tables;
    checkWoff2(bytes);
    return readFontTables(await unpack(bytes));
  };

  const found = new Map<string, FontCut[]>();
  const reads: Promise<void>[] = [];
  for (const face of faces) {
    if (faceOrigin(face) !== 'files' || !(face.files?.length || face.installed?.length)) continue;
    const family = face.family.toLowerCase();
    const files = deckFontFiles(face);
    const cuts = files.map((file): FontCut => ({ src: file.src, weights: weightSpan(file.weight) ?? [400, 400], italic: file.style === 'italic' || file.style === 'oblique' }));
    found.set(family, cuts);
    cuts.forEach((cut, i) => {
      const stated = files[i]!.weight !== undefined;
      if (stated && !hasOwnName(cut.weights)) return;
      reads.push(tablesOf(cut.src).then((tables) => {
        if (!tables) return;
        if (!stated) cut.weights = statedWeights(tables) ?? cut.weights;
        const { family: name, subfamily = '' } = tables.names;
        if (!name || !FAMILY_PATTERN.test(name) || !hasOwnName(cut.weights) || !name.toLowerCase().startsWith(`${family} `)) return;
        cut.name = name;
        cut.bold = /bold/i.test(subfamily) && !/bold/i.test(name);
      }));
    });
  }
  if (reads.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, limitMs); });
    await Promise.race([Promise.allSettled(reads), late]).finally(() => clearTimeout(timer));
  }
  decoder.close();
  return new Map([...found].map(([family, cuts]) => [family, cuts.map((cut) => ({ ...cut }))]));
}
