/**
 * Paste to replace (⇧⌘R, or the stage menu): puts copied content in place of
 * the selected elements. Copies made here go in at once. With nothing copied
 * here, the next paste does it.
 */

import { announce, MOD } from '@openartifactsai/editor-kit';
import { nodeAt, pathKey, type DeckFace, type NodePath, type Rect, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { useStageGesture } from '../components/stage/store.ts';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { allLocked, LOCKED_REFUSAL } from '../lib/locks.ts';
import type { CopiedSize } from '../lib/replace-fit.ts';
import { fillsPictureBox, isEmptyPictureBox, replaceableIn, replaceKey, replaceRow, replaceTargets } from '../lib/replace-selection.ts';
import { pasteWait, waitScene } from '../lib/replace-wait.ts';
import { useView } from '../state/view.ts';
import { hasMemory, replaceFromMemory } from './clipboard.ts';
import { changeSlide, currentSlide, editableEntry, isLayoutOnly, refuse, selectedPaths } from './commands.ts';
import { outgrows } from './deck-room.ts';
import { askBeforeReplacing } from './missing-font.ts';
import { isCoarsePointer } from './pointer.ts';
import { drawnBoxes, drawnRect } from './stage-measure.ts';

/** The elements a replacement takes now: none while the slide cannot be changed or something is being dragged. */
function targets(): NodePath[] {
  const view = useView.getState();
  const { draft, move, draw } = useStageGesture.getState();
  const slide = editableEntry(view.current)?.slide;
  if (!slide || view.mode === 'grid' || draft || move || draw) return [];
  return replaceableIn(slide, selectedPaths(), isLayoutOnly);
}

function selectionLocked(): boolean {
  const slide = editableEntry(useView.getState().current)?.slide;
  return Boolean(slide && allLocked(slide, selectedPaths()));
}

/** Says that what was copied has no place where the selection is. */
export function refuseReplacement(): void {
  toast.add({ title: uiText('What you copied can\u2019t go here. Paste it as a new object instead.') });
}

/* -------------------------------------------------------------------------- */
/* Waiting for a paste                                                         */
/* -------------------------------------------------------------------------- */

function sceneNow(): string {
  const { current, selection, textEdit, presenting, mode } = useView.getState();
  return waitScene({ slideId: current, selected: selection.map(pathKey).join('|'), typing: textEdit !== null, presenting: presenting !== null, gridOpen: mode === 'grid' });
}

const wait = pasteWait((lapsed) => {
  const scene = sceneNow();
  const keys = `${MOD}V`;
  const notice = toast.add({ title: uiFormat`Press ${keys} to replace what\u2019s selected.`, timeout: 0, onClose: lapsed });
  const offView = useView.subscribe(() => {
    if (sceneNow() !== scene) lapsed();
  });
  // A paste that took no notice of the wait ends it too, once its own handlers have run.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onPaste = (): void => {
    timer ??= setTimeout(lapsed, 0);
  };
  window.addEventListener('paste', onPaste, true);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('paste', onPaste, true);
    offView();
    toast.close(notice);
  };
});

/** Ends the wait for a paste. True when the paste under way is to replace the selection. */
export function takeReplaceWait(): boolean {
  return wait.take() && targets().length > 0;
}

/* -------------------------------------------------------------------------- */
/* Replacing                                                                   */
/* -------------------------------------------------------------------------- */

interface Brought {
  /** What the copies measured where they were copied. */
  sizes?: readonly (CopiedSize | undefined)[];
  /** The fonts they bring. */
  faces?: readonly DeckFace[];
}

/** `again` runs when a font missing here was asked about first and is out of the way. */
function replaceNow(paths: readonly NodePath[], copies: readonly SlideNode[], { sizes = [], faces }: Brought, again: () => void): boolean {
  const slide = currentSlide();
  if (!slide || paths.length === 0) return false;
  const result = replaceTargets(slide, paths, copies, sizes, drawnBoxes(slide));
  if (result === 'locked') {
    refuse(LOCKED_REFUSAL);
    return false;
  }
  if (result === 'misfit') {
    refuseReplacement();
    return false;
  }
  if (askBeforeReplacing(paths, copies, again)) return false;
  if (outgrows(slide, result.slide) || !changeSlide(slide.id, uiText('Paste to replace'), () => result.slide, { faces })) return false;
  useView.getState().select(result.selection);
  announce(uiText('Selection replaced'));
  return true;
}

/**
 * Puts `copies` in place of the selection, as one undo step. `after` runs once
 * they are in.
 */
export function replaceSelection(copies: readonly SlideNode[], { after, ...brought }: Brought & { after?: () => void } = {}): void {
  const run = (): void => {
    if (replaceNow(targets(), copies, brought, run)) after?.();
  };
  if (useView.getState().textEdit) {
    // The words being typed are saved as their editor closes; replacing goes after that.
    useView.getState().endTextEdit();
    setTimeout(run, 0);
  } else run();
}

/** The selection as a place for content that has to be uploaded first. */
export interface ReplacedLater {
  /** The box it goes into, in slide px. */
  box: Rect;
  /** Puts it there. False when the elements to replace are no longer as they were; a copy that has no place there is refused aloud and gone. */
  put: (copy: SlideNode) => boolean;
}

export function replaceLater(): ReplacedLater | null {
  const slide = currentSlide();
  const paths = targets();
  if (!slide || !paths[0]) return null;
  const box = drawnRect(slide, paths[0]);
  if (!box) return null;
  const written = (at: Slide): string => JSON.stringify(paths.map((path) => nodeAt(at, path)));
  const were = written(slide);
  return {
    box,
    put: (copy) => {
      const now = currentSlide();
      if (now?.id !== slide.id || !editableEntry(slide.id) || written(now) !== were) return false;
      replaceNow(paths, [copy], {}, () => {});
      return true;
    },
  };
}

/** True when all that is selected is one empty picture box, and it can be filled. */
export function emptyBoxSelected(): boolean {
  const slide = currentSlide();
  const [path] = targets();
  return Boolean(slide && path && selectedPaths().length === 1 && isEmptyPictureBox(nodeAt(slide, path)));
}

/** True when pasting `copies` fills the one selected picture box, which is empty. */
export const pasteFillsSelection = (copies: readonly SlideNode[]): boolean => fillsPictureBox(copies) && emptyBoxSelected();

/* -------------------------------------------------------------------------- */
/* The command                                                                 */
/* -------------------------------------------------------------------------- */

/** Replaces the selection with the copy made here, or waits for the next paste when there is none. */
export function pasteToReplace(): void {
  if (targets().length === 0) {
    if (selectionLocked()) refuse(LOCKED_REFUSAL);
    return;
  }
  if (hasMemory('elements')) replaceFromMemory();
  else if (hasMemory('slides')) refuseReplacement();
  // Typing goes on: ending it would be the change of mode that ends the wait.
  else wait.start();
}

/** Whether the stage menu lists the command, and whether something has to be copied here first. */
export function pasteToReplaceRow(cellMenu: boolean): { listed: boolean; needsCopy: boolean } {
  return replaceRow({
    copied: hasMemory('elements') ? 'elements' : hasMemory('slides') ? 'slides' : 'nothing',
    cellMenu,
    replaceable: targets().length,
    canPressPaste: !isCoarsePointer(),
  });
}

/** ⇧⌘R on the stage or the rail. False leaves the key to the browser. */
export function pressPasteToReplace(repeat: boolean): boolean {
  const does = replaceKey({ replaceable: targets().length, allLocked: selectionLocked(), repeat });
  if (does === 'refuse' || does === 'replace') pasteToReplace();
  return does !== 'pass';
}
