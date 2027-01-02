/** Objects that link to a slide of their own deck: which slide it is, and what it is called. */

import { canLinkNode, nodeAt, slideTitle, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { uiFormat } from '../i18n/locale.ts';
import { pagerText } from './inline-view.ts';

/** The slide `href` goes to from `current`; null for a web address, a slide that is gone, and past either end. */
export function jumpTarget(href: string, order: readonly string[], current: string | null): string | null {
  if (href.startsWith('#')) return order.find((id) => id === href.slice(1)) ?? null;
  const here = current === null ? -1 : order.indexOf(current);
  const places: Partial<Record<string, number>> = { next: here + 1, previous: here - 1, first: 0, last: order.length - 1 };
  return order[places[href] ?? -1] ?? null;
}

/** What a jump's card calls the slide it goes to: its place and its title, and that the show skips it. */
export function jumpName(slide: Slide, index: number, count: number): string {
  const title = slideTitle(slide);
  if (!slide.hidden) return pagerText(index, count, title).announcement;
  const place = uiFormat`Slide ${index + 1} (skipped)`;
  return title ? `${place}: ${title}` : place;
}

/** The link of the object at `path`, or of the closest one around it. A card for another artifact has its own. */
export function objectLinkAt(slide: Slide, path: NodePath): { path: NodePath; href: string } | null {
  for (let within = path; within.length > 0; within = within.slice(0, -1)) {
    const node = nodeAt(slide, within);
    if (node?.kind === 'box' && node.artifact) return null;
    if (node?.link && canLinkNode(node)) return { path: within, href: node.link };
  }
  return null;
}
