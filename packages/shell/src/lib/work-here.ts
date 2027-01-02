/**
 * What a site's Shell keeps of the computer an artifact's page came from (`WORK_HERE_PARAMS`), so the page can lead back
 * to a local copy there: the daemon's address and a key per artifact, in this browser, for the person signed in. Pure
 * but for the storage it is given.
 */
import { hereOrigin, USUAL_HERE, workLocalAddress, type WorkHere } from '@openartifactsai/protocol';

export const HERE_KEY = 'open-artifacts.here';
/** Keys kept, the oldest dropped first: one that is gone costs the person a press on the daemon's page. */
const KEYS_KEPT = 50;

interface Kept {
  user: string;
  origin: string;
  keys: Record<string, string>;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function kept(storage: Store, user: string): Kept | null {
  try {
    const raw = JSON.parse(storage.getItem(HERE_KEY) ?? 'null') as Partial<Kept> | null;
    const origin = hereOrigin(raw?.origin);
    return raw && raw.user === user && origin ? { user, origin, keys: raw.keys && typeof raw.keys === 'object' ? raw.keys : {} } : null;
  } catch {
    return null;
  }
}

/** Keeps where the page of artifact `id` came from; another computer's address, or another person, takes the place of what was there. */
export function keepHere(storage: Store, user: string, id: string, here: WorkHere): void {
  const was = kept(storage, user);
  const { [id]: _old, ...others } = was?.origin === here.origin ? was.keys : {};
  const keys = Object.fromEntries([...Object.entries(others), ...(here.key ? [[id, here.key]] : [])].slice(-KEYS_KEPT));
  try {
    storage.setItem(HERE_KEY, JSON.stringify({ user, origin: here.origin, keys } satisfies Kept));
  } catch {
    // No storage: this page knows it, the next one does not.
  }
}

/** The computer this browser came from last, and its key for artifact `id` when it gave one. */
export function hereFor(storage: Store, user: string, id: string): WorkHere | null {
  const was = kept(storage, user);
  if (!was) return null;
  const key = Object.hasOwn(was.keys, id) ? was.keys[id] : '';
  return { origin: was.origin, key: typeof key === 'string' ? key : '' };
}

/** What {@link usualWayHere} asks of the window. */
export interface HereView {
  readonly top: unknown;
  matchMedia(query: string): { readonly matches: boolean };
}

/**
 * The way to a local copy for a page that does not know this computer: the page a daemon has for artifact `id` at its
 * usual address, for a tab of its own. Whether one runs there cannot be known here. `null` where none does: on a phone or
 * a tablet, and in a frame, which other pages show.
 */
export function usualWayHere(view: HereView, id: string, hash = ''): string | null {
  if (view.top !== view || view.matchMedia('(hover: none) and (pointer: coarse)').matches) return null;
  return workLocalAddress(id, USUAL_HERE, hash);
}
