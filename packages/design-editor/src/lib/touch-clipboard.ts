/**
 * An Apple touch device with a hardware keyboard raises no clipboard event for ⌘C, ⌘X or ⌘V while nothing
 * editable has the focus, so the editor has to ask for the command itself.
 */

const COMMANDS = { c: 'copy', x: 'cut', v: 'paste' } as const;

export interface KeyboardDevice {
  apple: boolean;
  touchPoints: number;
}

export function touchClipboardCommand(letter: string, ctrl: boolean, device: KeyboardDevice): 'copy' | 'cut' | 'paste' | null {
  // One touch point is not a touch screen: a desktop reports none.
  if (ctrl || !device.apple || device.touchPoints < 2) return null;
  return letter === 'c' || letter === 'x' || letter === 'v' ? COMMANDS[letter] : null;
}
