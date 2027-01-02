/**
 * Fonts people add to a design, from a file or from the fonts installed on
 * their computer. The files are uploaded as assets and listed, one
 * `@font-face` rule each, in the project's font list; an artboard that uses
 * a family gets its rules too, so the page loads the font wherever it opens.
 */

import { create } from 'zustand';
import { createInstalledFonts, fontFormat, localFontAccess, sharedRefusal, splitRefusals, storeFontFile, type FontRefusal, type LocalFontAccess, type StoredFontFace } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { changedFamilies, FONT_DIRECTORY, ADDED_FONTS_FILE, addedFamilies, facesOf, fontFaceRule, fontRulesFor, readAddedFonts, withAddedFaces, writeAddedFonts, type AddedFace } from '../lib/font-files.ts';
import { artifactPath, maybeSession } from './session.ts';

interface AddedFontsState {
  faces: AddedFace[];
  loaded: boolean;
  access: LocalFontAccess;
  /** Installed families, once the page may see them. */
  installed: string[];
}

export const useAddedFonts = create<AddedFontsState>(() => ({ faces: [], loaded: false, access: 'unsupported', installed: [] }));

const installedFonts = createInstalledFonts((known) => useAddedFonts.setState(known));

const registered = new Set<string>();

/** Lets the editor's own menus and previews draw the added faces. */
function register(faces: readonly AddedFace[]): void {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  for (const face of faces) {
    const rule = fontFaceRule(face);
    if (registered.has(rule)) continue;
    registered.add(rule);
    const local = face.local ? `local("${face.local}"), ` : '';
    const loaded = new FontFace(face.family, `${local}url("${face.src}") format("${face.format}")`, { style: face.style, weight: face.weight, display: 'swap' });
    document.fonts.add(loaded);
    void loaded.load().catch(() => {});
  }
}

let loading: Promise<void> | null = null;
const existingKeys = new Set<string>();
const byName = (a: AddedFace, b: AddedFace): number => a.family.localeCompare(b.family);

/** Reads the project's font list once, and whether installed fonts can be listed. */
export function loadAddedFonts(): Promise<void> {
  loading ??= (async () => {
    const session = maybeSession();
    let faces: AddedFace[] = [];
    if (session) {
      const path = artifactPath(ADDED_FONTS_FILE);
      const directory = artifactPath(FONT_DIRECTORY);
      const files: string[] = await session.artifact.list().then(each => Object.keys(each), () => []);
      const families = files.filter(file => file.startsWith(directory) && file.endsWith('.css'));
      for (const file of families) existingKeys.add(file.slice(directory.length));
      const read = async (file: string): Promise<AddedFace[]> => readAddedFonts(await session.artifact.readText(file).catch(() => ''));
      const indexed = files.includes(path) ? await read(path) : [];
      faces = withAddedFaces((await Promise.all(families.map(read))).flat(), indexed).sort(byName);
    }
    register(faces);
    const access = await localFontAccess();
    useAddedFonts.setState({ faces, loaded: true, access });
    if (access === 'granted') await showInstalledFonts({ quiet: true });
  })();
  return loading;
}

export const addedFamilyNames = (faces: readonly AddedFace[]): string[] => addedFamilies(faces);

/** The rules an artboard needs to show this family; none for a family no one added. */
export const fontFacesFor = (family: string): string[] =>
  fontRulesFor(useAddedFonts.getState().faces, name => name.toLowerCase() === family.toLowerCase());

async function saveFaces(added: readonly AddedFace[]): Promise<void> {
  const session = maybeSession();
  if (!session) throw new Error('no session');
  await loadAddedFonts();
  const faces = withAddedFaces(useAddedFonts.getState().faces, added).sort(byName);
  const files = await changedFamilies(faces, added, existingKeys);
  const batch = Object.fromEntries([...files].map(([name, content]) => [artifactPath(FONT_DIRECTORY + name), { content }]));
  batch[artifactPath(ADDED_FONTS_FILE)] = { content: writeAddedFonts(faces) };
  await session.artifact.publish(batch);
  for (const name of files.keys()) existingKeys.add(name);
  register(added);
  useAddedFonts.setState({ faces });
}

const addedFace = ({ mime, ...face }: StoredFontFace): AddedFace => ({ ...face, format: fontFormat(mime) });

/** Says how adding went: the families now in the Font menu, and why any file was left out. */
function report(families: readonly string[], refused: readonly FontRefusal[]): void {
  if (families.length > 1) toast.add({ title: fontsAddedMessage(families.length) });
  const reason = sharedRefusal(refused);
  if (reason) toast.add({ title: refusalMessage(reason, refused.length), ...(reason === 'failed' ? { type: 'error' } : {}) });
}

let pendingWrite: Promise<void> = Promise.resolve();

/** Each import merges with the last completed family write, including concurrent uploads. */
async function keepFaces(faces: readonly StoredFontFace[]): Promise<FontRefusal[]> {
  if (!faces.length) return [];
  const run = pendingWrite.then(() => saveFaces(faces.map(addedFace)));
  pendingWrite = run.catch(() => {});
  return run.then(
    () => [],
    () => faces.map((): FontRefusal => 'failed'),
  );
}

/** Adds font files; returns the families they hold. */
export async function addFontFiles(files: readonly File[], known: readonly string[]): Promise<string[]> {
  const names = [...known, ...addedFamilies(useAddedFonts.getState().faces)];
  const assets = maybeSession()?.assets;
  const { kept, refused } = splitRefusals(await Promise.all(files.map((file) => storeFontFile(file, assets, { known: names }).catch((): FontRefusal => 'failed'))));
  const lost = await keepFaces(kept);
  const families = lost.length ? [] : addedFamilies(kept.map(addedFace));
  report(families, [...refused, ...lost]);
  return families;
}

/** Asks to list installed fonts; says so when the page may not, unless `quiet`. */
export async function showInstalledFonts(options: { quiet?: boolean } = {}): Promise<boolean> {
  if (useAddedFonts.getState().access === 'unsupported') return false;
  const listed = await installedFonts.list();
  if (!listed && !options.quiet) toast.add({ title: uiText('This page isn\u2019t allowed to see your fonts. To find one, type its full name.') });
  return listed;
}

/** Whether this family is installed here, once installed fonts are listed. */
export const isInstalledFamily = (family: string): boolean => installedFonts.has(family);

/** Whether installed fonts are listed, so a family missing from the list is known to be missing. */
export const installedListed = (): boolean => installedFonts.listed();

/** Whether the design carries this family's files. */
export const isAddedFamily = (family: string): boolean => facesOf(useAddedFonts.getState().faces, family).length > 0;

/**
 * Copies an installed family's normal and italic faces into the design, so
 * everyone who opens it sees the font. Returns false when nothing was copied.
 */
export async function copyInstalledFamily(family: string): Promise<boolean> {
  const { kept, refused } = await installedFonts.copy(family, maybeSession()?.assets);
  const lost = await keepFaces(kept);
  report([], [...refused, ...lost]);
  return kept.length > 0 && !lost.length;
}

export function fontsAddedMessage(count: number): string {
  return count === 1 ? uiText('1 font added to the Font menu.') : uiFormat`${count} fonts added to the Font menu.`;
}

export function refusalMessage(reason: FontRefusal, count: number): string {
  if (reason === 'not-a-font') {
    return count === 1 ? uiText('One file can\u2019t be used. Add a .ttf, .otf, .woff, or .woff2 font.') : uiFormat`${count} files can\u2019t be used. Add .ttf, .otf, .woff, or .woff2 fonts.`;
  }
  if (reason === 'too-large') {
    return count === 1
      ? uiText('One font file is over the 32 MB limit. Try its .woff2 version, which is smaller.')
      : uiFormat`${count} font files are over the 32 MB limit. Try their .woff2 versions, which are smaller.`;
  }
  return count === 1 ? uiText('One font file couldn\u2019t be added. Try again, or try another file.') : uiFormat`${count} font files couldn\u2019t be added. Try again, or try other files.`;
}
