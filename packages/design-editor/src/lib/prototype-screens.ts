/**
 * Prototype view, without the stores: which artboards are its screens, the
 * screen it starts on, what the canvas keeps while one shows, and the camera
 * that fits it.
 *
 * The canvas shows one screen and hides every other artboard and note.
 * Screens are the framed artboards (not frameless ones), page by page in
 * reading order. A static artboard can share a sequence with a prototype.
 */

import { boardsOnPage, notesOnPage, pageOf, readingOrder, readingRows, type BoardEntry, type Canvas } from '@openartifactsai/design-core';
import type { DesignAnchor } from './comment-anchors.ts';

/** One page's screens. */
export interface ScreenGroup {
  /** The page id (`null`: the canvas has no pages). */
  page: string | null;
  name: string;
  screens: string[];
}

/** The screen shown: its artboard, and Fit (its own size, scaled down) or Fill (the whole canvas). */
export interface ScreenView {
  file: string;
  fit: boolean;
}

/** Room kept around a fitted screen: the bars above and below, a gutter at the sides. */
export const SCREEN_INSET = { x: 24, y: 72 } as const;

/** Full screen has nothing to stay clear of. */
export const NO_INSET = { x: 0, y: 0 } as const;

export { readingOrder, readingRows };

/** The screens, page by page; pages without any are left out. */
export function prototypeScreens(canvas: Canvas): ScreenGroup[] {
  const pages: { id: string | null; name: string }[] = canvas.pages.length ? canvas.pages : [{ id: null, name: 'Page 1' }];
  return pages.map((page) => ({
    page: page.id,
    name: page.name,
    screens: readingOrder(canvas, boardsOnPage(canvas, page.id).filter((path) => !canvas.boards[path]!.frameless)),
  })).filter((group) => group.screens.length > 0);
}

/** Whether an artboard is a screen. */
export function isScreen(groups: readonly ScreenGroup[], path: string): boolean {
  return groups.some((group) => group.screens.includes(path));
}

/**
 * Continue a running board, or start the selection even if it's a still.
 * The previous screen and preference for a prototype apply within this page.
 */
export function startScreen(
  groups: readonly ScreenGroup[],
  selected: readonly string[],
  last: string | null,
  page: string | null,
  boards: Canvas['boards'] = {},
  playing: string | null = null,
): string | undefined {
  const all = groups.flatMap((group) => group.screens);
  const local = groups.find((group) => group.page === page)?.screens ?? all;
  return (
    all.find((path) => path === playing) ??
    all.find((path) => selected.includes(path)) ??
    local.find((path) => path === last) ??
    local.find((path) => boards[path]?.is_interactive) ??
    local[0]
  );
}

/** The screen a page shows: the one shown when it is still on that page, else the page's first (undefined: the page has none). */
export function screenOnPage(canvas: Canvas, groups: readonly ScreenGroup[], file: string, page: string | null): string | undefined {
  const entry = canvas.boards[file];
  if (entry && !entry.frameless && pageOf(canvas, entry) === page) return file;
  return groups.find((group) => group.page === page)?.screens[0];
}

/** Whether an artboard played on the canvas is gone from the page shown: deleted, moved away, or the page was left. */
export function playedAway(canvas: Canvas, file: string, page: string | null): boolean {
  const entry = canvas.boards[file];
  return !entry || pageOf(canvas, entry) !== page;
}

/** A screen starts in Fit unless its artboard asks to fill; the same screen keeps its choice. */
export function screenView(canvas: Canvas, file: string, previous: ScreenView | null): ScreenView {
  return { file, fit: previous?.file === file ? previous.fit : canvas.boards[file]?.expand !== 'fill' };
}

/** What the canvas shows: with a screen, that artboard alone; else the page's artboards and notes. */
export function shownOnCanvas(canvas: Canvas, page: string | null, screen: string | null): { boards: string[]; notes: string[] } {
  if (screen === null) return { boards: boardsOnPage(canvas, page), notes: notesOnPage(canvas, page) };
  return { boards: canvas.boards[screen] ? [screen] : [], notes: [] };
}

/** The camera (screen = world × zoom + offset) that fits a screen in the viewport, never above 100%. */
export function screenCamera(entry: Pick<BoardEntry, 'x' | 'y' | 'w' | 'h'>, viewport: { width: number; height: number }, minZoom: number, inset: { x: number; y: number } = SCREEN_INSET): { x: number; y: number; zoom: number } {
  const zoom = Math.max(
    minZoom,
    Math.min(1, (viewport.width - inset.x * 2) / Math.max(1, entry.w), (viewport.height - inset.y * 2) / Math.max(1, entry.h)),
  );
  return {
    zoom,
    x: viewport.width / 2 - (entry.x + entry.w / 2) * zoom,
    y: viewport.height / 2 - (entry.y + entry.h / 2) * zoom,
  };
}

/**
 * Whether a comment shows with a screen: one on the screen (an element of
 * it, the artboard, an area over it) or on bare canvas does; one on another
 * artboard or on a note does not.
 */
export function anchorOnScreen(anchor: DesignAnchor, screen: string): boolean {
  switch (anchor.kind) {
    case 'element':
    case 'board':
      return anchor.board === screen;
    case 'note':
      return false;
    case 'area': {
      const frame = anchor.frame;
      if (!frame) return true;
      if (frame.kind === 'boards') return frame.boards.includes(screen);
      if (frame.kind === 'element') return frame.board === screen;
      return false;
    }
    default:
      return true;
  }
}
