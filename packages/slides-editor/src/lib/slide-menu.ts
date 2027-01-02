/** What the slide menu's rows say and why they are unavailable. */

import { uiFormat, uiText } from '../i18n/locale.ts';

export interface MenuSlides {
  /** Slides the menu acts on, and slides in the deck. */
  count: number;
  total: number;
  /** One of them has saved content the editor cannot read. */
  held: boolean;
}

/** Why rows are unavailable; null for the ones that can be used. */
export interface SlideMenuRefusals {
  /** Cut and Delete. */
  remove: string | null;
  /** Skip and Unskip. */
  change: string | null;
  /** Copy and Duplicate. */
  copy: string | null;
}

/** The first thing in the way of each kind of row. */
export function slideMenuRefusals({ count, total, held }: MenuSlides): SlideMenuRefusals {
  const many = count > 1;
  const change = !held ? null
    : many ? uiText('One of these can\u2019t be edited until its saved content is fixed')
    : uiText('Can\u2019t be edited until its saved content is fixed');
  const copy = !held ? null
    : many ? uiText('One of these can\u2019t be copied until its saved content is fixed')
    : uiText('Can\u2019t be copied until its saved content is fixed');
  return { remove: count >= total ? uiText('A presentation needs at least one slide') : change, change, copy };
}

/** The Paste row for `copied` slides on the menus' clipboard (0 when it holds something else, or nothing). */
export function slidePasteRow(copied: number): { label: string; refusal: string | null } {
  return {
    label: copied > 1 ? uiFormat`Paste ${copied} slides after` : uiText('Paste slide after'),
    refusal: copied > 0 ? null : uiText('This menu can only paste right after you copy or cut here.'),
  };
}

/** The moves that change anything for the slide `at` a place among `total`. */
export function slideMoves(at: number, total: number): { back: boolean; on: boolean } {
  return { back: at > 0, on: at >= 0 && at < total - 1 };
}
