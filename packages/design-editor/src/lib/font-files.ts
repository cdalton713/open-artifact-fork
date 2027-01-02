/**
 * Font files people add to a design: what a file is, the family, style and
 * weight it holds, and the `@font-face` rule that uses it. The rules live in
 * the project's font list and, once an artboard uses a family, in that
 * artboard's `<helmet>` so the page loads it wherever it opens.
 */

import { cleanFamily, isPostScriptName, type FontFileFace } from '@openartifactsai/editor-kit';

export { cleanFamily, faceFromFileName, faceFromFontTables, fontMime, sharedRefusal } from '@openartifactsai/editor-kit';

/** The project file that lists every added face, one rule a line. */
export const ADDED_FONTS_FILE = 'added-fonts.css';

/** One face of an added family. */
export interface AddedFace extends FontFileFace {
  src: string;
  format: string;
  /** The installed face's PostScript name, tried before the file. */
  local?: string;
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The rule for a face, on one line. */
export function fontFaceRule(face: AddedFace): string {
  const local = face.local === undefined ? '' : `local("${face.local}"),`;
  return `@font-face{font-family:"${face.family}";font-style:${face.style};font-weight:${face.weight};font-display:swap;src:${local}url("${face.src}") format("${face.format}")}`;
}

export function fontRulesFor(
  faces: readonly AddedFace[],
  matches: (family: string, style: string, weight: string) => boolean,
): string[] {
  return faces.filter(face => matches(face.family, face.style, face.weight)).map(fontFaceRule);
}

/** A rule this module wrote; null for anything else. */
export function readFontFaceRule(line: string): AddedFace | null {
  const text = line.trim();
  if (!text.startsWith('@font-face{') || !text.endsWith('}')) return null;
  const fields = new Map<string, string>();
  for (const part of text.slice('@font-face{'.length, -1).split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) return null;
    fields.set(part.slice(0, colon), part.slice(colon + 1));
  }
  const quoted = (value: string | undefined) => (value && value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : null);
  const family = quoted(fields.get('font-family'));
  const style = fields.get('font-style');
  const weight = fields.get('font-weight') ?? '';
  if (fields.size !== 5 || fields.get('font-display') !== 'swap' || !family || cleanFamily(family) !== family) return null;
  if ((style !== 'normal' && style !== 'italic') || !/^\d+( \d+)?$/.test(weight)) return null;
  let src = fields.get('src') ?? '';
  let local: string | undefined;
  if (src.startsWith('local("')) {
    const end = src.indexOf('"),');
    local = src.slice('local("'.length, end);
    if (end < 0 || !isPostScriptName(local)) return null;
    src = src.slice(end + 3);
  }
  const url = /^url\("([^"]+)"\) format\("(\w+)"\)$/.exec(src);
  if (!url) return null;
  return { family, style, weight, src: url[1]!, format: url[2]!, ...(local ? { local } : {}) };
}

/** The faces in the project's font list. */
export function readAddedFonts(text: string): AddedFace[] {
  return text.split('\n').map(readFontFaceRule).filter((face): face is AddedFace => face !== null);
}

/** The font list with these faces added; a face of the same family, style and weight is replaced. */
export function withAddedFaces(current: readonly AddedFace[], added: readonly AddedFace[]): AddedFace[] {
  const key = (face: AddedFace) => [face.family.toLowerCase(), face.style, face.weight].join();
  const replaced = new Set(added.map(key));
  return [...current.filter((face) => !replaced.has(key(face))), ...added];
}

export const writeAddedFonts = (faces: readonly AddedFace[]): string => faces.map((face) => `${fontFaceRule(face)}\n`).join('');

/** The families in the font list, each once, in the order they were added. */
export function addedFamilies(faces: readonly AddedFace[]): string[] {
  const out: string[] = [];
  for (const face of faces) if (!out.some((name) => sameName(name, face.family))) out.push(face.family);
  return out;
}

export const facesOf = (faces: readonly AddedFace[], family: string): AddedFace[] => faces.filter((face) => sameName(face.family, family));

/**
 * An artboard's template (the markup inside `<x-dc>`) with these rules in its
 * head: at the top of the first `<style>` in its `<helmet>`, else in a new
 * `<helmet>` after everything else, so no element moves and every address
 * stays as it was. The same text when it has them all.
 */
export function withFontFaces(template: string, rules: readonly string[]): string {
  const missing = rules.filter((rule) => !template.includes(rule));
  if (!missing.length) return template;
  const lines = missing.map((rule) => `${rule}\n`).join('');
  const helmet = /<helmet(?:\s[^>]*)?>([\s\S]*?)<\/helmet>/i.exec(template);
  const style = helmet && /<style(?:\s[^>]*)?>/i.exec(helmet[1]!);
  if (helmet && style) {
    const at = helmet.index + helmet[0].indexOf(helmet[1]!) + style.index + style[0].length;
    return `${template.slice(0, at)}\n${lines}${template.slice(at)}`;
  }
  const tail = /\s*$/.exec(template)!.index;
  return `${template.slice(0, tail)}\n<helmet><style>\n${lines}</style></helmet>${template.slice(tail)}`;
}

/** The font menu reads the aggregate list and any family files in this directory. */
export const FONT_DIRECTORY = 'added-fonts/';

export async function familyFile(family: string, present: ReadonlySet<string>): Promise<string> {
  const name = family.toLowerCase();
  const letters = [...encodeURIComponent(name)].filter(ch => /[a-z0-9-]/i.test(ch));
  const old = (letters.join('') + '-font').slice(-120).replace(/^-+/, '') + '.css';
  if (present.has(old)) return old;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name)));
  return Array.from(bytes.subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('') + '.css';
}

/** An import only rewrites families it touched. Keep any previously imported weights. */
export async function changedFamilies(faces: readonly AddedFace[], added: readonly AddedFace[], present: ReadonlySet<string>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const family of addedFamilies(added)) {
    const name = await familyFile(family, present);
    files.set(name, writeAddedFonts(facesOf(faces, family)));
  }
  return files;
}
