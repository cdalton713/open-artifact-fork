import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { onHistoryMove } from '../lib/history-moves.ts';
import { useDeck } from '../state/deck.ts';
import { undo } from './commands.ts';
import { flushTyping } from './typing.ts';

/** Says what the step just made did, with a button that undoes it. It stays until that step is no longer the last. */
export function undoToast(title: string): void {
  let last = true;
  const stop = onHistoryMove(useDeck, () => {
    last = false;
    toast.close(id);
  });
  const id = toast.add({
    title,
    timeout: 0,
    onClose: stop,
    actionProps: {
      children: uiText('Undo'),
      onClick: () => {
        // Words still being typed are a step of their own.
        flushTyping();
        if (last) undo();
      },
    },
  });
}
