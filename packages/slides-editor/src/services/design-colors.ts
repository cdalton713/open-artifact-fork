/** The colors `project/deck.css` takes from the design systems installed in the deck (`withDesignColors`, slides-core). */

import { installedKey, normalizeTokens } from '@openartifactsai/design-system-core';
import { designColors, DS_DIR, undeclaredNames, withDesignColors, type DeckIndex, type DesignColors } from '@openartifactsai/slides-core';

export type ReadText = (path: string) => Promise<string | null | undefined>;

const TOKENS_FILE = '/tokens.json';

export function isTokensPath(path: string): boolean {
  return path.startsWith(DS_DIR) && path.endsWith(TOKENS_FILE);
}

/** Changes with the installed systems the colors come from. */
export function designColorKey(index: Pick<DeckIndex, 'designSystems'>): string {
  return installedKey(index.designSystems);
}

/** Whether the sheet leaves a color to the installed systems. */
export function usesDesignColors(css: string | null | undefined, index: Pick<DeckIndex, 'designSystems'>): css is string {
  return !!css && index.designSystems.length > 0 && undeclaredNames(css).length > 0;
}

/**
 * Each installed system's colors, in the index's order. Nothing is read for a sheet that declares every color it
 * uses; a system whose tokens cannot be read gives none.
 */
export async function readDesignColors(css: string | null | undefined, index: Pick<DeckIndex, 'designSystems'>, read: ReadText): Promise<DesignColors[]> {
  if (!usesDesignColors(css, index)) return [];
  const tables = await Promise.all(index.designSystems.map(async ({ namespace }): Promise<DesignColors | null> => {
    try {
      const text = await read(`${DS_DIR}${namespace}${TOKENS_FILE}`);
      return text ? designColors(normalizeTokens(JSON.parse(text)).tokens) : null;
    } catch {
      return null;
    }
  }));
  return tables.filter((table) => table !== null);
}

/** The sheet as the slides are read with it. */
export async function sheetWithDesignColors(css: string | undefined, index: Pick<DeckIndex, 'designSystems'>, read: ReadText): Promise<string | undefined> {
  return css && withDesignColors(css, await readDesignColors(css, index, read));
}
