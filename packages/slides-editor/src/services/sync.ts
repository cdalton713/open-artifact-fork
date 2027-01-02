/**
 * Loading, autosave and changes made elsewhere.
 *
 * - Load: `project/deck.json` and every `project/slides/<id>.html`.
 * - Save: shortly after each local change, one publish batch with `ifMatch`
 *   on every file it writes. A conflict means someone wrote first: their
 *   files are read and merged (the index three-way; a slide we also changed
 *   becomes a per-slide conflict the person resolves) and the save retries.
 * - Remote changes: pushed by the host and merged the same way, live. A slide
 *   being typed into is merged when the typing ends.
 *
 * The timing, retries and deferral are editor-kit's `createProjectSync`; this
 * file says what a deck writes and how its files merge.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { createProjectSync, readProject, type KeptReads, type RemoteFile, type RemoteOptions } from '@openartifactsai/editor-kit';
import { DECK_PATH, DECK_STYLESHEET_PATH, parseDeckIndex, SCENE_PATH, slideIdFromPath, slidePath, withDesignColors, type DesignColors } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { configureDeck, deckOrder, hasUnsavedWork, isDirty, saveBatch, savedSlideFiles, useDeck, type SentBatch } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { noteRemoteSlides } from './creation.ts';
import { designColorKey, isTokensPath, readDesignColors } from './design-colors.ts';
import { clearRecovery, saveRecovery, useRecoveryState } from './recovery.ts';
import { session } from './session.ts';
import { openingFiles } from '../lib/opening.ts';
import { openingPreview } from './opening.ts';
import { useStarted } from '../state/started.ts';
import { trackReads, useFeedback, waitingForSave } from './save-feedback.ts';
import { composing, flushTyping, onInputSettled, reflectFileChange } from './typing.ts';
import { autoRetry, recoveryHint, saveProblem } from './save-state.ts';

/** Delay between the last change and the save, ms. */
const SAVE_DELAY = 700;

/** `project/deck.css` as last read (a source deck's shared rules). */
let deckCss: string | null = null;
let deckCssHash: string | null = null;
/** `project/scene.js` as last read (shared code-frame helpers). */
let sceneJsHash: string | null = null;

/** Files a failed load read: loading again reads only those whose hash moved. */
const keptReads: KeptReads = new Map();

/** Re-applies the index and sheet to how slides read; re-reads clean slides when that changed. */
function reconfigure(): void {
  const state = useDeck.getState();
  if (configureDeck(state.index, sheetAsRead(), Object.keys(state.slides), savedSlideFiles(state.slides))) state.rereadSlides();
}

/** The colors `deckCss` takes from the installed design systems, and the latest read of them. */
let sheetColors: DesignColors[] = [];
let sheetColorsRead = 0;

function sheetAsRead(): string | null {
  return deckCss === null ? null : withDesignColors(deckCss, sheetColors);
}

/** Looks up the sheet's design colors again and re-reads the slides when they give it another text. */
async function refreshSheetColors(): Promise<void> {
  const run = ++sheetColorsRead;
  const colors = await readDesignColors(deckCss, useDeck.getState().index, (path) => session().artifact.readText(path));
  if (run !== sheetColorsRead) return;
  const before = sheetAsRead();
  sheetColors = colors;
  if (sheetAsRead() !== before) reconfigure();
}

/** One pass of remote changes. */
interface RemoteRun {
  conflicts: string[];
  mergedSlides: string[];
  /** Someone else's words gave way to those typed here. */
  gaveUpWords?: boolean;
  changedSlides: string[];
  merged: number;
}

const reads = trackReads(() => sync.catchUp(), () => {
  if (isDirty(useDeck.getState()) && autoRetry(useFeedback.getState().problem)) schedule();
});
export const retryReads = reads.retryReads;

const sync = createProjectSync<SentBatch, RemoteRun>({
  artifact: () => session().artifact,
  saveDelay: SAVE_DELAY,
  readOnly: () => useDeck.getState().readOnly || reads.blocked(),
  reading: reads.reading,
  rereads: true,
  isDirty: () => isDirty(useDeck.getState()),
  save: () => useDeck.getState().save,
  setSave(save) {
    waitingForSave(save === 'saving' || save === 'dirty');
    if (save === 'saved') useFeedback.setState({ problem: null });
    useDeck.getState().setSave(save);
  },
  collect: () => saveBatch(useDeck.getState()),
  acknowledge(sent, published) {
    const hashes: Record<string, string | null> = { ...published };
    // Unchanged slides keep their hash.
    for (const [id] of Object.entries(sent.slides)) {
      if (!(slidePath(id) in hashes)) hashes[slidePath(id)] = useDeck.getState().slides[id]?.hash ?? null;
    }
    useDeck.getState().acknowledge(sent, hashes);
  },
  unsent(sent) {
    // Same bytes as the files: just mark them saved.
    if (Object.keys(sent.slides).length) useDeck.getState().acknowledge(sent, {});
  },
  saved: () => clearRecovery(),
  saveProblem(error) {
    const problem = saveProblem(error);
    useFeedback.setState({ problem });
    saveRecovery(true);
    return autoRetry(problem) ? 'retry' : 'pause';
  },
  lostWriteAccess() {
    flushTyping();
    useView.getState().endTextEdit();
    useDeck.setState({ viewOnly: true, readOnly: true, save: 'readonly' });
    waitingForSave(false);
    saveRecovery(true);
    toast.add({ title: uiText('You can no longer edit this deck'), description: recoveryHint(useRecoveryState.getState().persisted) });
  },
  known: () => [DECK_PATH, ...Object.keys(useDeck.getState().slides).map(slidePath)],
  remote: {
    begin: () => ({ conflicts: [], mergedSlides: [], changedSlides: [], merged: 0 }),
    file: remoteFile,
    end: remoteDone,
  },
  watchChanges(changed) {
    useDeck.subscribe((state, previous) => {
      if (state.revision !== previous.revision) {
        changed();
        saveRecovery();
      }
    });
  },
  watchTextEdit(ended) {
    onInputSettled(ended);
    useView.subscribe((state, previous) => {
      if (previous.textEdit && !state.textEdit) ended();
    });
  },
  warnOnClose() {
    flushTyping();
    return hasUnsavedWork(useDeck.getState());
  },
  beforeUnload: () => saveRecovery(true),
});

/** Loads the deck into the document store; `readOnly` keeps it from writing even when the viewer may edit. */
export async function loadDeck(options: { readOnly?: boolean } = {}): Promise<void> {
  const { artifact, canEdit } = session();
  const readOnly = options.readOnly || !canEdit;
  const store = useDeck.getState();
  const preview = options.readOnly ? undefined : openingPreview((path) => artifact.readText(path));
  try {
    const source = openingFiles.reader(artifact, preview);
    const { title, files, items: slides } = await readProject(source, { files: [DECK_PATH, DECK_STYLESHEET_PATH, SCENE_PATH], item: slideIdFromPath }, { kept: keptReads });
    const index = files[DECK_PATH];
    const css = files[DECK_STYLESHEET_PATH];
    const scene = files[SCENE_PATH];
    deckCss = css?.text ?? null;
    deckCssHash = css?.hash ?? null;
    sceneJsHash = scene?.hash ?? null;
    store.setSceneJs(scene?.text ?? '');
    // Slides read through the sheet and at the deck's size from the start.
    const read = parseDeckIndex(index?.text).index;
    sheetColors = await readDesignColors(deckCss, read, (path) => artifact.readText(path));
    configureDeck(read, sheetAsRead(), Object.keys(slides), Object.values(slides).map((slide) => slide.text));
    store.load({ title, readOnly, index: { text: index?.text ?? null, hash: index?.hash ?? null }, slides });
  } finally {
    openingFiles.close();
    preview?.close();
  }
  sync.start();
  window.addEventListener('online', () => {
    if (useFeedback.getState().read === 'failed') retryReads();
    if (useDeck.getState().save === 'offline' && autoRetry(useFeedback.getState().problem)) retryNow();
  });
  if (isDirty(useDeck.getState())) schedule();
}

/** Schedules a save. */
export function schedule(delay = SAVE_DELAY): void {
  sync.schedule(delay);
}

/** Saves now (coalescing with a save already running). */
export function flush(): Promise<void> {
  return sync.flush();
}

/** Retries a failed save now (the "click to retry" of the save badge). */
export function retryNow(): void {
  sync.retryNow();
}

/**
 * Applies changes made elsewhere. `changes` maps artifact paths to their new
 * hash (`null`: deleted). Changes we already have are skipped.
 */
export function applyRemote(changes: Record<string, string | null>, options: RemoteOptions = {}): Promise<void> {
  return sync.applyRemote(changes, options);
}

/** How one changed file of the deck is taken. */
function remoteFile(path: string, hash: string | null, run: RemoteRun): RemoteFile | undefined {
  const state = useDeck.getState();
  if (path === DECK_PATH) {
    const wasDirty = state.index !== state.indexSaved;
    const systems = designColorKey(state.index);
    return {
      hash: state.indexHash,
      apply(text, hash, settled) {
        flushTyping();
        const outcome = useDeck.getState().remoteIndex(text, hash, settled);
        if (outcome === 'replaced') return 'again';
        if (outcome === 'same') return;
        if (useDeck.getState().indexError) {
          useView.getState().endTextEdit();
          waitingForSave(false);
          saveRecovery(true);
          return;
        }
        reconfigure();
        if (designColorKey(useDeck.getState().index) !== systems) void refreshSheetColors();
        if (wasDirty) run.merged++;
      },
    };
  }
  if (path === DECK_STYLESHEET_PATH) {
    // Never written here, so never forced: a known hash is always skipped.
    if (hash === deckCssHash) return undefined;
    return {
      hash: undefined,
      apply(text, hash) {
        deckCss = text;
        deckCssHash = hash;
        reconfigure();
        void refreshSheetColors();
      },
    };
  }
  if (isTokensPath(path)) {
    void refreshSheetColors();
    return undefined;
  }
  if (path === SCENE_PATH) {
    if (hash === sceneJsHash) return undefined;
    return {
      hash: undefined,
      apply(text, hash) {
        sceneJsHash = hash;
        useDeck.getState().setSceneJs(text ?? '');
      },
    };
  }
  const id = slideIdFromPath(path);
  if (!id) return undefined;
  const entry = state.slides[id] ?? state.trash[id];
  return {
    hash: entry?.hash,
    waitForInput: () => composing(id),
    apply(text, hash, settled) {
      if (useView.getState().textEdit?.slideId === id) flushTyping();
      const before = useDeck.getState().slides[id]?.slide;
      const outcome = useDeck.getState().remoteSlide(id, text, text === null ? null : hash, settled);
      if (outcome === 'replaced') return 'again';
      if (outcome !== 'same' && outcome !== 'conflict') {
        const after = useDeck.getState().slides[id];
        reflectFileChange(id, before, after?.held ? undefined : after?.slide);
      }
      if (outcome === 'conflict') run.conflicts.push(id);
      else if (outcome === 'merged' || outcome === 'merged-over') run.mergedSlides.push(id);
      if (outcome === 'merged-over') run.gaveUpWords = true;
      if (outcome !== 'same' && outcome !== 'conflict') run.changedSlides.push(id);
      if (outcome !== 'same' && useStarted.getState().started?.slideId === id) useStarted.setState({ changedElsewhere: true });
    },
  };
}

/** After a pass of remote changes: follow the stage and tell the person. */
function remoteDone({ conflicts, mergedSlides, gaveUpWords, changedSlides, merged }: RemoteRun): void {
  if (changedSlides.length) noteRemoteSlides(changedSlides);
  // A slide on stage that vanished: show its neighbour.
  const view = useView.getState();
  const slides = useDeck.getState().slides;
  if (view.current && !slides[view.current]) {
    const order = Object.keys(slides);
    view.showSlide(order[0] ?? null);
  }
  if (conflicts.length) {
    saveRecovery(true);
    toast.add({
      title: conflicts.length === 1 ? uiText('This slide was changed by someone else') : uiFormat`${conflicts.length} slides were changed by someone else`,
      description: uiText('Choose which version to keep in the banner above the slide.'),
    });
  } else if (mergedSlides.length) {
    const order = deckOrder(useDeck.getState());
    const numbers = mergedSlides.map((id) => order.indexOf(id) + 1).filter((n) => n > 0).sort((a, b) => a - b);
    toast.add({
      title: numbers.length === 1 ? uiFormat`Merged changes made elsewhere into slide ${numbers[0]}` : uiFormat`Merged changes made elsewhere into ${numbers.length} slides`,
      description: gaveUpWords ? uiText('Where the same text was changed in both places, yours was kept.') : uiText('Both sets of edits were kept.'),
    });
  } else if (merged) {
    toast.add({ title: uiText('Merged with a newer version of the deck') });
  }
}
