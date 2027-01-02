import { createStore } from 'zustand/vanilla';
import { isElementLocked, type BoardElement, type PageId } from '@openartifactsai/whiteboard-core';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { fillSlots, selectionHasWords, slotsFor, type PasteSlots, type SlotPaste } from '../lib/paste-slots.ts';
import { modKey } from '../lib/tools.ts';
import { useBoard } from '../state/board.ts';
import { currentMeasures } from '../state/measures.ts';
import { useSelection } from '../state/selection.ts';
import { pickedTableLines } from '../state/table-lines.ts';
import { boardElements, canEditBoard, editContent, selectedElements, selectedIds, viewerAuthor } from './actions.ts';
import { announce, BOARD_FULL_MESSAGE, LOCK_MESSAGES, refuse } from './announce.ts';

export interface PasteDestination {
  page: PageId;
  slots: PasteSlots;
}

export function destination(): PasteDestination | undefined {
  if (!canEditBoard() || pickedTableLines() || useSelection.getState().editing) return;
  const slots = slotsFor(boardElements(), selectedIds(), currentMeasures());
  if (slots.length) return { page: useBoard.getState().page, slots };
}

/** A text selection already owns this chord. Even a repeat must not reload the page. */
export function handleReplaceKey(repeat: boolean, run: () => void): boolean {
  const items = selectedElements();
  if (selectionHasWords(items)) return true;
  if (pickedTableLines() || items.length === 0) return false;
  if (items.every(isElementLocked)) {
    if (!repeat) refuse(LOCK_MESSAGES.why);
    return true;
  }
  if (!destination()) return false;
  if (!repeat) run();
  return true;
}

const request = createStore<{ cancel?: () => void }>(() => ({}));

export function cancelPasteRequest(): void {
  request.getState().cancel?.();
}

/** Take the current selection before reading a file, never after the upload completes. */
export function requestedDestination(): PasteDestination | undefined {
  if (!request.getState().cancel) return;
  cancelPasteRequest();
  return destination();
}

export function requestNextPaste(): void {
  cancelPasteRequest();
  const selection = useSelection.getState();
  const page = useBoard.getState().page;
  const stopPage = useBoard.subscribe(next => {
    if (next.page !== page) close();
  });
  const stopSelection = useSelection.subscribe(next => {
    if (next.editing !== selection.editing || next.ids.length !== selection.ids.length || next.ids.some((id, i) => id !== selection.ids[i])) close();
  });
  let dismiss: (() => void) | undefined;
  const close = () => {
    if (request.getState().cancel !== close) return;
    request.setState({}, true);
    stopPage();
    stopSelection();
    dismiss?.();
  };
  request.setState({ cancel: close });
  const title = uiFormat`Press ${modKey() + 'V'} to replace what\u2019s selected.`;
  announce(title);
  void import('@openartifactsai/ui').then(({ toast }) => {
    if (request.getState().cancel !== close) return;
    const id = toast.add({ title, timeout: 0, onClose: close });
    dismiss = () => toast.close(id);
  }).catch(close);
}

/** A paste that went to another control also consumes the request. */
export function expirePasteRequest(): void {
  const { cancel } = request.getState();
  if (cancel) setTimeout(cancel, 0);
}

/** true for a replacement, false when refused, undefined to continue with a regular paste. */
export function trySlotPaste(
  target: PasteDestination | undefined, items: readonly BoardElement[], extra?: Pick<SlotPaste, 'boards' | 'cut' | 'left' | 'measured'>,
): boolean | undefined {
  if (!target) return;
  const state = useBoard.getState();
  if (state.page !== target.page || !canEditBoard()) return false;
  const { editing, ids } = useSelection.getState();
  const change = fillSlots(state.board.content, {
    ...extra, snapshot: target.slots, sizes: currentMeasures(), items, editing: editing?.id,
    author: viewerAuthor(), whole: state.whole.content,
  });
  if (!change) return;
  if (change === 'full') return refuse(BOARD_FULL_MESSAGE);
  if (!change.ids.length) return false;
  const picked = new Set(ids);
  const keepSelection = !editing && change.replaced.every(id => picked.has(id));
  const saved = editContent(content => ({ ...content, elements: change.elements }), {
    label: uiText('Paste'), reselectOnUndo: change.replaced,
  });
  if (!saved) return false;
  if (keepSelection) useSelection.getState().select(change.ids);
  announce(uiText('Selection replaced'));
  return true;
}
