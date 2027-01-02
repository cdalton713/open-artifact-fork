/** Copy, cut and paste from a keyboard on an Apple touch device, where the keys raise no clipboard events of their own. */

export type ClipboardCommand = 'copy' | 'cut' | 'paste';

const COMMANDS: Readonly<Record<string, ClipboardCommand>> = { KeyC: 'copy', KeyX: 'cut', KeyV: 'paste', c: 'copy', x: 'cut', v: 'paste' };

export interface TouchKeys {
  code: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
}

export interface TouchPlace {
  vendor: string;
  touchPoints: number;
  /** The key went to a field or to text being edited. */
  typing: boolean;
  /** A menu or a dialog is open. */
  overlay: boolean;
  /** Words on the page are selected. */
  wordsSelected: boolean;
}

/** The clipboard command a key press stands for there, or undefined when it is not ours to run. */
export function touchClipboardCommand(event: TouchKeys, place: TouchPlace): ClipboardCommand | undefined {
  if (!place.vendor.includes('Apple') || place.touchPoints === 0 || event.defaultPrevented || place.typing || place.overlay) return undefined;
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return undefined;
  const command = COMMANDS[event.code] ?? COMMANDS[event.key.toLowerCase()];
  return command !== 'paste' && place.wordsSelected ? undefined : command;
}
