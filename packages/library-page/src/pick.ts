/**
 * Choosing several artifacts on the page, to move, pin or delete them together: which can be chosen, what a click and
 * a Shift-click choose, and which are listed. Only what is listed stays chosen, so nothing off screen is deleted. Pure
 * functions, no DOM or React, so the tests run them in Node.
 */
import { artifactActs } from './access.ts';
import type { Listing } from './folders.ts';
import type { PageArtifact } from './library/routes.ts';

/** Whether an artifact can be chosen: the person's own, which they may both move and delete. */
export function canPick(artifact: Pick<PageArtifact, 'role'>): boolean {
  const acts = artifactActs(artifact);
  return acts.move && acts.delete;
}

/** What is chosen, and the artifact clicked last, where a Shift-click's range starts. */
export interface Picked {
  ids: readonly string[];
  from: string | null;
}

export const NOTHING_PICKED: Picked = { ids: [], from: null };

/**
 * A click on an artifact chooses it, or lets it go. With Shift (`range`), everything between the one clicked last and
 * this one, in `order` (the ids that can be chosen, as listed), becomes as this one becomes.
 */
export function pickClick(picked: Picked, id: string, order: readonly string[], range = false): Picked {
  const at = order.indexOf(id);
  if (at < 0) return picked;
  const on = !picked.ids.includes(id);
  const start = range && picked.from !== null ? order.indexOf(picked.from) : -1;
  const touched = new Set(start < 0 ? [id] : order.slice(Math.min(start, at), Math.max(start, at) + 1));
  const chosen = new Set(picked.ids);
  return { ids: order.filter((one) => (touched.has(one) ? on : chosen.has(one))), from: id };
}

/** What stays chosen when the list changes: what it still holds. The same object when nothing went. */
export function keepPicked(picked: Picked, order: readonly string[]): Picked {
  const listed = new Set(order);
  const ids = picked.ids.filter((id) => listed.has(id));
  const from = picked.from !== null && listed.has(picked.from) ? picked.from : null;
  return ids.length === picked.ids.length && from === picked.from ? picked : { ids, from };
}

/** The artifacts a view lists, top to bottom, with those of the folders that are open in place (`inside`). */
export function listedArtifacts(view: Listing, inside: (folder: string) => Listing | null = () => null): PageArtifact[] {
  if (view.kind === 'found') return view.artifacts;
  return view.entries.flatMap((entry) => {
    if (entry.kind === 'artifact') return [entry.artifact];
    const nested = inside(entry.folder.id);
    return nested ? listedArtifacts(nested, inside) : [];
  });
}
