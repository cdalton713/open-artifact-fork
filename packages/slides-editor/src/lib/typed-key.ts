/** Key presses that type into the selected text box or shape and so open it for editing. */

import { SLIDE_HEIGHT, SLIDE_WIDTH, type Rect } from '@openartifactsai/slides-core';
import { isTouchApple, type TouchDevice } from './touch-apple.ts';

interface PressedKey {
  key: string;
  code?: string;
  keyCode?: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  getModifierState?(name: string): boolean;
}

/** `keyCode` of a key an input method is handling. */
const INPUT_METHOD = 229;

/** A key that types a character into text: one character, a dead key or an input method's key. */
export function typesCharacter(event: PressedKey, apple: boolean): boolean {
  if (event.metaKey || event.key === ' ' || event.code === 'Space') return false;
  if ((event.ctrlKey || event.altKey) && (apple ? event.ctrlKey : !event.getModifierState?.('AltGraph'))) return false;
  if ([...event.key].length === 1 || event.key === 'Dead' || event.key === 'Process') return true;
  return event.key === 'Unidentified' && event.keyCode === INPUT_METHOD;
}

/** On an iPad the key that opens the editor is not typed into it: the character has to be put there. */
export function landsBeforeEditor(event: { key: string }, device: TouchDevice): boolean {
  return isTouchApple(device) && [...event.key].length === 1;
}

/** A shape as large as the slide or larger is its backdrop: a key pressed on it is no label. */
export function isBackdrop(rect: Rect | null): boolean {
  if (!rect || rect.x > 0 || rect.y > 0) return false;
  return rect.x + rect.w >= SLIDE_WIDTH && rect.y + rect.h >= SLIDE_HEIGHT;
}
