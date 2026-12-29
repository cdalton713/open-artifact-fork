/**
 * Loading, autosave and remote changes.
 *
 * - Load: `canvas.json` and every `.dc.html` of the project.
 * - Save: shortly after each local change, one publish batch with `ifMatch`
 *   on every file. A conflict means someone else wrote first: their files are
 *   read, ours are merged on top (canvas: three-way; artboards: pending
 *   operations replayed) and the save retries.
 * - Remote changes: pushed by the host; merged the same way. An artboard
 *   being text-edited is merged when the edit ends. Changes made while the
 *   host's stream was down are caught up when it starts again.
 *
 * The timing, retries and deferral are editor-kit's `createProjectSync`; this
 * file says what a project writes and how its files merge.
 */

import { watchPreviews } from './tweak-save.ts';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { createProjectSync, type RemoteFile } from '@openartifactsai/editor-kit';
import type { PublishBatch } from '@openartifactsai/runtime';
import { serializeCanvas } from '@openartifactsai/design-core';
import { toast } from '@openartifactsai/ui';
import { boardNeedsWrite, isDirty, unsavedEdits, useDocument, type SentBatch } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { invalidateAll } from './frames.ts';
import { artifactPath, projectPath, session } from './session.ts';
import { remoteCanvasChanged } from './follow.ts';
import { lostTextEdits } from './text-edit.ts';
import type { BoardOp } from '../lib/ops.ts';
import { CANVAS_PATH, openDesign, projectListing } from '../lib/project-load.ts';
import { isPartView } from './part-view.ts';
import { saveProblem, trackSave } from './recovery.ts';
import { noteBoardChangedElsewhere, noteCanvasChangedElsewhere, noteRemoteChange } from './remote-changes.ts';
import { awaitingAnswer, onFileChangedAnswer, resetFileChanged, takeAnswer, waitForAnswer, withdrawFileChange } from './file-changed.ts';

/** Delay between the last change and the save, ms. */
const SAVE_DELAY = 600;
let opening = 0;

/** One pass of remote changes. */
interface RemoteRun {
  /** Edits that no longer applied, by artboard. */
  lost: { board: string; ops: BoardOp[] }[];
}

const sync = createProjectSync<SentBatch, RemoteRun>({
  artifact() {
    const { artifact } = session();
    return {
      list: () => projectListing(artifact),
      readText: path => artifact.readText(path),
      publish: writes => artifact.publish(writes).finally(() => trackSave()),
      onChange: listener => artifact.onChange(listener),
    };
  },
  saveDelay: SAVE_DELAY,
  rereads: true,
  readOnly: () => useDocument.getState().readOnly,
  isDirty: () => isDirty(useDocument.getState()),
  save: () => useDocument.getState().save,
  setSave: (save) => useDocument.getState().setSave(save),
  collect,
  acknowledge(sent, hashes) {
    useDocument.getState().acknowledge(sent, Object.fromEntries(Object.entries(hashes).map(([path, hash]) => [projectPath(path) ?? path, hash])));
  },
  lostWriteAccess() {
    saveProblem('access');
    useDocument.setState({ readOnly: true, save: 'readonly' });
  },
  known: () => [CANVAS_PATH, ...Object.keys(useDocument.getState().boards).map(artifactPath)],
  remote: {
    begin: () => ({ lost: [] }),
    file: remoteFile,
    withdrawn(path) {
      const board = projectPath(path);
      if (board) withdrawFileChange(board);
    },
    end({ lost }) {
      // Typed words are handed back; other edits are counted.
      const words = (op: BoardOp) => op.kind === 'richText' && Boolean(op.words?.trim());
      const others = lost.reduce((sum, { ops }) => sum + ops.filter((op) => !words(op)).length, 0);
      if (others > 0) {
        toast.add({
          title: uiText('Merged with a newer version'),
          description: uiFormat`${others} of your edits no longer applied to the updated artboard and were dropped.`,
        });
      }
      for (const { board, ops } of lost) lostTextEdits(board, ops);
    },
  },
  watchChanges(changed) {
    return useDocument.subscribe((state, previous) => {
      if (state.boards !== previous.boards) {
        // Importers read the merged source from the store, including unsaved edits and undo.
        const paths = Object.keys(state.boards).filter((path) => state.boards[path]?.source !== previous.boards[path]?.source);
        if (paths.length) invalidateAll(paths);
      }
      if (state.revision !== previous.revision) changed();
    });
  },
  watchTextEdit(ended) {
    return useView.subscribe((state, previous) => {
      if (previous.textEdit && previous.textEdit.board !== state.textEdit?.board) ended();
    });
  },
});

/**
 * Loads the project into the document store. `loaded` runs right after, in the
 * same task: the canvas renders once that task ends, so what it sets (the
 * launch page) is there for the canvas's first fit.
 */
export async function loadProject(loaded?: () => void): Promise<void> {
  const { artifact, canEdit } = session();
  const store = useDocument.getState();
  const ticket = ++opening;
  // Listen before fetching. The stream can advance between the listing
  // and the last artboard arriving.
  let changed = false;
  const off = artifact.onChange(() => { changed = true; });
  try {
    const { title, files, items: boards } = await openDesign(artifact, { allowMissingIndex: isPartView() });
    if (ticket !== opening) return;
    const canvas = files[CANVAS_PATH];
    resetFileChanged();
    store.load({ title, readOnly: !canEdit, canvas: { text: canvas?.text ?? null, hash: canvas?.hash ?? null }, boards });
  } catch (error) {
    if (ticket === opening) store.fail(error instanceof Error ? error.message : String(error));
    return;
  } finally {
    off();
  }
  if (useDocument.getState().status === 'ready') loaded?.();
  onFileChangedAnswer((board, hash) => void sync.applyRemote({ [artifactPath(board)]: hash }, { force: true }));
  sync.start();
  watchPreviews({ settle, written(path, before, after) {
    if (before !== after) invalidateAll([path]);
  } });
  if (changed) void sync.catchUp();
  window.addEventListener('pagehide', event => {
    if (!event.persisted) sync.stop();
  });
}

/** Schedules a save. */
export function schedule(delay = SAVE_DELAY): void {
  sync.schedule(delay);
}

/** Retry with the minimum delay, even if automatic retries are backing off. */
export function retrySave(): void {
  sync.retryNow();
}

/** Saves now (coalescing with a save already running). */
export function flush(): Promise<void> {
  return sync.flush();
}

/** Resolves once every edit so far is saved (waiting out a save already running). */
export function settle(): Promise<void> {
  return sync.settle();
}

/**
 * Applies changes made elsewhere. `changes` maps artifact paths to their new
 * hash (`null`: deleted). Changes we already have are skipped.
 */
export function applyRemote(changes: Record<string, string | null>, options: { force?: boolean } = {}): Promise<void> {
  return sync.applyRemote(changes, options);
}

/** Builds the next publish batch from the store. */
function collect(): { batch: PublishBatch; sent: SentBatch } {
  const state = useDocument.getState();
  const batch: PublishBatch = {};
  const sent: SentBatch = { canvas: null, boards: {}, deleted: [] };
  if (state.canvas !== state.canvasSaved && !state.canvasError) {
    const text = serializeCanvas(state.canvas);
    batch[CANVAS_PATH] = { content: text, ifMatch: state.canvasHash };
    sent.canvas = { canvas: state.canvas, text };
  }
  for (const [path, board] of Object.entries(state.boards)) {
    if (!boardNeedsWrite(state, path, board) || board.source === null) continue;
    // Changed elsewhere and not yet answered: saving now would only conflict again.
    if (awaitingAnswer(path)) continue;
    // A deleted artboard is only written again once it is back on the canvas.
    if (state.trash.includes(path) && !(path in state.canvas.boards)) continue;
    batch[artifactPath(path)] = { content: board.source, ifMatch: board.hash };
    sent.boards[path] = { source: board.source, pendingCount: board.pending.length, operations: board.pending };
  }
  for (const path of state.trash) {
    if (path in state.canvas.boards || !state.boards[path]?.hash) continue;
    batch[artifactPath(path)] = null;
    sent.deleted.push(path);
  }
  if (Object.keys(batch).length) trackSave(sent);
  return { batch, sent };
}

/** How one changed file of the project is taken. */
function remoteFile(path: string, hash: string | null, run: RemoteRun): RemoteFile | undefined {
  const project = projectPath(path);
  if (!project) return undefined;
  const state = useDocument.getState();
  if (project === 'canvas.json') {
    return {
      hash: state.canvasHash,
      apply(text, hash) {
        const before = Object.keys(useDocument.getState().canvas.boards);
        useDocument.getState().remoteCanvas(text, hash);
        noteCanvasChangedElsewhere(before);
        remoteCanvasChanged();
        noteRemoteChange();
      },
    };
  }
  if (!project.endsWith('.dc.html')) return undefined;
  return {
    hash: state.boards[project]?.hash,
    get held() { return useView.getState().textEdit?.board === project; },
    waitForInput() {
      const board = useDocument.getState().boards[project];
      return hash !== null && waitForAnswer(project, hash, board?.hash ?? null, board ? unsavedEdits(board) : 0);
    },
    apply(text, hash) {
      const ours = takeAnswer(project) === 'reload' ? 'discard' : 'keep';
      useDocument.getState().remoteBoard(project, text, text === null ? null : hash, (ops) => run.lost.push({ board: project, ops }), ours);
      if (text !== null) noteBoardChangedElsewhere(project);
      noteRemoteChange();
    },
  };
}
