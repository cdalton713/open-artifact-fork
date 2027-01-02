/** Copies of installed fonts, made once a font has been in use for a moment, so that other people see it too. */

import { isTooLarge, type FontAssets } from '@openartifactsai/editor-kit';
import { googleFontStylesheetUrl, lookupGoogleFont } from '@openartifactsai/ui';
import { usedFamilies } from '../lib/font-use.ts';
import { faceNamed, googleFont, webSafeFont } from '../lib/fonts.ts';
import { hasWholeCopy } from '../lib/missing-fonts.ts';
import { useDeck } from '../state/deck.ts';
import { plainestCopies, rewriteInstalledFace, withCopies } from './installed-face.ts';
import { installedFontsListed, localFonts, rememberInstalled, useInstalledFonts } from './installed-fonts.ts';
import { maybeSession } from './session.ts';

/** Trying one font after another leaves no copies behind: only one that stays this long is copied. */
const SETTLE_MS = 2000;
const RETRIES = 12;
const RETRY_MS = 10_000;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the deck still wants a copy: someone can edit it, text uses the font and no whole copy is there. */
function wantsCopy(family: string): boolean {
  const { index, slides, readOnly } = useDeck.getState();
  const face = faceNamed(index.faces, family);
  return !readOnly && face?.installed !== undefined && !hasWholeCopy(face) && usedFamilies(Object.values(slides).map((entry) => entry.slide)).has(family.toLowerCase());
}

/** Uploads that try again for a while, as long as the font is wanted. */
const patiently = (assets: FontAssets, family: string): FontAssets => ({
  ...(assets.maxBytes === undefined ? {} : { maxBytes: assets.maxBytes }),
  async upload(data, options) {
    for (let left = RETRIES; ; left -= 1) {
      try {
        return await assets.upload(data, options);
      } catch (error) {
        if (left === 0 || isTooLarge(error) || !wantsCopy(family)) throw error;
        await wait(RETRY_MS);
      }
    }
  },
});

let copying: Promise<unknown> = Promise.resolve();

/** Copies a family's files into the deck, one family after another. */
function copyFamily(family: string): Promise<boolean> {
  const run = copying.then(async () => {
    const assets = maybeSession()?.assets;
    if (!assets || !wantsCopy(family)) return false;
    const { kept } = await localFonts.copy(family, patiently(assets, family));
    return kept.length > 0 && wantsCopy(family) && rewriteInstalledFace(family, (face) => withCopies(face, plainestCopies(kept)));
  });
  copying = run.catch(() => {});
  return run.catch(() => false);
}

/** Whether a stylesheet loads here. */
function stylesheetLoads(href: string): Promise<boolean> {
  return new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    const settle = (loaded: boolean) => () => {
      link.remove();
      resolve(loaded);
    };
    link.onload = settle(true);
    link.onerror = settle(false);
    document.head.append(link);
  });
}

/** Links the font of that very name at Google Fonts, for one whose files cannot be kept. */
async function linkNamesake(family: string): Promise<void> {
  const name = faceNamed(useDeck.getState().index.faces, family)?.family;
  const font = await lookupGoogleFont(family).catch(() => undefined);
  if (!font || font.family !== name || !wantsCopy(family)) return;
  const href = googleFontStylesheetUrl(font.family, { weights: [400, 500, 600, 700] }, font);
  if ((await stylesheetLoads(href)) && wantsCopy(family)) rewriteInstalledFace(family, (face) => (face.installed?.length ? face : { family: face.family, href }));
}

const settling = new Map<string, Promise<void>>();
const showSettling = (): void => useInstalledFonts.setState({ settling: new Set(settling.keys()) });

/** After an installed font was chosen: keeps copies of it once it has stayed a moment, else finds it at Google Fonts. */
export function keepChosenFont(family: string): void {
  const key = family.toLowerCase();
  if (settling.has(key) || webSafeFont(family) || googleFont(family) || !wantsCopy(family)) return;
  rememberInstalled(family);
  const run = (async () => {
    if (await installedFontsListed()) {
      await wait(SETTLE_MS);
      if (await copyFamily(family)) return;
    }
    await linkNamesake(family);
  })().finally(() => {
    settling.delete(key);
    showSettling();
  });
  settling.set(key, run);
  showSettling();
}
