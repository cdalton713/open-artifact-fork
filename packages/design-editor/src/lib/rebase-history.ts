/**
 * Undo and redo steps carried over a change made elsewhere to one artboard.
 *
 * Every step holds the artboard before and after it. When somebody else's
 * version arrives, each of those is merged with it, newest first, so that
 * undoing takes back my change and leaves theirs. The first one that can't
 * be merged ends it: that step and all older ones lose their part in this
 * artboard, and say so when undo reaches them.
 */

import { createBoardMerger, type BoardMerger } from './merge-board.ts';
import { boardChanges, clearBoard, joinNotices, leaveOutBoard, type BoardHistory, type HistoryEntry } from './undo-steps.ts';

/** An artboard's source before and after somebody else's version was taken. */
export interface BoardRewrite {
  path: string;
  from: string;
  to: string;
}

/** Milliseconds for carrying steps on once one that added or removed elements was merged. */
const TIME_LIMIT = 500;
/** Lists rewritten within this many milliseconds of each other share the limit. */
const SHARED_WITHIN = 2000;

export type HistoryRebase = (list: HistoryEntry[], direction: 'undo' | 'redo', rewrite: BoardRewrite, merger?: BoardMerger) => HistoryEntry[];

/** Drops an artboard's part of every step, leaving word that it was edited elsewhere. */
export const forgetBoard = (list: HistoryEntry[], direction: 'undo' | 'redo', path: string): HistoryEntry[] =>
  joinNotices(list.flatMap((entry) => clearBoard(entry, path, direction) ?? []));

export function createHistoryRebase(now: () => number = () => performance.now()): HistoryRebase {
  let started = -Infinity;
  const start = (): number => {
    if (now() - started > SHARED_WITHIN) started = now();
    return started;
  };

  /** Merges the versions of one list as they are handed in, newest first; `null` from the first that can't be. */
  const carrier = ({ from, to }: BoardRewrite, merger: BoardMerger): ((source: string) => string | null) => {
    // The version merged last, and what became of it.
    let last = { was: from, is: to };
    // Set once a version with other elements was merged: the ones after it build on it.
    let since: number | null = null;
    let contested = false;
    let ended = false;
    return (source) => {
      if (ended) return null;
      if (source === last.was) return last.is;
      if (since !== null && (contested || now() - since > TIME_LIMIT)) {
        ended = true;
        return null;
      }
      let merged = since === null ? merger.edits(from, source, to) : merger.edits(last.was, source, last.is);
      if (!merged.ok && merged.wholeElements && !contested) {
        merged = merger.elements(last.was, source, last.is);
        if (merged.ok) since ??= start();
      }
      if (!merged.ok) {
        ended = true;
        return null;
      }
      contested ||= merged.contested;
      last = { was: source, is: merged.source };
      return last.is;
    };
  };

  return (list, direction, rewrite, merger = createBoardMerger()) => {
    const { path, from, to } = rewrite;
    const partOf = (entry: HistoryEntry): BoardHistory | undefined => boardChanges(entry).find((change) => change.path === path);
    if (from === to || !list.some(partOf)) return list;
    const carry = carrier(rewrite, merger);
    const out: HistoryEntry[] = [];
    for (const entry of list.toReversed()) {
      const part = partOf(entry);
      if (!part) {
        out.push(entry);
        continue;
      }
      let [before, after]: (string | null)[] = [null, null];
      if (direction === 'undo') {
        after = carry(part.after.source);
        before = carry(part.before.source);
      } else {
        before = carry(part.before.source);
        after = carry(part.after.source);
      }
      const next = before === null || after === null ? clearBoard(entry, path, direction)
        : before === after ? leaveOutBoard(entry, path)
        : replacePart(entry, { ...part, before: { source: before, pending: [] }, after: { source: after, pending: [] } });
      if (next) out.push(next);
    }
    return joinNotices(out.toReversed());
  };
}

const replacePart = (entry: HistoryEntry, part: BoardHistory): HistoryEntry => {
  if (entry.scope === 'board') return part;
  if (entry.scope === 'canvas') return entry;
  return { ...entry, changes: entry.changes.map((change) => (change.path === part.path ? part : change)) };
};
