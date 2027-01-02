/**
 * Makes the elements that play builds when clicked (services/click-triggers.ts)
 * into buttons on a drawn slide: a click, or Enter or Space on the element
 * itself, calls `fire`. Returns what puts their attributes back.
 */

import type { Slide } from '@openartifactsai/slides-core';
import { uiText } from '../../i18n/locale.ts';
import { clickTriggers } from '../../services/click-triggers.ts';

/** Marks an element that plays builds, so a click on it does not turn the slide. */
export const TRIGGER_MARK = 'data-presenter-trigger';

/** Has words or a picture's description to be known by. */
function hasName(element: Element): boolean {
  return Boolean(element.textContent?.trim()) || [element, ...element.querySelectorAll('[alt], [aria-label]')].some((part) => part.getAttribute('alt') || part.getAttribute('aria-label'));
}

export function armTriggers(box: HTMLElement, slide: Slide, fire: (id: string) => void): () => void {
  const armed = new AbortController();
  const restore: Array<() => void> = [];
  for (const { id, path } of clickTriggers(slide)) {
    const element = box.querySelector<HTMLElement>(`[data-open-artifacts-path="${path.join('.')}"]`);
    if (!element) continue;
    const attributes = { role: 'button', tabindex: '0', [TRIGGER_MARK]: '', ...(!hasName(element) && { 'aria-label': uiText('Play animation') }) };
    for (const [name, value] of Object.entries(attributes)) {
      const before = element.getAttribute(name);
      element.setAttribute(name, value);
      restore.push(() => (before === null ? element.removeAttribute(name) : element.setAttribute(name, before)));
    }
    const press = (event: Event): void => {
      const innermost = (event.target as Element).closest(`[${TRIGGER_MARK}]`);
      if (innermost === element && !element.closest('[inert]')) fire(id);
    };
    const listen = { capture: true, signal: armed.signal };
    element.addEventListener('click', press, listen);
    element.addEventListener('mousedown', (event) => event.preventDefault(), listen);
    element.addEventListener(
      'keydown',
      (event) => {
        if (event.target !== element || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) press(event);
      },
      listen,
    );
  }
  return () => {
    armed.abort();
    for (const undo of restore.reverse()) undo();
  };
}
