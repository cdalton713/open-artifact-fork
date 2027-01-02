/**
 * Makes the links of a drawn slide work in a show: a click, or Enter with the
 * focus on the link itself, calls `follow`. Linked objects can be reached with
 * Tab and are named by where they lead when they have no words of their own.
 * Returns what puts everything back.
 */

import { canLinkNode, walkNodes, type Slide } from '@openartifactsai/slides-core';
import { isComposingKey } from '@openartifactsai/ui';
import { onApplePlatform } from '@openartifactsai/ui/key-chord';
import { namesItself, opensLink, type LinkLead } from '../../lib/show-link.ts';

/** Marks a link that opens, so a click on it does not turn the slide. */
const LINK_MARK = 'data-presenter-link';

/** Where a link on the slide leads, and the words for the slide it jumps to. */
export interface ShowLink {
  lead: LinkLead;
  slide?: string;
}

const opens = ({ lead }: ShowLink): boolean => lead === 'web' || typeof lead === 'number';

/** A press on a link leaves the focus on it; the show's keys go on once it is back on the show. */
function giveBackFocus(link: Element): void {
  const page = link.ownerDocument;
  const released = (): void => {
    setTimeout(() => {
      if (page.activeElement !== link || page.getSelection()?.isCollapsed === false) return;
      link.parentElement?.closest<HTMLElement>(`[tabindex]:not([${LINK_MARK}])`)?.focus({ preventScroll: true });
    });
  };
  page.addEventListener('mouseup', released, { capture: true, once: true });
}

export function armLinks(box: HTMLElement, slide: Slide, about: (href: string) => ShowLink, follow: (href: string) => void): () => void {
  const armed = new AbortController();
  const listen = { signal: armed.signal };
  const restore: Array<() => void> = [];
  const set = (element: Element, name: string, value: string | null): void => {
    const before = element.getAttribute(name);
    if (before === value) return;
    if (value === null) element.removeAttribute(name);
    else element.setAttribute(name, value);
    restore.push(() => (before === null ? element.removeAttribute(name) : element.setAttribute(name, before)));
  };

  const arm = (element: Element, href: string): void => {
    let press: { x: number; y: number } | null = null;
    set(element, LINK_MARK, '');
    element.addEventListener('mousedown', () => giveBackFocus(element), listen);
    element.addEventListener(
      'pointerdown',
      (event) => {
        const { pointerType, clientX: x, clientY: y } = event as PointerEvent;
        press = pointerType === 'touch' ? null : { x, y };
      },
      listen,
    );
    element.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        if (element.closest('[aria-hidden="true"]')) return;
        event.stopPropagation();
        const from = press;
        press = null;
        if (opensLink(event as MouseEvent, from, onApplePlatform())) follow(href);
      },
      listen,
    );
    element.addEventListener(
      'keydown',
      (event) => {
        const key = event as KeyboardEvent;
        if (key.key !== 'Enter' || event.target !== element || isComposingKey(key)) return;
        event.preventDefault();
        if (!key.repeat) element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      },
      listen,
    );
  };

  for (const anchor of box.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href')!;
    const link = about(href);
    if (!opens(link)) {
      set(anchor, 'tabindex', '-1');
      anchor.addEventListener('click', (event) => event.preventDefault(), listen);
      continue;
    }
    arm(anchor, href);
    set(anchor, 'title', href);
    if (link.slide) set(anchor, 'aria-description', link.slide);
  }

  walkNodes(slide, (node, path) => {
    const href = node.link;
    const element = href && canLinkNode(node) ? box.querySelector(`[data-open-artifacts-path="${path.join('.')}"]`) : null;
    if (!href || !element) return;
    const link = about(href);
    if (link.lead === 'dead') element.addEventListener('click', (event) => event.stopPropagation(), listen);
    if (!opens(link)) return;
    arm(element, href);
    set(element, 'role', 'link');
    set(element, 'tabindex', '0');
    set(element, 'aria-hidden', null);
    set(element, 'aria-level', null);
    set(element, namesItself(node) ? 'aria-description' : 'aria-label', link.slide ?? href);
    if (!link.slide) set(element, 'title', href);
  });

  return () => {
    armed.abort();
    for (const undo of restore.reverse()) undo();
  };
}
