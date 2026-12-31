/** The paper that the shell prints on, and what the page answers about the size it needs. */

import type { Sheets } from './sheets.ts';

/** The height of a letter sheet at 96 pixels to the inch, upright and on its side. */
export const PAPER_HEIGHT = { portrait: 1056, landscape: 816 };
/** The longest sheet of a plain print. */
export const LONGEST_SHEET = 1160;
/** Room under a page on one piece of paper, so that rounding does not start another. */
export const SPARE_ROOM = 40;

/** The size of the print: all of it, and one sheet. */
export interface PrintSize {
  h: number;
  page: number;
  /** The page prints to the edge of the paper. */
  bleed?: true;
}

export interface PageOnPaper extends Sheets {
  /** The height of the paper. */
  paper: number;
  /** For the plain paper of the browser, and not for sheets made to fit the page. */
  isPlain: boolean;
  /** The page asks for paper without margins. */
  isMarginless: boolean;
  /** The sheet that holds all there is, though the page is longer. */
  endsWithin: number | undefined;
  /** How long the page may get when its folded panels open; 0 when they do not matter. */
  openHeight: number;
  /** The page is as wide as no whole number of pixels: heights are rounded on the way to the printer. */
  hasRoundedWidth: boolean;
}

export function sizeOnPaper(page: PageOnPaper): PrintSize {
  const { paper, isPlain, isMarginless, endsWithin, openHeight, hasRoundedWidth } = page;
  let { height, sheet } = page;
  if (isMarginless && sheet === height && endsWithin !== undefined) height = sheet = endsWithin;
  if (openHeight > height) height = sheet = openHeight;
  // With margins, a page without its own would leave an edge around a ground meant to fill the sheet.
  const bleeds = isMarginless && (sheet < height || height < paper || height % paper <= 1);
  const fillsPaper = bleeds && height + SPARE_ROOM > paper;
  if (isPlain && hasRoundedWidth && !fillsPaper && sheet === height) height = sheet = height + SPARE_ROOM;
  return { h: height, page: sheet, ...(bleeds && { bleed: true }) };
}
