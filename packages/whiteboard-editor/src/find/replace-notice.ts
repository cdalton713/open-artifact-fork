/**
 * The toast that says what replacing did, with Undo for as long as the board
 * stays as the replacing left it. One at a time; it outlives the find bar.
 */

import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { undo } from '../services/commands.ts';
import { useBoard } from '../state/board.ts';
import type { Replacement } from './find-controller.ts';
import { replaceNotice } from './find-text.ts';

const UNDO_ID = 'wb-replace-undo';

let shown: { id: string; stop: () => void } | null = null;

/** Takes the notice away. */
export function dropReplaceNotice(): void {
  if (shown === null) return;
  const { id, stop } = shown;
  shown = null;
  stop();
  toast.close(id);
}

function noticeHasFocus(): boolean {
  return document.activeElement?.closest('[data-toast]')?.querySelector(`#${UNDO_ID}`) != null;
}

/** Says what replacing did in place of the notice before it; `goBack` puts the keyboard back once Undo is pressed, or goes with the focus on it. */
export function showReplaceNotice(outcome: Replacement, all: boolean, goBack: () => void): void {
  dropReplaceNotice();
  const title = replaceNotice(outcome, all);
  if (title === '') return;
  if (outcome.changed === 0) {
    shown = { id: toast.add({ title }), stop: () => {} };
    return;
  }
  const saved = useBoard.getState().whole;
  const stop = useBoard.subscribe(({ whole }) => {
    if (whole === saved) return;
    const focused = noticeHasFocus();
    dropReplaceNotice();
    if (focused) goBack();
  });
  const id = toast.add({
    title,
    actionProps: {
      id: UNDO_ID,
      children: uiText('Undo'),
      onMouseDown: (event) => event.preventDefault(),
      onClick: () => {
        if (useBoard.getState().whole === saved) {
          stop();
          undo();
        }
        goBack();
      },
    },
    onClose: stop,
  });
  shown = { id, stop };
}
