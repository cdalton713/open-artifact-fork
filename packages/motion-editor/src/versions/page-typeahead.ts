import { isComposingKey } from '@openartifactsai/ui/keys';

export interface NameKeys {
  text: string;
  submit: boolean;
}

const idle = new Set(['Control', 'Meta', 'Alt', 'Shift', 'AltGraph']);
type Key = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'> & { keyCode?: number };

/** null gives the keyboard back to the page. The same object leaves the event alone. */
export function withKey(before: NameKeys, key: Key): NameKeys | null {
  if (before.submit || isComposingKey(key) || idle.has(key.key)) return before;
  if (!key.metaKey && (!key.ctrlKey || key.altKey) && key.key.length === 1) return { text: before.text + key.key, submit: false };
  if (!before.text) return null;
  if (key.key === 'Enter') return { ...before, submit: true };
  if (key.key === 'Backspace') return { text: before.text.slice(0, -1), submit: false };
  return null;
}

/** Keep keys between choosing New Page and the name field taking focus. */
export function collectNameKeys(win: Window): () => NameKeys {
  let keys: NameKeys = { text: '', submit: false };
  const guard = new AbortController();
  const stop = (): void => {
    guard.abort();
    win.clearTimeout(timer);
  };
  const timer = win.setTimeout(stop, 3000);
  const opts = { capture: true, signal: guard.signal };
  win.addEventListener('pointerdown', stop, opts);
  win.addEventListener('keydown', (event) => {
    if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable]')) return stop();
    const next = withKey(keys, event);
    if (!next) return stop();
    if (next === keys) return;
    keys = next;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, opts);
  return () => {
    stop();
    return keys;
  };
}
