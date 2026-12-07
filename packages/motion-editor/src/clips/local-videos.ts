/**
 * A film made elsewhere may name videos kept on that computer (`local:` refs). This page has no way to reach them,
 * so the person is told once which ones will not play here, rather than the scenes going quiet.
 */

import { toast } from '@openartifactsai/ui';
import { filmSource } from '../host/live-film.ts';
import { localVideoNames } from './media-kinds.ts';
import * as words from './words.ts';

/** Says so when the film names videos this page cannot play; again only when another such video turns up. */
export function watchLocalVideos(): () => void {
  const told = new Set<string>();
  const check = (): void => {
    const fresh = localVideoNames(filmSource.documents()).filter((name) => !told.has(name));
    if (fresh.length === 0) return;
    for (const name of fresh) told.add(name);
    toast.add({ title: words.localVideosTitle(fresh.length), description: words.localVideosDetail(fresh), type: 'warning', timeout: 0 });
  };
  check();
  return filmSource.subscribe(check);
}
