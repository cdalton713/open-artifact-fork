/**
 * Web embeds in the board picture (PNG): each running embed's page is drawn
 * into its card as it looks then, as long as all of them together stay
 * under {@link EMBED_SHOTS_BUDGET} pixels; the others stay blank, and the
 * board says how many did.
 *
 * Pure: unit-tested. `services/export.ts` asks the frames
 * (`elements/embed-control.ts`) and `export/paint.ts` draws the pictures.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import type { Box, BoardElement, ElementId, HtmlElement } from '@openartifactsai/whiteboard-core';
import { MAX_EMBED_SHOT_EDGE } from '../elements/embed.ts';

/** Room an embed's page leaves in its element: the tab above the card, and the card's edge round the page. */
export const EMBED_PAGE_INSET = { tab: 24, edge: 1 } as const;

/** The most pixels the embeds' pictures in one board picture take together. */
export const EMBED_SHOTS_BUDGET = 32_000_000;

/** Where an embed's page sits in its element's box. */
export function embedPageBox(box: Box): Box {
  const { tab, edge } = EMBED_PAGE_INSET;
  return { x: box.x + edge, y: box.y + tab + edge, w: box.w - 2 * edge, h: box.h - tab - 2 * edge };
}

/** One embed's picture to ask for, in pixels. */
export interface EmbedShotAsk {
  id: ElementId;
  width: number;
  height: number;
}

/**
 * The embeds to draw at `scale` (board units to pixels), in board order:
 * those with HTML whose frames can draw (`drawable`), while the pixels
 * asked for stay within `budget`, each side at most
 * {@link MAX_EMBED_SHOT_EDGE}. `embeds` counts the embeds with HTML.
 */
export function planEmbedShots(elements: readonly BoardElement[], scale: number, drawable: (id: ElementId) => boolean, budget = EMBED_SHOTS_BUDGET): { asks: EmbedShotAsk[]; embeds: number } {
  const embeds = elements.filter((element): element is HtmlElement => element.type === 'html' && element.html.trim() !== '');
  const asks: EmbedShotAsk[] = [];
  let left = budget;
  for (const embed of embeds) {
    if (!drawable(embed.id)) continue;
    const page = embedPageBox(embed);
    const [w, h] = [page.w * scale, page.h * scale];
    if (w <= 0 || h <= 0 || w * h > left) continue;
    left -= w * h;
    const pixels = (length: number): number => Math.min(MAX_EMBED_SHOT_EDGE, Math.max(1, Math.round(length)));
    asks.push({ id: embed.id, width: pixels(w), height: pixels(h) });
  }
  return { asks, embeds: embeds.length };
}

export function missingPictures(elements: readonly BoardElement[], sources: ReadonlyMap<string, string>, loaded: ReadonlyMap<string, unknown>): number {
  let count = 0;
  for (const item of elements) {
    if (item.type === 'image' && !loaded.has(sources.get(item.id) ?? item.src)) count++;
  }
  return count;
}

/** List omissions in the order someone looking at the exported picture should check them. */
export function boardPictureNotes(blank: number, paged: boolean, missing = 0): string[] {
  const notes: string[] = [];
  if (missing === 1) notes.push(uiText('1 image couldn\u2019t be loaded, so it\u2019s blank in the picture.'));
  else if (missing > 1) notes.push(uiFormat`${missing.toLocaleString('en-US')} images couldn\u2019t be loaded, so they\u2019re blank in the picture.`);
  if (blank > 0) {
    const count = blank === 1 ? uiText('1 web embed is') : uiFormat`${blank.toLocaleString('en-US')} web embeds are`;
    notes.push(paged ? uiFormat`The picture shows only this page, and ${count} blank in it.` : uiFormat`${count} blank in the picture.`);
  } else if (paged) notes.push(uiText('The picture shows only this page.'));
  return notes;
}

/** The title of the notice listing what a board picture leaves out: the first note, and how many more. */
export function pictureNotesTitle(notes: readonly string[]): string | undefined {
  const [first] = notes;
  if (first === undefined) return undefined;
  return notes.length > 1 ? uiFormat`Export notes: ${first} (+${notes.length - 1} more)` : uiFormat`Export notes: ${first}`;
}
