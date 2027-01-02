/**
 * The document store: `canvas.json`, every artboard source, the undo
 * history and what has reached the server.
 *
 * Paths here are project paths (`Main.dc.html`, `canvas.json`); the
 * artifact API uses `project/<path>`.
 *
 * Saving works on three numbers per artboard: `source` (what the viewer
 * sees), `saved` (what the server holds, with its `hash`) and `pending`
 * (the operations that turn `saved` into `source`). Pending operations are
 * what lets a remote change be merged instead of overwritten: take their
 * version, replay ours on top. Undo steps are carried over it the same way
 * (lib/rebase-history.ts).
 */

import { create } from 'zustand';
import { emptyCanvas, jsonEqual, mergeCanvas, parseCanvas, type Canvas, type CanvasNote } from '@openartifactsai/design-core';
import { roomRefusal } from '../lib/canvas-room.ts';
import { createBoardMerger, type BoardMerger } from '../lib/merge-board.ts';
import { applyOp, replayOps, type BoardOp, type OpResult } from '../lib/ops.ts';
import { createHistoryRebase, forgetBoard } from '../lib/rebase-history.ts';
import {
  boardChanges,
  canvasChange,
  closeStep,
  isNotice,
  joinSteps,
  noteBoard,
  noteCanvas,
  openStep,
  withoutCleared,
  withoutNotice,
  type BoardHistory,
  type FilesHistory,
  type HistoryEntry,
  type OpenStep,
} from '../lib/undo-steps.ts';

export type { HistoryEntry } from '../lib/undo-steps.ts';

/** One artboard file. */
export interface BoardDoc {
  /** Current source; `null` while the file has not arrived yet. */
  source: string | null;
  /** Source the server holds. */
  saved: string | null;
  /** Hash of `saved` on the server; `null` when the server has no such file. */
  hash: string | null;
  /** Unsaved operations, oldest first. */
  pending: BoardOp[];
}

/** Save state shown in the toolbar. */
export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'offline' | 'readonly';

/** Longest undo history kept. */
const HISTORY_LIMIT = 200;

export interface DocumentState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  title: string;
  readOnly: boolean;
  canvas: Canvas;
  /** The canvas the server holds (base of the three-way merge). */
  canvasSaved: Canvas;
  canvasHash: string | null;
  /** `canvas.json` could not be parsed; the editor shows the error and does not overwrite it. */
  canvasError: string | null;
  boards: Record<string, BoardDoc>;
  /** Artboards this tab deleted, not yet deleted on the server. */
  trash: string[];
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  /** Hand edits made in this tab (reported in the view context). */
  edits: number;
  save: SaveState;
  /** Bumped on every local change; the sync service saves after it. */
  revision: number;
  /** Canvas before the current gesture (drag, resize), if one is running. */
  gesture: Canvas | null;
}

export interface DocumentActions {
  /** Loads the project. */
  load(input: { title: string; readOnly: boolean; canvas: { text: string | null; hash: string | null }; boards: Record<string, { text: string; hash: string }> }): void;
  fail(message: string): void;
  /**
   * Applies an edit to an artboard; returns `null` when it does not apply.
   * Consecutive edits with the same `coalesce` key share one undo step.
   */
  /** `silent`: kept out of undo (bookkeeping the person didn't do, such as a request mark). */
  editBoard(path: string, op: BoardOp, options?: { coalesce?: string; silent?: boolean }): OpResult | null;
  /**
   * Runs `run` as one undo step: whatever it changes in the canvas and the
   * artboard files is taken back together. Steps with the same `key` that
   * follow each other join (a held arrow key). `run` must not wait: the
   * step closes when it returns. A step inside a step joins the outer one.
   * During a gesture the canvas part stays with the gesture. `run` may
   * call `cancel` to take back the artboard and canvas changes it made
   * (not artboards it created or deleted); no step is recorded then.
   * `moves`: the step takes content out of one file and puts it in another.
   */
  transact<T>(run: (cancel: () => void) => T, options?: { key?: string; label?: string; moves?: FilesHistory['moves'] }): T;
  /** Changes the canvas. Outside a gesture each call is one undo step. */
  /** `label` names the step for undo and redo announcements ("Crop" → "Crop undone."). */
  updateCanvas(recipe: (canvas: Canvas) => Canvas, label?: string): void;
  /** Reserve a place in undo before any media or URL can be saved. */
  reserveUpload(label: string): string;
  finishUpload(id: string, note: CanvasNote | null): 'placed' | 'undone' | 'discarded';
  /** Starts coalescing canvas changes into one undo step. */
  beginGesture(): void;
  /** Ends the gesture, recording one undo step when something changed. */
  endGesture(): void;
  /** Adds a new artboard file and its canvas entry. */
  createBoard(path: string, source: string, entry: Canvas['boards'][string]): void;
  /** Removes artboards from the canvas and deletes their files on save. */
  deleteBoards(paths: readonly string[]): void;
  editBoards(paths: readonly string[], op: BoardOp): number;
  /**
   * Takes back the last step and returns it, `cleared` naming the artboards
   * it could not take back. A step that is only that notice changes nothing.
   */
  undoLast(): HistoryEntry | null;
  redoLast(): HistoryEntry | null;
  /** Someone else changed an artboard: take theirs with our unsaved changes on top, and carry our undo steps over. Returns dropped count. */
  remoteBoard(path: string, text: string | null, hash: string | null, lost?: (ops: BoardOp[]) => void, ours?: 'keep' | 'discard'): number;
  /** Someone else changed the canvas: three-way merge. */
  remoteCanvas(text: string | null, hash: string | null): void;
  /** A save went through. */
  acknowledge(sent: SentBatch, hashes: Record<string, string | null>): void;
  setSave(save: SaveState): void;
  setTitle(title: string): void;
}

/** What one save sent, to reconcile when it returns. */
export interface SentBatch {
  canvas: { canvas: Canvas; text: string } | null;
  boards: Record<string, { source: string; pendingCount: number; operations?: readonly BoardOp[] }>;
  deleted: string[];
}

const parse = (text: string | null) => text === null ? { canvas: emptyCanvas(), error: null } : parseCanvas(text);

/** Removing a pending step would discard the corresponding file when it arrives. */
function trimHistory(list: HistoryEntry[]): HistoryEntry[] {
  if (list.length <= HISTORY_LIMIT) return list;
  const waiting = (entry: HistoryEntry) => entry.scope === 'canvas' && entry.upload;
  let excess = list.length - HISTORY_LIMIT - list.filter(waiting).length;
  if (excess <= 0) return list;
  return list.filter(entry => waiting(entry) || --excess < 0);
}

const push = (list: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] => trimHistory([...list, entry]);

/** The step `transact` has open, if any. Changes made while it is open push no entries of their own. */
let step: OpenStep | null = null;
/** The open step is to be taken back when it closes. */
let cancelled = false;
const cancelStep = (): void => {
  if (step) cancelled = true;
};

/** Notes the canvas for the open step (the gesture keeps it while one runs). */
const noteCanvasFor = (state: DocumentState): void => {
  if (step && !state.gesture) noteCanvas(step, state.canvas);
};

export const useDocument = create<DocumentState & DocumentActions>()((set, get) => ({
  status: 'loading',
  error: null,
  title: '',
  readOnly: false,
  canvas: emptyCanvas(),
  canvasSaved: emptyCanvas(),
  canvasHash: null,
  canvasError: null,
  boards: {},
  trash: [],
  undo: [],
  redo: [],
  edits: 0,
  save: 'saved',
  revision: 0,
  gesture: null,

  load({ title, readOnly, canvas, boards }) {
    const parsed = parse(canvas.text);
    const docs: Record<string, BoardDoc> = {};
    for (const [path, file] of Object.entries(boards)) docs[path] = { source: file.text, saved: file.text, hash: file.hash, pending: [] };
    set({
      status: 'ready',
      title: parsed.canvas.title || title,
      readOnly,
      canvas: parsed.canvas,
      canvasSaved: parsed.canvas,
      canvasHash: canvas.hash,
      canvasError: parsed.error,
      boards: docs,
      save: readOnly ? 'readonly' : 'saved',
    });
  },

  fail(message) {
    set({ status: 'error', error: message });
  },

  editBoard(path, op, options = {}) {
    const state = get();
    const board = state.boards[path];
    if (state.readOnly || !board?.source) return null;
    const result = applyOp(board.source, op);
    if (!result || result.source === board.source) return result;
    const after = { source: result.source, pending: [...board.pending, op] };
    if (options.silent) {
      set({ boards: { ...state.boards, [path]: { ...board, ...after } }, edits: state.edits + 1, revision: state.revision + 1 });
      return result;
    }
    if (step) {
      noteBoard(step, path, { source: board.source, pending: board.pending });
      set({ boards: { ...state.boards, [path]: { ...board, ...after } }, edits: state.edits + 1, revision: state.revision + 1 });
      return result;
    }
    const last = state.undo[state.undo.length - 1];
    const merge = options.coalesce && last?.scope === 'board' && last.path === path && last.key === options.coalesce && last.after.source === board.source;
    const before = merge ? last.before : { source: board.source, pending: board.pending };
    const entry: HistoryEntry = { scope: 'board', path, before, after, ...(options.coalesce ? { key: options.coalesce } : {}) };
    set({
      boards: { ...state.boards, [path]: { ...board, ...after } },
      undo: merge ? [...state.undo.slice(0, -1), entry] : push(state.undo, entry),
      redo: [],
      edits: state.edits + 1,
      revision: state.revision + 1,
    });
    return result;
  },

  transact(run, options = {}) {
    // A step inside a step joins it; cancelling it cancels the outer one.
    if (step) return run(cancelStep);
    const open = openStep();
    step = open;
    cancelled = false;
    try {
      return run(cancelStep);
    } finally {
      step = null;
      const state = get();
      if (cancelled) {
        cancelled = false;
        // Everything the step changed goes back; there is nothing to undo.
        const boards = { ...state.boards };
        for (const [path, before] of open.boards) if (boards[path]) boards[path] = { ...boards[path]!, ...before };
        set({ boards, ...(open.canvas ? { canvas: open.canvas } : {}), revision: state.revision + 1 });
      } else {
        const change = closeStep(open, { canvas: state.canvas, board: (path) => (state.boards[path]?.source != null ? { source: state.boards[path]!.source!, pending: state.boards[path]!.pending } : null) }, options.key, options.moves);
        if (change) {
          const entry: HistoryEntry = options.label && change.scope === 'canvas' ? { ...change, label: options.label }
            : options.label && change.scope === 'files' ? { ...change, label: options.label }
            : options.label && change.scope === 'board' ? { scope: 'files', label: options.label, changes: [change], canvas: null }
            : options.label && change.scope === 'boards' ? { scope: 'files', label: options.label, changes: change.changes, canvas: null }
            : change;
          const joined = joinSteps(state.undo[state.undo.length - 1], entry);
          set({ undo: joined ? [...state.undo.slice(0, -1), joined] : push(state.undo, entry), redo: [] });
        }
      }
    }
  },

  updateCanvas(recipe, label) {
    const state = get();
    if (state.readOnly || state.canvasError) return;
    const next = recipe(state.canvas);
    if (next === state.canvas) return;
    noteCanvasFor(state);
    set({
      canvas: next,
      ...(state.gesture || step ? {} : { undo: push(state.undo, { scope: 'canvas', before: state.canvas, after: next, ...(label ? { label } : {}) }), redo: [] }),
      revision: state.revision + 1,
    });
  },

  reserveUpload(label) {
    const { canvas, undo } = get();
    const upload = 'n' + crypto.getRandomValues(new Uint32Array(3)).join('');
    set({ undo: push(undo, { scope: 'canvas', before: canvas, after: canvas, label, upload }), redo: [] });
    return upload;
  },

  finishUpload(id, note) {
    const { undo, redo, canvas, readOnly, canvasError, revision } = get();
    const pending = (step: HistoryEntry) => step.scope === 'canvas' && step.upload === id;
    const placed = undo.some(pending);
    if (!placed && !redo.some(pending)) return 'discarded';
    if (!note || readOnly || canvasError || canvas.notes[id] || (placed && roomRefusal(canvas, 1, 'redo'))) {
      set({ undo: undo.filter(entry => !pending(entry)), redo: redo.filter(entry => !pending(entry)) });
      return 'discarded';
    }
    // The drop keeps its position among edits made while the file was in flight.
    const after = { ...canvas, notes: { ...canvas.notes, [id]: note } };
    const settle = (entry: HistoryEntry): HistoryEntry => entry.scope === 'canvas' && entry.upload === id
      ? { scope: 'canvas', before: canvas, after, label: entry.label }
      : entry;
    if (placed) {
      set({ canvas: after, undo: trimHistory(undo.map(settle)), revision: revision + 1 });
      return 'placed';
    }
    set({ redo: trimHistory(redo.map(settle)) });
    return 'undone';
  },

  beginGesture() {
    if (!get().gesture) set({ gesture: get().canvas });
  },

  endGesture() {
    const { gesture, canvas, undo } = get();
    if (!gesture) return;
    set({ gesture: null, ...(gesture !== canvas ? { undo: push(undo, { scope: 'canvas', before: gesture, after: canvas }), redo: [] } : {}) });
  },

  createBoard(path, source, entry) {
    const state = get();
    if (state.readOnly) return;
    const existing = state.boards[path];
    const canvas: Canvas = {
      ...state.canvas,
      boards: { ...state.canvas.boards, [path]: entry },
      order: [...state.canvas.order.filter((p) => p !== path), path],
    };
    noteCanvasFor(state);
    set({
      boards: { ...state.boards, [path]: { source, saved: existing?.saved ?? null, hash: existing?.hash ?? null, pending: [] } },
      canvas,
      trash: state.trash.filter((p) => p !== path),
      ...(step ? {} : { undo: push(state.undo, { scope: 'canvas', before: state.canvas, after: canvas }), redo: [] }),
      edits: state.edits + 1,
      revision: state.revision + 1,
    });
  },

  deleteBoards(paths) {
    const state = get();
    if (state.readOnly || paths.length === 0) return;
    const boards = { ...state.canvas.boards };
    for (const path of paths) delete boards[path];
    const canvas: Canvas = { ...state.canvas, boards, order: state.canvas.order.filter((p) => !paths.includes(p)) };
    if (canvas.cover && !Object.hasOwn(boards, canvas.cover)) delete canvas.cover;
    noteCanvasFor(state);
    set({
      canvas,
      trash: [...new Set([...state.trash, ...paths])],
      ...(step ? {} : { undo: push(state.undo, { scope: 'canvas', before: state.canvas, after: canvas }), redo: [] }),
      edits: state.edits + 1,
      revision: state.revision + 1,
    });
  },

  editBoards(paths, op) {
    const state = get();
    if (state.readOnly) return 0;
    const boards = { ...state.boards };
    const changes: BoardHistory[] = [];
    for (const path of paths) {
      const board = boards[path];
      if (!board?.source) continue;
      const result = applyOp(board.source, op);
      if (!result || result.source === board.source) continue;
      const after = { source: result.source, pending: [...board.pending, op] };
      boards[path] = { ...board, ...after };
      if (step) noteBoard(step, path, { source: board.source, pending: board.pending });
      changes.push({ scope: 'board', path, before: { source: board.source, pending: board.pending }, after });
    }
    if (changes.length) set({ boards, ...(step ? {} : { undo: push(state.undo, { scope: 'boards', changes }), redo: [] }), edits: state.edits + 1, revision: state.revision + 1 });
    return changes.length;
  },

  undoLast() {
    return takeStep('undo');
  },

  redoLast() {
    return takeStep('redo');
  },

  remoteBoard(path, text, hash, lost, ours = 'keep') {
    const state = get();
    const board = state.boards[path];
    if (text === null) {
      if (!board) return 0;
      const keep = ours === 'keep' && unsavedEdits(board) > 0;
      set({ boards: { ...state.boards, [path]: { ...board, saved: null, hash: null, ...(keep ? {} : { source: null, pending: [] }) } } });
      return 0;
    }
    const merger = createBoardMerger();
    const taken = ours === 'keep' && board ? withUnsaved(board, text, merger) : { source: text, pending: [], lost: [], ahead: false };
    if (taken.lost.length) lost?.(taken.lost);
    const from = board?.source ?? null;
    // Our whole-file edit stands over their version: taking it back would take theirs too.
    const covered = from === taken.source && from !== text && taken.pending.some((op) => op.kind === 'source');
    const carry = (list: HistoryEntry[], direction: 'undo' | 'redo'): HistoryEntry[] => {
      if (from === text) return list;
      if (from === null || ours === 'discard' || covered) return forgetBoard(list, direction, path);
      return rebaseHistory(list, direction, { path, from, to: taken.source }, merger);
    };
    set({
      boards: { ...state.boards, [path]: { source: taken.source, saved: text, hash, pending: taken.pending } },
      // A file of a deleted artboard written again is theirs now: the next save must not delete it.
      ...(state.trash.includes(path) ? { trash: state.trash.filter((entry) => entry !== path) } : {}),
      undo: carry(state.undo, 'undo'),
      redo: carry(state.redo, 'redo'),
      ...(taken.ahead ? { revision: state.revision + 1 } : {}),
    });
    return taken.lost.length;
  },

  remoteCanvas(text, hash) {
    const state = get();
    const parsed = parse(text);
    if (parsed.error) {
      set({ canvasError: parsed.error, canvasHash: hash });
      return;
    }
    const dirty = state.canvas !== state.canvasSaved;
    const canvas = dirty ? mergeCanvas(state.canvasSaved, state.canvas, parsed.canvas) : parsed.canvas;
    set({
      canvas,
      canvasSaved: parsed.canvas,
      canvasHash: hash,
      canvasError: null,
      title: parsed.canvas.title || state.title,
      ...(dirty ? { revision: state.revision + 1 } : {}),
    });
  },

  acknowledge(sent, hashes) {
    const state = get();
    const boards = { ...state.boards };
    for (const [path, { source, pendingCount, operations }] of Object.entries(sent.boards)) {
      const board = boards[path];
      if (!board || !(path in hashes)) continue;
      // Undo can replace the pending prefix while this save travels.
      const matches = !operations || operations.every((op, index) => board.pending[index] === op);
      const pending = matches ? board.pending.slice(pendingCount) : board.pending;
      boards[path] = { ...board, saved: source, hash: hashes[path] ?? null, pending };
    }
    for (const path of sent.deleted) {
      const board = boards[path];
      if (board) boards[path] = { ...board, saved: null, hash: null };
    }
    // A deleted artboard stays in the trash, now with no hash: until it is back on the canvas its
    // source (kept for undo) is not written again. Before, it left the trash and the next save wrote it back.
    set({
      boards,
      ...(sent.canvas && 'canvas.json' in hashes ? { canvasSaved: sent.canvas.canvas, canvasHash: hashes['canvas.json'] ?? null } : {}),
    });
  },

  setSave(save) {
    if (get().save !== save) set({ save });
  },

  setTitle(title) {
    set({ title });
  },
}));

const rebaseHistory = createHistoryRebase();

/** Changes of ours in an artboard that have not been saved, at least one when it differs from what was. */
export function unsavedEdits(board: BoardDoc): number {
  if (board.saved === null) return board.pending.length;
  return board.source === null || board.source === board.saved ? 0 : Math.max(1, board.pending.length);
}

/**
 * Their version of an artboard with our unsaved changes on it. The pending
 * operations are applied again when they are what makes our source out of
 * the saved one; after an undo they may not be, and the files are merged.
 * `lost`: what no longer applies. `ahead`: there is something to save.
 */
function withUnsaved(board: BoardDoc, text: string, merger: BoardMerger): { source: string; pending: BoardOp[]; lost: BoardOp[]; ahead: boolean } {
  const { source, saved, pending } = board;
  if (source === null || source === text || !unsavedEdits(board)) return { source: text, pending: [], lost: [], ahead: false };
  if (saved === null || (pending.length > 0 && replayOps(saved, pending).source === source)) {
    if (saved !== null && pending.some(op => ['move', 'words', 'richText', 'text'].includes(op.kind))) {
      const relocated = merger.relocated(saved, source, text);
      if (relocated !== null) return { source: relocated, pending: [], lost: [], ahead: relocated !== text };
    }
    const replay = replayOps(text, pending, saved);
    return { source: replay.source, pending: replay.kept, lost: replay.lost, ahead: replay.kept.length > 0 };
  }
  const merged = merger.edits(saved, source, text);
  const whole = !merged.ok && merged.wholeElements ? merger.elements(saved, source, text) : merged;
  if (!whole.ok) return { source: text, pending: [], lost: [{ kind: 'source', text: source }], ahead: false };
  return { source: whole.source, pending: [], lost: [], ahead: whole.source !== text };
}

/** Takes the last step of a list back (or makes it again) and puts it on the other list. */
function takeStep(direction: 'undo' | 'redo'): HistoryEntry | null {
  const state = useDocument.getState();
  const entry = state[direction].at(-1);
  if (!entry || state.readOnly) return null;
  const rest = state[direction].slice(0, -1);
  if (isNotice(entry)) {
    useDocument.setState({ [direction]: withoutNotice(rest, entry.cleared) });
    return entry;
  }
  const files = reverted(state, entry, direction === 'undo' ? 'before' : 'after');
  if (!files || historyRefusal(state, files, direction)) return null;
  const other = direction === 'undo' ? 'redo' : 'undo';
  useDocument.setState({ ...files, [direction]: rest, [other]: push(state[other], withoutCleared(entry)), revision: state.revision + 1 });
  return entry;
}

function historyRefusal(state: DocumentState, files: Partial<DocumentState>, direction: 'undo' | 'redo'): string | null {
  if (!files.canvas) return null;
  const count = Object.keys(files.canvas.notes).length - Object.keys(state.canvas.notes).length;
  return roomRefusal(state.canvas, count, direction);
}

/** A collaborator may have used the space freed by a delete. Leave the step available for later. */
export function historyRoomMessage(state: DocumentState, direction: 'undo' | 'redo'): string | null {
  const entry = state[direction].at(-1);
  const files = entry && reverted(state, entry, direction === 'undo' ? 'before' : 'after');
  return files ? historyRefusal(state, files, direction) : null;
}

/**
 * The canvas and artboards with an entry taken back (`before`) or made
 * again (`after`); `null` when one of its artboards is gone. The canvas
 * goes three-way, keeping whatever else changed since.
 */
function reverted(state: DocumentState, entry: HistoryEntry, side: 'before' | 'after'): Partial<DocumentState> | null {
  if (entry.scope === 'canvas' && entry.upload) return {};
  const other = side === 'before' ? 'after' : 'before';
  const boards = { ...state.boards };
  const changes = boardChanges(entry);
  for (const change of changes) {
    const board = boards[change.path];
    if (!board) return null;
    boards[change.path] = { ...board, ...change[side] };
  }
  const canvas = canvasChange(entry);
  const next = canvas ? mergeCanvas(canvas[other], canvas[side], state.canvas) : null;
  // Artboards the step takes off the canvas are deleted again; those it puts back are kept.
  const trash = next
    ? [...new Set([...state.trash.filter((path) => !(path in next.boards)), ...Object.keys(state.canvas.boards).filter((path) => !(path in next.boards) && state.boards[path])])]
    : state.trash;
  return {
    ...(changes.length ? { boards } : {}),
    ...(next ? { canvas: next, trash } : {}),
  };
}

/**
 * Whether taking an entry back (`before`) or making it again (`after`) would
 * change nothing: the canvas has changed since in a way that leaves the step
 * nothing to do (what it moved is gone, or already where the step puts it).
 * A notice still has something to say.
 */
export function stepChangesNothing(state: DocumentState, entry: HistoryEntry, side: 'before' | 'after'): boolean {
  if (isNotice(entry) || (entry.scope === 'canvas' && entry.upload)) return false;
  const files = reverted(state, entry, side);
  if (!files) return false;
  if (files.boards && boardChanges(entry).some((change) => files.boards![change.path]?.source !== state.boards[change.path]?.source)) return false;
  return !files.canvas || jsonEqual(files.canvas, state.canvas);
}

interface StepAnswer {
  list: HistoryEntry[];
  canvas: Canvas;
  boards: Record<string, BoardDoc>;
  answer: boolean;
}

const stepAnswers: Partial<Record<'undo' | 'redo', StepAnswer>> = {};

/**
 * Whether any step on the undo (or redo) list would still change something, or say why it can't.
 * Worked out when asked, and kept until the list or the document changes.
 */
export function canTakeStep(state: DocumentState, direction: 'undo' | 'redo'): boolean {
  const list = state[direction];
  const last = stepAnswers[direction];
  if (last && last.list === list && last.canvas === state.canvas && last.boards === state.boards) return last.answer;
  const side = direction === 'undo' ? 'before' : 'after';
  const answer = list.findLast((entry) => reverted(state, entry, side) !== null && !stepChangesNothing(state, entry, side)) !== undefined;
  stepAnswers[direction] = { list, canvas: state.canvas, boards: state.boards, answer };
  return answer;
}

/** True when something has not reached the server. */
export function isDirty(state: DocumentState): boolean {
  if (state.readOnly) return false;
  if (state.canvas !== state.canvasSaved) return true;
  if (state.trash.some((path) => state.boards[path]?.hash)) return true;
  return Object.entries(state.boards).some(([path, board]) => board.source !== null && boardNeedsWrite(state, path, board));
}

/** An artboard must be written: changed, or listed on the canvas but missing on the server. */
export function boardNeedsWrite(state: DocumentState, path: string, board: BoardDoc): boolean {
  if (board.source === null) return false;
  // Deleted: written again only once it is back on the canvas.
  if (state.trash.includes(path) && !(path in state.canvas.boards)) return false;
  if (board.source !== board.saved) return true;
  return board.hash === null && path in state.canvas.boards;
}
