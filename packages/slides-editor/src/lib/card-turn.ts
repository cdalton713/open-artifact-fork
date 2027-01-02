/** Turning to another slide in a deck shown live: its link follows, and the frame follows the link. */

import type { NodePath, Slide } from '@openartifactsai/slides-core';
import type { HistoryStep } from '../state/deck.ts';
import { bareAddress, cardAt, placeIn } from './cards.ts';
import { readSlideLink } from './slide-link.ts';

/** What is known of a live frame since it was opened. */
export interface FrameVisit {
  /** The address it was opened at. */
  opened: string;
  /** The place (`#…`) it is at. */
  at: string;
  /** The link it was opened for, and the slide the deck showed first. */
  start?: { href: string; place: string };
}

export const frameVisit = (url: string): FrameVisit => ({ opened: url, at: placeIn(url) });

/** Whether `hash` is the place of a slide in the deck, not of a slide shown on its own. */
export const isSlidePlace = (hash: unknown): hash is string => typeof hash === 'string' && readSlideLink(hash)?.only === false;

/**
 * The deck in the frame shows `place` now, and its card links to `href`. Answers the link to that place when it is not
 * the card's: back at the slide it opened with, the link it was opened for.
 */
export function deckAt(visit: FrameVisit, place: string, href: string): string | undefined {
  visit.at = place;
  const { start } = visit;
  if (!start || (start.href === href && placeIn(href) === place)) {
    visit.start = { href, place };
    return;
  }
  const link = start.place === place && bareAddress(start.href) === bareAddress(href) ? start.href : bareAddress(href) + place;
  return link === href ? undefined : link;
}

/** Where an open frame has to go for its card to show `url`; undefined when it is there. */
export function frameMove(visit: FrameVisit, url: string): string | undefined {
  const place = url === visit.opened && visit.start ? visit.start.place : placeIn(url);
  if (place === visit.at) return;
  visit.at = place;
  return bareAddress(url) + place;
}

/**
 * The link the card at `path` had before the last undo step, when that step only turned its deck and the slide is as it
 * left it: the next turn joins it.
 */
export function turnedFrom(step: HistoryStep | undefined, label: string, slide: Slide, path: NodePath): string | undefined {
  const change = step?.slides[slide.id];
  if (!step || step.label !== label || step.index || Object.keys(step.slides).length !== 1 || !change?.before || change.after !== slide) return;
  const before = cardAt(change.before, path)?.artifact.href;
  return before === cardAt(slide, path)?.artifact.href ? undefined : before;
}
