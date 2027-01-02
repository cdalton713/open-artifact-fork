/**
 * The typefaces of `project/deck.json`: reading one entry of `faces`, which of
 * its files a page draws and at what weight, and checking an entry as written.
 */

import { characterRange } from './font-range.ts';
import { BLOB_PATTERN, FAMILY_PATTERN, LIMITS } from './limits.ts';

/** One font file within a multi-weight typeface family. */
export interface DeckFaceFile {
  /** `/_blob/<id>` or `project/ds/<folder>/….woff2|woff|ttf|otf` */
  src: string;
  /** `"400"`, or `"300 800"` for a variable font. */
  weight?: number | string;
  style?: 'normal' | 'italic' | 'oblique';
  stretch?: string;
  /** `U+0-7F, U+4E00-9FFF`: the characters this file is for. Absent for all of them. */
  unicodeRange?: string;
}

/** A copy of a font the author has installed, sent along for readers who do not have it. */
export interface InstalledFontCopy {
  src: string;
  weight: string;
  style: 'normal' | 'italic';
  /** The font's name on a computer that has it: such a reader sees their own. */
  local?: string;
  /** The characters the copy holds; absent when it holds the whole font. */
  letters?: string;
}

/** One typeface: a Google Fonts link, a single font file, multiple weight/style files, or a font installed on the author's computer. */
export interface DeckFace {
  family: string;
  /** `https://fonts.googleapis.com/css2?…` */
  href?: string;
  /** `/_blob/<id>` or `project/ds/<folder>/….woff2|woff|ttf|otf` */
  src?: string;
  /** Multiple weight/style/stretch font files for the same family. */
  files?: DeckFaceFile[];
  /** Copies of an installed font; empty when the font is only on the author's computer. */
  installed?: InstalledFontCopy[];
}

type Fields = Record<string, unknown>;
type Note = (text: string) => void;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** True for a Google Fonts css2 link. */
export function isFontHref(href: string): boolean {
  return href.length <= LIMITS.fontHref && /^https:\/\/fonts\.googleapis\.com\/css2\?[^\s"'<>]+$/.test(href);
}

/** True for a font file source the deck may name. */
export function isFontSrc(src: string): boolean {
  return (
    BLOB_PATTERN.test(src) ||
    /^project\/ds\/[a-z0-9][a-z0-9_-]{0,63}\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/){0,8}[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:woff2|woff|ttf|otf)$/.test(src)
  );
}

/* -------------------------------------------------------------------------- */
/* Descriptors                                                                 */
/* -------------------------------------------------------------------------- */

/** The weights a variable font is taken to cover when nothing says. */
export const EVERY_WEIGHT = '100 900';

const WEIGHT_WORDS = new Map<unknown, number>([['normal', 400], ['bold', 700]]);

/** The weights of a `font-weight` as [lightest, heaviest], 1 to 1000; undefined for any other value. */
export function weightSpan(value: unknown): [number, number] | undefined {
  const word = WEIGHT_WORDS.get(value);
  if (word !== undefined) return [word, word];
  const parts = typeof value === 'number' ? [String(Math.round(value))] : typeof value === 'string' ? value.trim().split(' ') : [];
  if (parts.length === 0 || parts.length > 2 || !parts.every((part) => part.length <= 4 && /^\d+$/.test(part))) return undefined;
  const ends = parts.map((part) => Math.min(1000, Math.max(1, Number(part))));
  return [Math.min(...ends), Math.max(...ends)];
}

const spanText = ([low, high]: readonly [number, number]): string => (low === high ? `${low}` : `${low} ${high}`);

function stretchText(value: unknown): string | undefined {
  const percent = typeof value === 'number' ? value : typeof value === 'string' && value.trim().endsWith('%') ? Number(value.trim().slice(0, -1)) : NaN;
  return percent >= 50 && percent <= 200 ? `${percent}%` : undefined;
}

const isSlanted = (value: unknown): boolean => typeof value === 'string' && /^\s*(?:italic|oblique)(?![\w-])/i.test(value);

/** A source as the deck keeps it. An upload named without its first slash is the same upload. */
function sourceText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.startsWith('data:')) return undefined;
  return BLOB_PATTERN.test(`/${value}`) ? `/${value}` : value;
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

/** Two mentions of one file as one: every weight either names, and a slant only when both state it. */
function joined(known: DeckFaceFile, again: DeckFaceFile, main: boolean): DeckFaceFile {
  const { weight, style, unicodeRange, ...file } = known;
  const one = weightSpan(weight);
  const two = weightSpan(again.weight);
  let covers = weight === again.weight ? one : undefined;
  if (!covers && !main && one && two) covers = [Math.min(one[0], two[0]), Math.max(one[1], two[1])];
  return { ...file, ...(covers ? { weight: spanText(covers) } : {}), ...(style && again.style ? { style } : {}), ...(unicodeRange === again.unicodeRange && unicodeRange ? { unicodeRange } : {}) };
}

function readFiles(raw: unknown, main: string | undefined, note: Note): DeckFaceFile[] {
  const files = new Map<string, DeckFaceFile>();
  for (const item of Array.isArray(raw) ? raw.slice(0, LIMITS.faceFiles) : []) {
    const src = isFields(item) ? sourceText(item.src) : undefined;
    if (!isFields(item) || src === undefined) continue;
    const span = weightSpan(item.weight);
    const stretch = stretchText(item.stretch);
    if (item.stretch !== undefined && stretch === undefined) note(`stretch ${JSON.stringify(item.stretch)?.slice(0, 40)} is not a percentage from 50% to 200% (dropped)`);
    const letters = characterRange(item.unicodeRange);
    const file: DeckFaceFile = {
      src,
      ...(span ? { weight: spanText(span) } : {}),
      ...(isSlanted(item.style) ? { style: 'italic' } : {}),
      ...(stretch ? { stretch } : {}),
      ...(letters ? { unicodeRange: letters } : {}),
    };
    const known = files.get(src);
    files.set(src, known ? joined(known, file, src === main) : file);
  }
  const listed = [...files.values()];
  const cut = (file: DeckFaceFile): string => [file.weight, file.style, file.stretch, file.unicodeRange].join('|');
  const used = new Map<string, DeckFaceFile>();
  for (const file of [...listed.filter((one) => one.src === main), ...listed]) if (!used.has(cut(file))) used.set(cut(file), file);
  return listed.filter((file) => {
    if (file.weight === undefined || used.get(cut(file)) === file) return true;
    note(`${file.src} is a second file of weight ${file.weight}${file.style ? ' italic' : ''}; the first one is used`);
    return false;
  });
}

function readCopies(raw: readonly unknown[]): InstalledFontCopy[] {
  const copies: InstalledFontCopy[] = [];
  for (const item of raw.slice(0, LIMITS.installedCopies)) {
    if (!isFields(item)) continue;
    const { weight, style, local, letters } = item;
    const src = sourceText(item.src);
    if (src === undefined || !BLOB_PATTERN.test(src)) continue;
    if (typeof weight !== 'string' || !/^[1-9]\d{0,3}(?: [1-9]\d{0,3})?$/.test(weight)) continue;
    if (style !== 'normal' && style !== 'italic') continue;
    const copy: InstalledFontCopy = { src, weight, style };
    if (typeof local === 'string' && local.length <= 63 && /^[\w.-]+$/.test(local)) copy.local = local;
    if (typeof letters === 'string') copy.letters = letters.slice(0, LIMITS.installedLetters);
    copies.push(copy);
  }
  return copies;
}

/** One entry of `faces`, with what it states in one spelling. `note` hears what was left out. */
export function readDeckFace(raw: unknown, note: Note = () => {}): DeckFace | undefined {
  if (!isFields(raw) || typeof raw.family !== 'string') return undefined;
  const face: DeckFace = { family: raw.family };
  if (typeof raw.href === 'string') face.href = raw.href;
  const src = sourceText(raw.src);
  if (src !== undefined) face.src = src;
  const plain = (file: DeckFaceFile): boolean => file.weight === undefined && file.style === undefined && file.stretch === undefined && file.unicodeRange === undefined;
  const files = readFiles(raw.files, src, note);
  if (src === undefined && files.length === 1 && plain(files[0]!)) face.src = files[0]!.src;
  else {
    const others = files.filter((file) => file.src !== src || !plain(file));
    if (others.length) face.files = others;
  }
  if (Array.isArray(raw.installed) && raw.src === undefined && raw.href === undefined && !face.files && face.src === undefined) face.installed = readCopies(raw.installed);
  return face;
}

/* -------------------------------------------------------------------------- */
/* Drawing                                                                     */
/* -------------------------------------------------------------------------- */

/** One `@font-face` of a family: a file and what it is declared as. */
export interface DrawnFontFile extends DeckFaceFile {
  local?: string;
}

/** Whether a face is drawn from files (a face that names both uses its files), from a link, or from nothing. */
export function faceOrigin(face: DeckFace): 'files' | 'link' | 'none' {
  if (face.src !== undefined || face.files?.length) return 'files';
  if (face.href !== undefined) return isFontHref(face.href) ? 'link' : 'none';
  return face.installed?.length ? 'files' : 'none';
}

/**
 * The files a page declares for a face. A file that states no weight is the
 * regular one beside files that do, or a variable font on its own; a second
 * such file of the same slant would only cover the first and is left out.
 */
export function drawnFontFiles(face: DeckFace): DrawnFontFile[] {
  if (face.src === undefined && !face.files?.length) {
    return face.href === undefined ? (face.installed ?? []).map(({ src, weight, style, local }) => ({ src, weight, style, ...(local ? { local } : {}) })) : [];
  }
  if (face.src !== undefined && !isFontSrc(face.src)) return [];
  const listed = (face.files ?? []).filter((file) => isFontSrc(file.src));
  const main = face.src === undefined ? [] : [listed.find((file) => file.src === face.src) ?? { src: face.src }];
  const files = [...main, ...listed.filter((file) => file.src !== face.src)];
  return files.flatMap((file): DrawnFontFile[] => {
    if (file.weight !== undefined) return [file];
    const alike = files.filter((other) => isSlanted(other.style) === isSlanted(file.style) && other.stretch === file.stretch && other.unicodeRange === file.unicodeRange);
    if (alike[0] !== file) return [];
    return [{ ...file, weight: alike.some((other) => other.weight !== undefined) ? '400' : EVERY_WEIGHT }];
  });
}

/* -------------------------------------------------------------------------- */
/* Checking                                                                    */
/* -------------------------------------------------------------------------- */

const SOURCES = '/_blob/<id> or project/ds/<folder>/\u2026.woff2|woff|ttf|otf';

/** Problems of one entry of `faces`; `raw` is the entry as the file has it. */
export function checkDeckFace(key: string, face: DeckFace, raw: unknown, add: (level: 'error' | 'note', message: string) => void): void {
  const name = `face "${key}"`;
  const written = isFields(raw) ? raw : {};
  if (!FAMILY_PATTERN.test(face.family)) add('error', `${name} family "${face.family.slice(0, 40)}" \u2014 a letter, then letters, digits, spaces, _ or - (40 at most)`);
  if (face.href === undefined && face.src === undefined && !face.files?.length && face.installed === undefined) add('error', `${name} has neither href, src, nor files`);
  if (face.href !== undefined && !isFontHref(face.href)) add('error', `${name} href is not a https://fonts.googleapis.com/css2?\u2026 link of at most ${LIMITS.fontHref} characters`);
  if (face.src !== undefined && !isFontSrc(face.src)) add('error', `${name} src must be ${SOURCES}`);
  const { files } = written;
  if (files === undefined) return;
  if (!Array.isArray(files)) return add('error', `${name} files must be an array: [{"src": \u2026, "weight": 400}, {"src": \u2026, "weight": 700, "style": "italic"}]`);
  if (files.length > LIMITS.faceFiles) add('error', `${name} has ${files.length} files \u2014 at most ${LIMITS.faceFiles}`);
  files.slice(0, LIMITS.faceFiles).forEach((file: unknown, at) => {
    if (!isFields(file) || typeof file.src !== 'string') return add('error', `${name} file ${at + 1} must name its src: {"src": \u2026, "weight": \u2026, "style": \u2026}`);
    if (!isFontSrc(sourceText(file.src) ?? file.src)) add('error', `${name} file src "${file.src.slice(0, 60)}" must be ${SOURCES}`);
    if (file.weight !== undefined && typeof file.weight !== 'number' && !weightSpan(file.weight)) {
      add('error', `${name} file ${at + 1} weight ${JSON.stringify(file.weight).slice(0, 40)} must be a number 1 to 1000, or "300 800" for a variable font`);
    }
  });
  readDeckFace(raw, (text) => add('note', `${name}: ${text}`));
}
