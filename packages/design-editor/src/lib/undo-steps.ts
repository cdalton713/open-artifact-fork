/**
 * Undo steps of the document store, and how one step is gathered from
 * changes to `canvas.json` and several artboard files.
 *
 * A change the user sees as one action (delete elements on two artboards
 * and a note, move artboards with elements of others) touches several
 * files. While a step is open the store notes what each file looked like
 * before its first change; closing the step turns that into one entry.
 */

import type { Canvas } from '@openartifactsai/design-core';
import type { BoardOp } from './ops.ts';

/** An artboard file as undo sees it. */
export interface BoardState {
  source: string;
  pending: BoardOp[];
}

/** One artboard's change. */
export interface BoardHistory {
  scope: 'board';
  path: string;
  before: BoardState;
  after: BoardState;
  key?: string;
}

/** Changes to the canvas and artboard files taken back together. */
export interface FilesHistory {
  scope: 'files';
  label?: string;
  canvas: { before: Canvas; after: Canvas } | null;
  changes: BoardHistory[];
  /** Steps with the same key that follow each other join (a held arrow, a drag). */
  key?: string;
  /**
   * The step took content out of one file and put it in another: `into`
   * is the artboard that got it, `null` when it became one of its own.
   * One half alone could lose it, so the halves go together.
   */
  moves?: { into: string | null };
  /** Artboards the step can no longer take back, and why. Undo says so when it gets here. */
  cleared?: ClearedBoard[];
}

/** An artboard a step lost its part in: it was edited `outside` this tab, or went along with one that was. */
export interface ClearedBoard {
  path: string;
  why: 'outside' | 'lost';
}

/** One undo step. */
export type HistoryEntry =
  /** `label` names the action when undoing or redoing it is announced ("Crop undone."). */
  | { scope: 'canvas'; before: Canvas; after: Canvas; label?: string; upload?: string }
  | BoardHistory
  | { scope: 'boards'; changes: BoardHistory[] }
  | FilesHistory;

/** What an open step has noted: each file before its first change. */
export interface OpenStep {
  canvas: Canvas | null;
  boards: Map<string, BoardState>;
}

export const openStep = (): OpenStep => ({ canvas: null, boards: new Map() });

/** Notes an artboard before a change (only its first change counts). */
export function noteBoard(step: OpenStep, path: string, before: BoardState): void {
  if (!step.boards.has(path)) step.boards.set(path, before);
}

/** Notes the canvas before a change (only its first change counts). */
export function noteCanvas(step: OpenStep, before: Canvas): void {
  if (!step.canvas) step.canvas = before;
}

/**
 * The entry an open step closes into, given the files now; `null` when
 * nothing changed. Without a key the entry takes the simplest scope that
 * holds it; with one it is always `files`, so the next step with that key
 * can join it. So is a step that `moves` content between files.
 */
export function closeStep(
  step: OpenStep,
  now: { canvas: Canvas; board: (path: string) => BoardState | null },
  key?: string,
  moves?: FilesHistory['moves'],
): HistoryEntry | null {
  const changes: BoardHistory[] = [];
  for (const [path, before] of step.boards) {
    const after = now.board(path);
    if (after && after.source !== before.source) changes.push({ scope: 'board', path, before, after });
  }
  const canvas = step.canvas && step.canvas !== now.canvas ? { before: step.canvas, after: now.canvas } : null;
  if (!canvas && !changes.length) return null;
  if (key) return { scope: 'files', canvas, changes, key };
  if (moves) return { scope: 'files', canvas, changes, moves };
  if (canvas && !changes.length) return { scope: 'canvas', ...canvas };
  if (!canvas && changes.length === 1) return changes[0]!;
  if (!canvas) return { scope: 'boards', changes };
  return { scope: 'files', canvas, changes };
}

/**
 * `next` added onto `last` when they are steps of one action: the same
 * key, and every file `next` changed is where `last` left it. `null` when
 * they stay apart.
 */
export function joinSteps(last: HistoryEntry | undefined, next: HistoryEntry): FilesHistory | null {
  if (last?.scope !== 'files' || next.scope !== 'files' || !next.key || last.key !== next.key) return null;
  if (next.canvas && last.canvas && last.canvas.after !== next.canvas.before) return null;
  for (const change of next.changes) {
    const earlier = last.changes.find((step) => step.path === change.path);
    if (earlier && earlier.after.source !== change.before.source) return null;
  }
  const changes = last.changes.map((earlier) => {
    const later = next.changes.find((step) => step.path === earlier.path);
    return later ? { ...earlier, after: later.after } : earlier;
  });
  for (const change of next.changes) if (!last.changes.some((step) => step.path === change.path)) changes.push(change);
  const canvas = last.canvas && next.canvas ? { before: last.canvas.before, after: next.canvas.after } : (last.canvas ?? next.canvas);
  return { scope: 'files', canvas, changes, key: next.key };
}

/** The artboard changes of an entry. */
export function boardChanges(entry: HistoryEntry): BoardHistory[] {
  if (entry.scope === 'canvas') return [];
  return entry.scope === 'board' ? [entry] : entry.changes;
}

/** The canvas change of an entry. */
export function canvasChange(entry: HistoryEntry): { before: Canvas; after: Canvas } | null {
  if (entry.scope === 'canvas') return { before: entry.before, after: entry.after };
  return entry.scope === 'files' ? entry.canvas : null;
}

/** Whether an entry changes this artboard. */
export const touchesBoard = (entry: HistoryEntry, path: string): boolean => boardChanges(entry).some((step) => step.path === path);

/** An entry with only word of what it can't take back any more. */
export const isNotice = (entry: HistoryEntry): entry is FilesHistory & { cleared: ClearedBoard[] } =>
  entry.scope === 'files' && !entry.canvas && !entry.changes.length && Boolean(entry.cleared?.length);

/** `more` added to the artboards an entry has already lost, each named once. */
const addCleared = (known: readonly ClearedBoard[] = [], more: readonly ClearedBoard[]): ClearedBoard[] => {
  const cleared = [...known];
  for (const item of more) if (!cleared.some(({ path }) => path === item.path)) cleared.push(item);
  return cleared;
};

/** An entry without its change to this artboard; `null` when that was all of it. */
export function leaveOutBoard(entry: HistoryEntry, path: string): HistoryEntry | null {
  if (entry.scope === 'canvas') return entry;
  if (entry.scope === 'board') return entry.path === path ? null : entry;
  const changes = entry.changes.filter((change) => change.path !== path);
  if (changes.length === entry.changes.length) return entry;
  if (entry.scope === 'boards') return changes.length ? { ...entry, changes } : null;
  return changes.length || entry.canvas || entry.cleared?.length ? { ...entry, changes } : null;
}

/**
 * An entry that can no longer take back (or make again) its change to an
 * artboard edited elsewhere. The rest of it stays, except where that would
 * lose content the step moved: then only the half that brings it back stays.
 */
export function clearBoard(entry: HistoryEntry, path: string, direction: 'undo' | 'redo'): HistoryEntry {
  if (!touchesBoard(entry, path)) return entry;
  const all = boardChanges(entry);
  const { label, moves, cleared: known } = entry.scope === 'files' ? entry : { label: undefined, moves: undefined, cleared: undefined };
  // Undo brings moved content back everywhere but where it went; redo brings it there.
  const safe = (at: string | null): boolean => !moves || (moves.into !== null && (direction === 'undo' ? at !== moves.into : at === moves.into));
  const changes = all.filter((change) => change.path !== path && safe(change.path));
  const cleared = addCleared(known, [
    { path, why: 'outside' },
    ...all.filter((change) => change.path !== path && !changes.includes(change)).map((change): ClearedBoard => ({ path: change.path, why: 'lost' })),
  ]);
  return { scope: 'files', ...(label ? { label } : {}), canvas: safe(null) ? canvasChange(entry) : null, changes, cleared };
}

/** Neighbouring entries that are only notices, made one. */
export function joinNotices(list: HistoryEntry[]): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const entry of list) {
    const last = out.at(-1);
    if (last && isNotice(last) && isNotice(entry)) out[out.length - 1] = { ...last, cleared: addCleared(last.cleared, entry.cleared) };
    else out.push(entry);
  }
  return out;
}

/** The steps left once `told` was said: other notices do not say the same again. */
export const withoutNotice = (list: HistoryEntry[], told: readonly ClearedBoard[]): HistoryEntry[] =>
  list.flatMap((entry) => {
    if (!isNotice(entry)) return entry;
    const cleared = entry.cleared.filter(({ path }) => !told.some((item) => item.path === path));
    return cleared.length === entry.cleared.length ? entry : cleared.length ? { ...entry, cleared } : [];
  });

/** An entry whose notice was given. */
export function withoutCleared(entry: HistoryEntry): HistoryEntry {
  if (entry.scope !== 'files' || !entry.cleared) return entry;
  const { cleared: _, ...rest } = entry;
  return rest;
}
