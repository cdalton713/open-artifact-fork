/**
 * Typing goes on after a control of the text toolbar, or of a popup of it,
 * has gone from the page with the focus on it.
 */

let control: EventTarget | null = null;

/** Called with whatever in the toolbar and its popups gets the focus. */
export function noteToolbarFocus(target: EventTarget): void {
  control = target;
}

/** What the text does once the focus left a toolbar control for nothing: ends when the window lost it too, takes it when nothing else did. */
export function afterControl(focus: { inWindow: boolean; nowhere: boolean }): 'end' | 'return' | null {
  if (!focus.inWindow) return 'end';
  return focus.nowhere ? 'return' : null;
}

export interface TypedText {
  /** Whether it may take the focus: it is still on the page, and no input method is composing. */
  ready(): boolean;
  focus(): void;
  end(): void;
}

export function watchToolbarFocus(text: TypedText, signal: AbortSignal): void {
  document.addEventListener('focusout', (event) => {
    if (event.relatedTarget || event.target !== control) return;
    setTimeout(() => {
      if (signal.aborted || !text.ready()) return;
      const next = afterControl({ inWindow: document.hasFocus(), nowhere: document.activeElement === document.body });
      if (next === 'end') text.end();
      else if (next === 'return') text.focus();
    }, 0);
  }, { signal });
}
