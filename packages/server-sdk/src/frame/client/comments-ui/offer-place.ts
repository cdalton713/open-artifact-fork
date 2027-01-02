/** Where the offer to comment on selected text goes, in the page frame's pixels. */

import type { SelectedText } from '../page/selection.ts';

/** Kept free around the card, inside the page's frame, and between it and the text. */
const EDGE = 8;
const GAP = 10;

export interface Size {
  width: number;
  height: number;
}

/** Over the middle of the text's first line; under its last line where there is no room above. */
export function offerPlace(text: SelectedText, card: Size, view: Size): { left: number; top: number } {
  const centered = text.x + text.w / 2 - card.width / 2;
  const left = Math.max(EDGE, Math.min(centered, view.width - EDGE - card.width));
  const above = text.y - GAP - card.height;
  if (above >= EDGE) return { left: Math.round(left), top: Math.round(above) };
  return { left: Math.round(left), top: Math.round(Math.max(EDGE, Math.min(text.end + GAP, view.height - EDGE - card.height))) };
}
