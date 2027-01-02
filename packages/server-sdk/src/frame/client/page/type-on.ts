/** Typing on in the field a reload gives the focus back to. */

/**
 * A key the person presses while nothing has the focus: `giveFocus` runs, and when something has it then, the browser
 * types there, and the page hears the key there instead of on its body. Answers whether that was so.
 */
export function typeInto(ev: KeyboardEvent, giveFocus: () => void): boolean {
  const { body } = document;
  if (!ev.isTrusted || ev.key === 'Escape' || ev.defaultPrevented || ev.target !== body || document.activeElement !== body) return false;
  giveFocus();
  const field = document.activeElement;
  if (!field || field === body) return false;
  ev.stopImmediatePropagation();
  const { key, code, location, repeat, isComposing, keyCode, ctrlKey, shiftKey, altKey, metaKey } = ev;
  const there = new KeyboardEvent(ev.type, {
    key, code, location, repeat, isComposing, keyCode, ctrlKey, shiftKey, altKey, metaKey,
    modifierAltGraph: ev.getModifierState('AltGraph'), bubbles: true, cancelable: true, composed: true,
  });
  if (!field.dispatchEvent(there)) ev.preventDefault();
  return true;
}

/** The kinds of field that keep their selection to themselves: with no caret to put back, it goes to the end. */
export function caretToEnd(el: Element): void {
  if (!(el instanceof HTMLInputElement) || (el.type !== 'number' && el.type !== 'email')) return;
  const move = (): void => getSelection()?.modify('move', 'forward', 'lineboundary');
  if (document.activeElement === el) move();
  else el.addEventListener('focus', move, { once: true });
}
