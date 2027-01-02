/** Links of a slide in a show: where each leads, what it is called, and which clicks open it. Pure. */

import { isInternalSlideLink, nodeText, type SlideNode } from '@openartifactsai/slides-core';

/**
 * Where a link leads: the index of a slide in the show, or `web`, out of the
 * deck. A jump with no slide to go to is `dead`: a click on it does nothing.
 * One is `idle` where a click turns the slide as it does beside the link: on
 * from the last slide, or to the address of a slide the show leaves out.
 */
export type LinkLead = number | 'web' | 'dead' | 'idle';

/** `linked` is the slide a web address of this deck names, null for any other address. */
export function linkLead(href: string, linked: string | null, ids: readonly string[], at: number): LinkLead {
  const last = ids.length - 1;
  switch (href) {
    case 'next':
      return at < last ? at + 1 : 'idle';
    case 'previous':
      return at > 0 ? at - 1 : 'dead';
    case 'first':
      return last >= 0 ? 0 : 'dead';
    case 'last':
      return last >= 0 ? last : 'dead';
  }
  if (!linked && !isInternalSlideLink(href)) return 'web';
  const index = ids.indexOf(linked ?? href.slice(1));
  return index >= 0 ? index : linked ? 'idle' : 'dead';
}

/** Longest title of the slide a link jumps to, in the words that describe the link. */
export const LINK_TITLE = 42;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** A linked object with a name of its own: words, or a description. An arrow or a dot alone is none. */
export function namesItself(node: SlideNode): boolean {
  if (node.kind === 'box') return node.children.some(namesItself);
  return ('alt' in node && Boolean(node.alt)) || ('ariaLabel' in node && Boolean(node.ariaLabel)) || LETTER_OR_DIGIT.test(nodeText(node));
}

/** The pointer may wander this far between press and release, px. */
const WANDER_PX = 4;

interface LinkClick {
  button: number;
  detail: number;
  ctrlKey: boolean;
  clientX: number;
  clientY: number;
}

/** Whether a click on a link opens it: not after a drag from `press`, nor a click that brings up a menu. */
export function opensLink(click: LinkClick, press: { x: number; y: number } | null, apple: boolean): boolean {
  if (click.button !== 0 || (click.ctrlKey && apple)) return false;
  return click.detail === 0 || !press || Math.hypot(click.clientX - press.x, click.clientY - press.y) <= WANDER_PX;
}
