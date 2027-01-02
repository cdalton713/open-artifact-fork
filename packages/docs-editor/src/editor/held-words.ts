/** What the keys held for a box still coming up (held-keys.ts) do, and the words they leave for it. */
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { type ComposingLike, isComposingKey, shortcutLetter } from '@openartifactsai/ui/keys';

/** The boxes that hold keys: a comment being written, and a link's. */
export type HeldBox = 'comment' | 'link';

export type HeldPress = ComposingLike & Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/**
 * `types`: what it does in any text field (letters, Backspace, the arrows, undo, the clipboard). `enter`: sends the
 * box, if nothing follows. `space`: Enter that would break the line. `format`: a box holds plain words. `leave`: gives
 * the box up. `comment` and `link`: asks for that box. `alone`: a modifier by itself.
 */
export type HeldAct = 'types' | 'enter' | 'space' | 'format' | 'leave' | 'alone' | HeldBox;

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']);

export function heldAct(event: HeldPress, apple = isApplePlatform()): HeldAct {
  if (MODIFIERS.has(event.key)) return 'alone';
  if (isComposingKey(event)) return 'types';
  if (event.key === 'Enter') return event.shiftKey || event.altKey ? 'space' : 'enter';
  if (event.key === 'Escape' || event.key === 'Tab') return 'leave';
  if (!(apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.shiftKey) return 'types';
  const letter = shortcutLetter(event);
  if (event.altKey) return letter === 'm' ? 'comment' : 'types';
  if (letter === 'k') return 'link';
  return /^[beiu]$/.test(letter) ? 'format' : 'types';
}

/** What a holding field has when its box can take it. */
export interface HeldField {
  value: string;
  start: number;
  end: number;
  /** Enter was the last key. */
  entered: boolean;
}

export interface HeldWords {
  text: string;
  /** The selection in `text`. */
  start: number;
  end: number;
  /** Enter was pressed on it: the box sends it as it would its own. */
  sends: boolean;
}

/** A line break, or a run of spaces with one in it, is one space: the boxes take one line. */
const oneLine = (text: string): string => text.replace(/\s*\p{Cc}[\s\p{Cc}]*/gu, ' ');

/** `@` opens the list of people, which Enter picks from. A link with a space in it is still to be finished. */
function canSend(text: string, box: HeldBox): boolean {
  const words = text.trim();
  return words !== '' && (box === 'link' ? !/\s/.test(words) : !/(^|\s)@/.test(words));
}

export function heldWords({ value, start, end, entered }: HeldField, box: HeldBox): HeldWords {
  const text = oneLine(value);
  const place = (at: number): number => Math.min(oneLine(value.slice(0, at)).length, text.length);
  return { text, start: place(start), end: place(end), sends: entered && canSend(text, box) };
}
