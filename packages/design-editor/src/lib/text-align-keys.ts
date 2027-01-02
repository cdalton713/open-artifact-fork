/** ⇧⌘L / E / R / J (Ctrl+Shift elsewhere): align the selected words. */

export type TextAlign = 'left' | 'center' | 'right' | 'justify';

const BY_CODE: Record<string, TextAlign> = { KeyL: 'left', KeyE: 'center', KeyR: 'right', KeyJ: 'justify' };

export const TEXT_ALIGN_SHORTCUTS: Record<TextAlign, string> = { left: '\u21e7\u2318L', center: '\u21e7\u2318E', right: '\u21e7\u2318R', justify: '\u21e7\u2318J' };

/** The alignment a key press asks for, by the key's place on the keyboard so other layouts work. */
export function textAlignOfKey(press: { key: string; code?: string; meta: boolean; shift: boolean; alt: boolean }): TextAlign | null {
  if (!press.meta || !press.shift || press.alt) return null;
  return BY_CODE[press.code || `Key${press.key.toUpperCase()}`] ?? null;
}

/**
 * What one of these keys does: aligns the words that are selected or being typed; ⇧⌘R with something else
 * selected is Paste to replace; otherwise the key is not ours.
 */
export function alignKeyAction(state: {
  align: TextAlign | null;
  elements: boolean;
  typing: boolean;
  holdsWords: () => boolean;
  selected: boolean;
  busy: boolean;
  /** A menu or dialog is open, or a row of the layers list has the focus. */
  elsewhere: () => boolean;
}): { align: TextAlign } | 'replace' | null {
  const { align } = state;
  if (!align) return null;
  if (state.elements && (state.typing || state.holdsWords())) return { align };
  return align === 'right' && state.selected && !state.typing && !state.busy && !state.elsewhere() ? 'replace' : null;
}
