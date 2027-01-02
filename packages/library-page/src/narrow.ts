/**
 * The page in a narrow place, such as an agent app's side panel: what its home shows. The page measures its own width
 * (not the window's, and not a host's flag): below {@link NARROW_PAGE} pixels it lays itself out for the panel
 * (ArtifactsPage's `data-narrow`), and its template dialogs take the whole panel.
 */
import type { PageArtifact, TypeTile } from './library/routes.ts';
import { isBuiltin } from './gallery/logic.ts';

/** A page narrower than this many pixels is laid out for a side panel. */
export const NARROW_PAGE = 600;

/** Whether a page `width` pixels wide is narrow; a page not laid out yet (0) is not. */
export const isNarrow = (width: number): boolean => width > 0 && width < NARROW_PAGE;

/** How many artifacts the narrow home lists under Recent. */
export const RECENT_COUNT = 5;

/** How many types the narrow home offers as New chips before More…. */
export const CHIP_COUNT = 4;

/** When an artifact last changed: its files, else when it was opened, else made; 0 for none that parses. */
const changedAt = (artifact: Pick<PageArtifact, 'updatedAt' | 'openedAt' | 'createdAt'>): number => {
  for (const at of [artifact.updatedAt, artifact.openedAt, artifact.createdAt]) {
    const time = Date.parse(at);
    if (Number.isFinite(time)) return time;
  }
  return 0;
};

/** The artifacts changed last, the newest first: at most `count`, in the list's order where two changed at once. */
export function recentArtifacts<T extends Pick<PageArtifact, 'id' | 'updatedAt' | 'openedAt' | 'createdAt'>>(artifacts: readonly T[], count = RECENT_COUNT): T[] {
  return artifacts
    .map((artifact, at) => ({ artifact, at, time: changedAt(artifact) }))
    .sort((a, b) => b.time - a.time || a.at - b.at)
    .slice(0, Math.max(0, count))
    .map((x) => x.artifact);
}

/**
 * The New chips: `count` of the built-in types (of every tile, when none is), the ones the person has made most of
 * (the first ones given, for the rest), shown in the order given so that a chip keeps its place.
 */
export function newChips<T extends Pick<TypeTile, 'id' | 'scope'>>(tiles: readonly T[], artifacts: readonly Pick<PageArtifact, 'type'>[], count = CHIP_COUNT): T[] {
  const builtin = tiles.filter((tile) => isBuiltin(tile));
  const made = new Map<string, number>();
  for (const artifact of artifacts) made.set(artifact.type, (made.get(artifact.type) ?? 0) + 1);
  const picked = new Set(
    (builtin.length > 0 ? builtin : tiles)
      .map((tile, at) => ({ tile, at, made: made.get(tile.id) ?? 0 }))
      .sort((a, b) => b.made - a.made || a.at - b.at)
      .slice(0, Math.max(0, count))
      .map((x) => x.tile),
  );
  return (builtin.length > 0 ? builtin : tiles).filter((tile) => picked.has(tile));
}

/**
 * Sentences in a row, as one line: a space between them, none after one that ends in a full-width mark (Chinese and
 * Japanese sentences run on without one).
 */
export function sentences(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .reduce((line, part) => (!line ? part : /[\u3000-\u303f\uff00-\uffef]$/.test(line) ? line + part : `${line} ${part}`), '');
}
