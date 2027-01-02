/**
 * When a page shown in place of its link card is offered a connection to
 * the board, and what shows over it. A connected link (`preview.page`) is
 * one more reader of the board, with the same limits as an embed that can
 * change it.
 */

import type { LinkElement } from '@openartifactsai/whiteboard-core';

export { canEditInCard } from '@openartifactsai/editor-kit/card-in-use';

/** Below this width (board pixels) the connected mark shows as an icon only. */
export const CONNECTED_WORDS_MIN_WIDTH = 560;

/** The size the connection question is laid out at; it is scaled to fit the card. */
export const CONNECT_ASK_SIZE = { w: 304, h: 134, foot: 46 } as const;

/**
 * Whether the switch that connects a shown page to the board appears: connected, asked or turned down, or a plain
 * page; never while people from outside keep pages apart from the board (`isolated`), or it is not known yet.
 */
export function offersConnection(link: LinkElement, type: string | undefined, state: { asked: boolean; declined: boolean; isolated: boolean | undefined }): boolean {
  const shown = link.preview;
  if (shown === undefined || state.isolated !== false) return false;
  return shown.page === true || state.asked || state.declined || type === 'page';
}

/**
 * What shows over a shown page: the question once it asks, a mark once its link connects it, the
 * reason a connected one is kept apart from the board while `isolated`, or nothing (also until `isolated` is known).
 */
export function connectionOverlay(state: { connected: boolean; asked: boolean; canEdit: boolean; locked: boolean; declined: boolean; isolated: boolean | undefined }): 'ask' | 'connected' | 'apart' | undefined {
  if (state.isolated === undefined) return undefined;
  if (state.isolated) return state.connected ? 'apart' : undefined;
  if (state.connected) return 'connected';
  if (state.asked && state.canEdit && !state.locked && !state.declined) return 'ask';
  return undefined;
}

/** How much the question is scaled to fit a card `w` × `h`, never above `zoomCap`. */
export function connectAskScale(w: number, h: number, zoomCap = 2): number {
  return Math.max(0, Math.min(zoomCap, w / CONNECT_ASK_SIZE.w, (h - CONNECT_ASK_SIZE.foot) / CONNECT_ASK_SIZE.h));
}

/** `preview` connected (`on`) or not; the rest of it stays. */
export function withConnection(preview: NonNullable<LinkElement['preview']>, on: boolean): NonNullable<LinkElement['preview']> {
  const { page: _page, ...rest } = preview;
  return on ? { ...rest, page: true } : rest;
}
