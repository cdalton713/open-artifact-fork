/**
 * The tabs the person deleted, remembered in this browser: when someone's offline edits bring one back, whoever deleted
 * it is told, on a page they open later too. An agent's delete is that of the person it works for.
 */

const KEY = 'oa-docs.own-deletions';
const MOST = 50;

export interface DeletionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The person, and the doc they have open. */
export interface DeletionScope {
  me: string;
  doc: string;
}

/** One for each tab, the last deleted last. */
type Deletion = [me: string, doc: string, tab: string];

function read(store: DeletionStore | undefined): Deletion[] {
  try {
    const kept: unknown = JSON.parse(store?.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((one): one is Deletion => Array.isArray(one) && one.length === 3 && one.every(part => typeof part === 'string')) : [];
  } catch {
    return [];
  }
}

export const ownDeletions = (store: DeletionStore | undefined, { me, doc }: DeletionScope): string[] => read(store).flatMap(one => (one[0] === me && one[1] === doc ? [one[2]] : []));

/** `own`: the person deleted the tab last; false when someone else did, or it is told. */
export function noteDeletion(store: DeletionStore | undefined, { me, doc }: DeletionScope, tab: string, own: boolean): void {
  const kept = read(store);
  const rest = kept.filter(one => !(one[0] === me && one[1] === doc && one[2] === tab));
  if (!own && rest.length === kept.length) return;
  try {
    store?.setItem(KEY, JSON.stringify([...rest, ...(own ? [[me, doc, tab]] : [])].slice(-MOST)));
  } catch {
    // Not kept: nothing is said when it comes back.
  }
}
