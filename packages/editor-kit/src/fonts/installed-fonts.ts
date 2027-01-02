/**
 * The fonts installed on this computer: whether the page may list them, the
 * list, and copies of their files. An editor supplies where a copy goes and
 * hears when what is known changes.
 */

import { cleanFamily, faceFromFileName, faceOfFile, FONT_FILE_LIMIT, fontExtension, fontMime, isPostScriptName, type FontFileFace, type FontMime, type FontRefusal } from './font-files.ts';

/** Whether this page may list the fonts installed here. */
export type LocalFontAccess = 'unsupported' | 'prompt' | 'granted' | 'denied';

/** A face the browser lists. */
interface ListedFace {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
  blob(): Promise<Blob>;
}

type FontWindow = Window & { queryLocalFonts?: () => Promise<ListedFace[]> };

/** A font file kept as an asset. */
export interface StoredFontFace extends FontFileFace {
  src: string;
  mime: FontMime;
  /** The installed face's PostScript name. */
  local?: string;
}

/** Where font files are kept. */
export interface FontAssets {
  upload(data: Blob, options: { name: string }): Promise<{ url: string }>;
  maxBytes?: number;
}

/** Whether a store turned a file away for its size, so that trying again is no use. */
export function isTooLarge(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'too_large' || code === 'too-large';
}

const isRefusal = <T>(result: T | FontRefusal): result is FontRefusal => typeof result === 'string';

async function store(assets: FontAssets | null | undefined, data: Blob, name: string): Promise<{ src: string } | FontRefusal> {
  if (!assets) return 'failed';
  if (data.size > Math.min(FONT_FILE_LIMIT, assets.maxBytes ?? FONT_FILE_LIMIT)) return 'too-large';
  try {
    return { src: (await assets.upload(data, { name })).url };
  } catch (error) {
    return isTooLarge(error) ? 'too-large' : 'failed';
  }
}

/** What some results hold: the ones that worked, and why the others did not. */
export function splitRefusals<T extends object>(results: readonly (T | FontRefusal)[]): { kept: T[]; refused: FontRefusal[] } {
  return { kept: results.filter((one): one is T => !isRefusal(one)), refused: results.filter(isRefusal) };
}

/**
 * Checks a font file someone chose and keeps it. `known` are family names to
 * recognise in a file's name; `named` can turn the family into one the editor
 * can use, or null when there is none.
 */
export async function storeFontFile(
  file: File,
  assets: FontAssets | null | undefined,
  { known, named = (family) => family || null }: { known: readonly string[]; named?: (family: string) => string | null },
): Promise<StoredFontFace | FontRefusal> {
  if (file.size > FONT_FILE_LIMIT) return 'too-large';
  const data = await file.arrayBuffer();
  const mime = fontMime(new Uint8Array(data, 0, Math.min(4, data.byteLength)));
  if (!mime) return 'not-a-font';
  const usable = await new FontFace('font-check', data).load().then(() => true, () => false);
  if (!usable) return 'not-a-font';
  const face = faceOfFile(file.name, mime, data, known);
  if (!face.family) return 'not-a-font';
  const family = named(face.family);
  if (!family) return 'name';
  const kept = await store(assets, new Blob([data], { type: mime }), file.name);
  return isRefusal(kept) ? kept : { ...face, family, src: kept.src, mime };
}

/** Whether the page may list installed fonts, as far as it can tell without asking. */
export async function localFontAccess(): Promise<LocalFontAccess> {
  if (typeof window === 'undefined' || !(window as FontWindow).queryLocalFonts) return 'unsupported';
  try {
    const status = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
    return status.state === 'granted' ? 'granted' : status.state === 'denied' ? 'denied' : 'prompt';
  } catch {
    return 'prompt';
  }
}

/** What is known of the installed fonts. */
export interface InstalledFontList {
  access: LocalFontAccess;
  /** Family names in alphabetical order; empty until the page may see them. */
  installed: string[];
}

export interface InstalledFonts {
  /** Lists the fonts, which may ask the person first; false when the page may not see them. */
  list(): Promise<boolean>;
  /** Whether the list was read, so that a family missing from it is known to be missing. */
  listed(): boolean;
  has(family: string): boolean;
  /** Keeps copies of a family's normal and italic faces. A face in a collection (.ttc) has no file of its own and is left out. */
  copy(family: string, assets: FontAssets | null | undefined): Promise<{ kept: StoredFontFace[]; refused: FontRefusal[] }>;
}

/** The fonts installed here; `changed` hears each time more is known. */
export function createInstalledFonts(changed: (known: Partial<InstalledFontList>) => void): InstalledFonts {
  let faces: ListedFace[] = [];
  const of = (family: string) => faces.filter((face) => face.family.toLowerCase() === family.toLowerCase());

  const copyFace = async (face: ListedFace, family: string, assets: FontAssets | null | undefined): Promise<StoredFontFace | FontRefusal | null> => {
    const file = await face.blob().catch(() => null);
    if (!file) return 'failed';
    const mime = fontMime(new Uint8Array(await file.slice(0, 4).arrayBuffer()));
    if (!mime) return null;
    const { style, weight } = faceFromFileName(`x-${face.style.replace(/\s+/g, '')}`, []);
    const kept = await store(assets, file, `${face.postscriptName || face.fullName}.${fontExtension(mime)}`);
    if (isRefusal(kept)) return kept;
    return { family: cleanFamily(family), style, weight, src: kept.src, mime, ...(isPostScriptName(face.postscriptName) ? { local: face.postscriptName } : {}) };
  };

  return {
    async list() {
      const query = (window as FontWindow).queryLocalFonts;
      if (!query) return false;
      faces = await query().catch(() => []);
      if (!faces.length) {
        changed({ access: await localFontAccess() });
        return false;
      }
      const installed = [...new Set(faces.map((face) => face.family))].sort((a, b) => a.localeCompare(b));
      changed({ access: 'granted', installed });
      return true;
    },
    listed: () => faces.length > 0,
    has: (family) => of(family).length > 0,
    async copy(family, assets) {
      const results: (StoredFontFace | FontRefusal)[] = [];
      for (const face of of(family)) {
        const result = await copyFace(face, family, assets);
        if (result) results.push(result);
      }
      return splitRefusals(results);
    },
  };
}
