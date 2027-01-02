/**
 * What a list of many artifacts asks the disk for once instead of once for each of them: the installed types, an app's
 * profile, an artifact's record. An answer is kept only while the list is made. What is one artifact's own is read as
 * its turn comes; the types and the profiles are those of the list's start, and a change of them is told to the pages,
 * which ask for the list again.
 */

import { setImmediate as nextTurn } from 'node:timers/promises';

type Answers = Map<object, Map<string, unknown>>;

/** Set only while a pass runs, which is synchronous: nothing else of this process sees it. */
let answers: Answers | null = null;

/** Runs `work`, which must be synchronous: until it returns, {@link onceAPass} reads what is asked for again only once. */
export function inOnePass<T>(work: () => T, kept: Answers = new Map()): T {
  if (answers) return work();
  answers = kept;
  try {
    return work();
  } finally {
    answers = null;
  }
}

/**
 * `read()`, or what it answered for `owner`'s `key` earlier in the same pass. Outside a pass it always reads. The answer
 * is shared by all who ask in the pass: they must not change it.
 */
export function onceAPass<T>(owner: object, key: string, read: () => T): T {
  if (!answers) return read();
  let kept = answers.get(owner);
  if (!kept) answers.set(owner, (kept = new Map()));
  if (kept.has(key)) return kept.get(key) as T;
  const answer = read();
  kept.set(key, answer);
  return answer;
}

/** How long a list may hold the process before other requests get their turn. */
const TURN_MS = 12;

/**
 * `view` of each item, in order, as one pass taken in turns: requests that came in meanwhile (a page being opened) are
 * answered between two turns instead of after the whole list. An item whose view is `undefined` is left out.
 */
export async function viewsInTurns<T, V>(items: readonly T[], view: (item: T) => V | undefined, turnMs = TURN_MS): Promise<V[]> {
  const out: V[] = [];
  const kept: Answers = new Map();
  let next = 0;
  while (next < items.length) {
    if (next > 0) await nextTurn();
    inOnePass(() => {
      const until = performance.now() + turnMs;
      do {
        const seen = view(items[next++]!);
        if (seen !== undefined) out.push(seen);
      } while (next < items.length && performance.now() < until);
    }, kept);
  }
  return out;
}
