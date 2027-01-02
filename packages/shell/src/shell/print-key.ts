/**
 * Cmd+P (Ctrl+P) pressed on the Shell itself, its bar or a panel: what the person means to print is the page, not the
 * Shell around it. In the page's frame the page and its own shell see to the key.
 */

const onMac = (): boolean => /^(?:Mac|iP)/.test(navigator.platform);
/** The last letter of the Latin blocks in Unicode; Greek, Cyrillic and all other scripts come after it. */
const LAST_LATIN_LETTER = 0x24f;

/** On a keyboard set to a script without the letter, the key that has it, as for the browser's own shortcut. */
export function isPrintKey(ev: Pick<KeyboardEvent, 'key' | 'keyCode' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>, mac = onMac()): boolean {
  if (ev.altKey || ev.shiftKey || ev.isComposing || ev.metaKey !== mac || ev.ctrlKey === mac) return false;
  return ev.key.toLowerCase() === 'p' || (ev.keyCode === 80 && ev.key.charCodeAt(0) > LAST_LATIN_LETTER);
}

/** `print` prints the page and answers whether it could; the browser keeps the key where it could not. Returns how to stop. */
export function watchPrintKey(print: (again: boolean) => boolean): () => void {
  const onKey = (ev: KeyboardEvent): void => {
    if (isPrintKey(ev) && !document.fullscreenElement && print(ev.repeat)) ev.preventDefault();
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}
