/**
 * Unsaved-edit recovery (the pure part is lib/stash.ts): while edits wait to
 * be saved, the artboards and canvas.json that differ from the saved files
 * are copied to localStorage (debounced, and at once when the page is
 * hidden). A landed save clears the copy. If the tab closed before the save
 * landed, the next visit offers "Restore your unsaved changes to X?".
 * Restoring is one edit per file, so it can be undone.
 */

import { uiText } from '../i18n/locale.ts';
import { create } from 'zustand';
import { parseCanvas, retainOtherNotes, serializeCanvas } from '@openartifactsai/design-core';
import { isDirty, useDocument, type SentBatch } from '../state/document.ts';
import { STASH_KEEP_MS, buildStash, recoverStash, stashDiff, stashKey, stashPrompt, stashStorage, type Stash, type StashDiff } from '../lib/stash.ts';
import { announce } from './announce.ts';
import { session } from './session.ts';
import { delayedNotice, SAVE_NOTICE_DELAY_MS } from '../lib/delayed-notice.ts';

/** Debounce of copies while editing, ms. */
const WRITE_DELAY = 1500;

/** This design's stash (one design per editor page). */
const stored = () => stashStorage(stashKey(session().shell?.artifactId, session().viewer.id, location.pathname));

interface RecoveryOffer {
  stash: Stash;
  diff: StashDiff;
  prompt: string;
}

/** The restore offer shown at the top of the canvas. */
type SaveProblem = { reason: 'offline' | 'access'; kept: boolean };
export const useRecovery = create<{ offer: RecoveryOffer | null; problem: SaveProblem | null }>()(() => ({ offer: null, problem: null }));

export const recoveryDays = STASH_KEEP_MS / 86_400_000;

/** Run before the document becomes read-only. The ordinary debounced write may still be pending. */
export function saveProblem(reason: SaveProblem['reason']): void {
  const problem = { reason, kept: writeNow(true) };
  // A first failure to reach the server often passes; give it a moment before saying so.
  if (reason === 'offline' && !useRecovery.getState().problem) return offlineNotice.report(problem);
  offlineNotice.cancel();
  useRecovery.setState({ problem });
}

const offlineNotice = delayedNotice<SaveProblem>((problem) => {
  if (useDocument.getState().save === 'offline') useRecovery.setState({ problem });
}, SAVE_NOTICE_DELAY_MS);

const readStored = (): Stash | null => stored().read();
const clearStored = (): void => stored().clear();

let sending: SentBatch | undefined;

export function trackSave(batch?: SentBatch): void {
  sending = batch;
}

function writeNow(check = false): boolean {
  const state = useDocument.getState();
  if (state.readOnly || state.canvasError || state.status !== 'ready') return false;
  // An offer still waiting keeps its copy until it is answered.
  if (useRecovery.getState().offer) return false;
  const stash = buildStash(
    {
      title: state.title,
      canvasText: serializeCanvas(state.canvas),
      canvasSavedText: serializeCanvas(state.canvasSaved),
      boards: Object.fromEntries(Object.entries(state.boards).map(([path, board]) => [path, { source: board.source, saved: board.saved }])),
    },
    Date.now(),
    {
      keepBase: true,
      sending: sending && Object.fromEntries(Object.entries(sending.boards).map(([path, file]) => [path, file.source])),
      sendingCanvas: sending?.canvas?.text,
      restored: sending?.deleted.filter(path => Object.hasOwn(state.canvas.boards, path)),
    },
  );
  if (!stash) return false;
  const storage = stored();
  storage.write(stash);
  if (storage.read()?.at !== stash.at) {
    // Keep the edits even when there isn't room for their merge bases.
    delete stash.base;
    delete stash.sending;
    delete stash.sendingCanvas;
    storage.write(stash);
  }
  return !check || JSON.stringify(storage.read()) === JSON.stringify(stash);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;

/**
 * Checks for a stash from an earlier visit (offering it when it would change
 * something), then keeps the copy current. Call once the design has loaded.
 */
export function startRecovery(): void {
  if (started) return;
  started = true;
  const state = useDocument.getState();
  if (state.readOnly) return;
  const checkOffer = () => {
    const state = useDocument.getState();
    if (state.canvasError || state.readOnly || useRecovery.getState().offer) return;
    const stash = readStored();
    if (!stash) return;
    const diff = stashDiff(stash, { canvasText: serializeCanvas(state.canvas), boards: Object.fromEntries(Object.entries(state.boards).map(([path, board]) => [path, board.source])) }, Date.now());
    if (diff) {
      const prompt = stashPrompt(diff, stash.title || state.title, (path) => state.canvas.boards[path]?.title || path.replace(/\.dc\.html$/, ''));
      useRecovery.setState({ offer: { stash, diff, prompt } });
      announce(prompt);
    } else clearStored();
  };
  let waitingForLayout = !!state.canvasError;
  checkOffer();
  useDocument.subscribe((next, previous) => {
    if (next.canvasError || next.readOnly) return;
    if (waitingForLayout) {
      waitingForLayout = false;
      checkOffer();
    }
    if (next.revision === previous.revision && next.save === previous.save) return;
    if (next.save === 'saved' && !isDirty(next)) {
      if (timer) clearTimeout(timer);
      timer = null;
      offlineNotice.cancel();
      if (!useRecovery.getState().offer) clearStored();
      if (useRecovery.getState().problem) useRecovery.setState({ problem: null });
      return;
    }
    if (timer) clearTimeout(timer);
    if (next.save === 'offline') {
      timer = null;
      saveProblem('offline');
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      writeNow();
    }, WRITE_DELAY);
  });
  window.addEventListener('pagehide', () => {
    if (sending || isDirty(useDocument.getState())) writeNow();
  });
}

/** Brings the offered unsaved changes back (undoable). */
export function restoreRecovery(): void {
  const offer = useRecovery.getState().offer;
  if (!offer || useDocument.getState().canvasError || useDocument.getState().readOnly) return;
  const { diff } = offer;
  const state = useDocument.getState();
  const stash = recoverStash(offer.stash, {
    canvasText: serializeCanvas(state.canvas),
    boards: Object.fromEntries(Object.entries(state.boards).map(([path, board]) => [path, board.source])),
  });
  const layout = diff.canvas && stash.canvas !== undefined ? parseCanvas(stash.canvas) : null;
  if (layout?.error) {
    announce(uiText('The saved layout could not be read. Your copy is still in this browser.'));
    return;
  }
  useRecovery.setState({ offer: null });
  const doc = useDocument.getState();
  if (layout) doc.updateCanvas(current => retainOtherNotes(layout.canvas, current));
  for (const path of diff.boards) {
    const text = stash.boards[path]!;
    const state = useDocument.getState();
    if (state.boards[path]?.source != null) state.editBoard(path, { kind: 'source', text });
    else {
      // A file created here that never reached the server.
      const entry = state.canvas.boards[path] ?? { x: 0, y: 0, w: 1280, h: 800 };
      state.createBoard(path, text, entry);
    }
  }
  // Keep the copy until the host acknowledges the write, even if this tab closes during the retry.
  writeNow();
  announce(uiText('Unsaved changes restored'));
}

/** Drops the offered copy. */
export function discardRecovery(): void {
  useRecovery.setState({ offer: null });
  clearStored();
  writeNow();
}
