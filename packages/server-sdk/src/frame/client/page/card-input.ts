/**
 * What this page leaves to a board that shows it as a live card: an Escape nothing here used (the board takes the
 * keyboard back), and the other keys, wheel turns and drags the board said it takes.
 */

import { cardTakesOf, TAKES_NOTHING } from '@openartifactsai/protocol/card-input';
import { unusedGestures } from '@openartifactsai/runtime/unused-gestures';
import { watchUnusedKeys } from '@openartifactsai/runtime/unused-keys';
import { fromShell, post } from './frame.ts';

/** `leave` tells the board to take the keyboard. */
export function passUnusedInput(leave: () => void): void {
  let takes = TAKES_NOTHING;
  watchUnusedKeys({
    escape: leave,
    key: (key) => post({ __frame_card_key: key }),
    wanted: () => takes.keys,
  });
  const gestures = unusedGestures((gesture) => post({ __frame_card_gesture: gesture }), true);
  fromShell.set('__frame_card_takes', (message) => {
    takes = cardTakesOf(message.__frame_card_takes);
    gestures.take(takes);
  });
  post({ __frame_card_hello: true });
}
