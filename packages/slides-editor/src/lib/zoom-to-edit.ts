/**
 * Typing on a touch screen: how far the stage zooms in on the text being
 * edited so it can be read, and where in the view the text then lies.
 */

/** Room beside the text, and under it, px. */
const SIDE = 16;
const EDGE = 8;
/** Room for the formatting toolbar next to the text, px. */
const TOOLBAR_ROOM = 76;
/** Type on screen is readable from this size, px. */
const READABLE = 14;
/** A zoom of less than this is not worth moving the slide for. */
const WORTH = 1.2;
/** Two scales closer than this look the same. */
const SAME = 0.01;

/** A page lower than this leaves no room to read what is typed at the usual size, px. */
const LOW_PAGE = 520;
/** What a low page may grow by, as when the keyboard's own bar goes, and still count as low, px. */
const LOW_PAGE_GROWTH = 60;

/** The most room a keyboard that is still on its way up is taken to need: px, and as a share of the window. */
const KEYBOARD = 380;
const KEYBOARD_SHARE = 0.6;

/** What is typed into, in slide px. */
export interface TypedText {
  w: number;
  h: number;
  /** Null when it is not known. */
  fontSize: number | null;
}

export interface TypingView {
  /** The part of the stage nothing covers, px. */
  w: number;
  h: number;
  /** The scale the stage has without the zoom, and the largest it may get. */
  scale: number;
  max: number;
  /** One line of the text has to fit, not the whole box. */
  oneLine: boolean;
  /** The toolbar goes under the text, as the system puts its own menu above it. */
  toolbarBelow: boolean;
}

export interface TypingPlace {
  scale: number;
  /** Room between the top of the view and the text, px. */
  top: number;
}

/** Where the stage goes for `text` to be typed into. The scale stays `view.scale` when the text is readable enough. */
export function zoomForEditing(text: TypedText, view: TypingView): TypingPlace {
  const above = view.toolbarBelow || view.h < TOOLBAR_ROOM * 2 ? EDGE : TOOLBAR_ROOM;
  const taken = above + EDGE + (view.toolbarBelow ? TOOLBAR_ROOM : 0);
  const width = view.w - SIDE * 2;
  const stay: TypingPlace = { scale: view.scale, top: above };
  if (text.w <= 0 || width <= 0) return stay;
  const height = view.oneLine ? (text.fontSize ?? 0) : text.h;
  const readable = text.fontSize ? READABLE / text.fontSize : 0;
  const tall = height > 0 ? Math.max((view.h - taken) / height, readable) : 1;
  const scale = Math.min(width / text.w, tall, 1, view.max);
  return scale >= view.scale * WORTH ? { scale, top: above } : stay;
}

/** The scale to go on with while the same text is typed into: a hardly different one is not worth a move. */
export function steadyScale(current: number, next: number): number {
  return Math.abs(current / next - 1) < SAME ? current : next;
}

/** Whether the zoomed stage goes after the caret: words picked out with the fingers stay where they are, except in a table. */
export function followsCaret({ cell, collapsed }: { cell: boolean; collapsed: boolean }): boolean {
  return cell || collapsed;
}

/** Whether a page `height` px high is low; `lowest` is the least it has been while this text is edited. */
export function isLowPage(height: number, lowest: number | null): boolean {
  return height < LOW_PAGE || (lowest !== null && height < lowest + LOW_PAGE_GROWTH);
}

/** Where a keyboard on its way up will leave the window's lower edge. */
export function aboveKeyboard(windowHeight: number): number {
  return windowHeight - Math.round(Math.min(KEYBOARD, windowHeight * KEYBOARD_SHARE));
}
