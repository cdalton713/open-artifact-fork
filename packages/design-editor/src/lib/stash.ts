/**
 * Unsaved-edit recovery, the pure part: while edits wait to be saved, the
 * artboards and canvas index that differ from the saved files are copied
 * (a "stash"). If the tab closes before the save lands, the next visit
 * compares the stash with what was loaded and offers to bring it back.
 * Storage, age and JSON comparison are `@openartifactsai/editor-kit`'s.
 */

import { mergeCanvas, parseCanvas, serializeCanvas } from '@openartifactsai/design-core';
import { coversWrite, createBoardMerger } from './merge-board.ts';
import { uiFormat } from '../i18n/locale.ts';
import { normalizeJson, stashFresh, storedJson, type StoredJson } from '@openartifactsai/editor-kit';

export { STASH_KEEP_MS } from '@openartifactsai/editor-kit';

/** A stored copy of unsaved work. */
export interface Stash {
  v: 1;
  at: number;
  title: string;
  /** The unsaved canvas.json text, when the canvas differed. */
  canvas?: string;
  /** Artboard path → its unsaved source. */
  boards: Record<string, string>;
  /** Optional saved versions, for merging an edit into a later visit. */
  base?: { canvas?: string; boards: Record<string, string> };
  /** Requests that might have succeeded while the tab was closing. */
  sending?: Record<string, string>;
  sendingCanvas?: string;
}

/** What a stash is built from: the document store's view of each file. */
export interface StashInput {
  title: string;
  canvasText: string;
  canvasSavedText: string;
  boards: Record<string, { source: string | null; saved: string | null }>;
}

/** The stash of unsaved work, or `null` when everything is saved. */
export function buildStash(input: StashInput, now: number, options: { keepBase?: boolean; sending?: Record<string, string>; sendingCanvas?: string; restored?: string[] } = {}): Stash | null {
  const boards: Record<string, string> = {};
  for (const [path, board] of Object.entries(input.boards)) {
    if (board.source === null) continue;
    if (board.source !== board.saved || options.restored?.includes(path) || (options.sending?.[path] !== undefined && options.sending[path] !== board.source)) boards[path] = board.source;
  }
  const reverting = options.sendingCanvas !== undefined && input.canvasText !== options.sendingCanvas;
  const canvas = reverting || input.canvasText !== input.canvasSavedText ? input.canvasText : undefined;
  if (!canvas && !Object.keys(boards).length) return null;
  const stash: Stash = { v: 1, at: now, title: input.title, ...(canvas ? { canvas } : {}), boards };
  if (options.keepBase) {
    const originals: Record<string, string> = {};
    for (const path of Object.keys(boards)) {
      const saved = input.boards[path]?.saved;
      if (saved != null) originals[path] = saved;
    }
    stash.base = { ...(canvas ? { canvas: input.canvasSavedText } : {}), boards: originals };
    if (options.sending && Object.keys(options.sending).length) stash.sending = options.sending;
    if (reverting) stash.sendingCanvas = options.sendingCanvas;
  }
  return stash;
}

/** A stored stash, validated (`null` when malformed). */
export function readStash(value: unknown): Stash | null {
  if (!value || typeof value !== 'object') return null;
  const stash = value as Partial<Stash>;
  if (stash.v !== 1 || typeof stash.at !== 'number' || !stash.boards || typeof stash.boards !== 'object') return null;
  if (stash.canvas !== undefined && typeof stash.canvas !== 'string') return null;
  const valid = (files: unknown) => !!files && typeof files === 'object' && !Array.isArray(files) && Object.values(files).every(text => typeof text === 'string');
  if (!valid(stash.boards)) return null;
  const result: Stash = { v: 1, at: stash.at, title: typeof stash.title === 'string' ? stash.title : '', ...(stash.canvas !== undefined ? { canvas: stash.canvas } : {}), boards: stash.boards };
  if (stash.base && valid(stash.base.boards) && (stash.base.canvas === undefined || typeof stash.base.canvas === 'string')) result.base = stash.base;
  if (stash.sending && valid(stash.sending)) result.sending = stash.sending;
  if (typeof stash.sendingCanvas === 'string') result.sendingCanvas = stash.sendingCanvas;
  return result;
}

type Loaded = { canvasText: string; boards: Record<string, string | null> };

/** Recompute on acceptance too, since a collaborator can edit during the
 * prompt. An older copy, or a disputed merge, keeps the explicit restore. */
export function recoverStash(stash: Stash, loaded: Loaded): Stash {
  if (!stash.base) return stash;
  const result = { ...stash, boards: { ...stash.boards } };
  if (stash.canvas && stash.base.canvas && stash.canvas !== loaded.canvasText) {
    const base = parseCanvas(stash.base.canvas);
    const mine = parseCanvas(stash.canvas);
    const latest = parseCanvas(loaded.canvasText);
    if (!base.error && !mine.error && !latest.error) {
      const sent = stash.sendingCanvas && parseCanvas(stash.sendingCanvas);
      // The layout save might have landed, followed by unrelated edits.
      // Replaying a write already present won't change the current file.
      const arrived = sent && !sent.error &&
        normalizeJson(serializeCanvas(mergeCanvas(base.canvas, sent.canvas, latest.canvas))) === normalizeJson(serializeCanvas(latest.canvas));
      const start = sent && arrived ? sent.canvas : base.canvas;
      result.canvas = serializeCanvas(mergeCanvas(start, mine.canvas, latest.canvas));
    }
  }
  const merger = createBoardMerger();
  for (const [path, mine] of Object.entries(stash.boards)) {
    const base = stash.base.boards[path];
    const theirs = loaded.boards[path];
    if (!base || !theirs || base === theirs || mine === theirs) continue;
    const sent = stash.sending?.[path];
    // Undo of an acknowledged write starts at that write, even if the
    // browser never received its acknowledgment.
    const start = sent && (sent === theirs || !coversWrite(base, sent, mine, theirs)) ? sent : base;
    const merged = merger.edits(start, mine, theirs);
    const candidate = !merged.ok && merged.wholeElements ? merger.elements(start, mine, theirs) : merged;
    if (candidate.ok) result.boards[path] = candidate.source;
  }
  return result;
}

/** What restoring a stash would change in the loaded design. */
export interface StashDiff {
  canvas: boolean;
  boards: string[];
}

/**
 * What of a stash differs from the design as loaded (`canvasText`, artboard
 * sources). `null` when it is too old or would change nothing.
 */
export function stashDiff(copy: Stash, loaded: Loaded, now: number): StashDiff | null {
  if (!stashFresh(copy.at, now)) return null;
  const stash = recoverStash(copy, loaded);
  const canvas = stash.canvas !== undefined && normalizeJson(stash.canvas) !== normalizeJson(loaded.canvasText);
  const boards = Object.keys(stash.boards)
    .filter((path) => stash.boards[path] !== loaded.boards[path])
    .sort();
  return canvas || boards.length ? { canvas, boards } : null;
}

/** The question offered for a stash: "Restore your unsaved changes to X?". */
export function stashPrompt(diff: StashDiff, title: string, boardTitle: (path: string) => string): string {
  const names = diff.boards.map(boardTitle);
  const what = names.length === 1 && !diff.canvas ? names[0]! : names.length === 0 ? title || 'this design' : names.length <= 2 && !diff.canvas ? names.join(' and ') : title || uiFormat`${names.length} artboards`;
  return uiFormat`Restore your unsaved changes to ${what}?`;
}

/** Where stashes are kept: `localStorage` under one key, every access guarded. */
export type StashStorage = StoredJson<Stash>;

/**
 * Where a design's stash is kept. In the Shell by the artifact, not by the page's address: that has a token of its own
 * for each opening, so a copy kept under it is never found again once the type server started anew. By the viewer too:
 * two people of one browser each have their own. Alone, the page's path.
 */
export function stashKey(artifactId: string | null | undefined, viewerId: string, pathname: string): string {
  return `open-artifacts-design:recovery:${artifactId ? `${artifactId}:${viewerId}` : pathname}`;
}

/**
 * A stash store under `key` ({@link stashKey}).
 * Storage that is missing, full or blocked reads as empty and ignores writes.
 */
export function stashStorage(key: string, storage: () => Storage | undefined = () => globalThis.localStorage): StashStorage {
  return storedJson(key, readStash, storage);
}
