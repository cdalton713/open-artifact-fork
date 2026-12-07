/**
 * Prototype view, without the stores: which artboards are its screens, the
 * screen it starts on, what the canvas keeps while one shows, and the camera
 * that fits it.
 *
 * The canvas shows one screen and hides every other artboard and note.
 * Screens are the framed artboards (not frameless ones), page by page in
 * reading order: the interactive ones when the design has any, else all.
 */

import { boardsOnPage, notesOnPage, pageOf, type BoardEntry, type Canvas } from '@openartifactsai/design-core';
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

/** Artboards top to bottom in rows, each row left to right (a row: those starting above the middle of its first). */
export function readingOrder(canvas: Canvas, paths: readonly string[]): string[] {
  const sorted = [...paths].sort((a, b) => canvas.boards[a]!.y - canvas.boards[b]!.y || canvas.boards[a]!.x - canvas.boards[b]!.x);
  const out: string[] = [];
  let row: string[] = [];
  const flush = (): void => {
    out.push(...row.sort((a, b) => canvas.boards[a]!.x - canvas.boards[b]!.x));
    row = [];
  };
  for (const path of sorted) {
    const first = row[0] === undefined ? undefined : canvas.boards[row[0]]!;
    if (first && canvas.boards[path]!.y >= first.y + first.h / 2) flush();
    row.push(path);
  }
  flush();
  return out;
}

/** The screens, page by page; pages without any are left out. */
export function prototypeScreens(canvas: Canvas): ScreenGroup[] {
  const pages: { id: string | null; name: string }[] = canvas.pages.length ? canvas.pages : [{ id: null, name: 'Page 1' }];
  const groups = pages.map((page) => {
    const framed = readingOrder(canvas, boardsOnPage(canvas, page.id).filter((path) => !canvas.boards[path]!.frameless));
    return {
      page: page.id,
      name: page.name,
      prototypes: framed.filter((path) => canvas.boards[path]!.is_interactive === true),
      others: framed.filter((path) => canvas.boards[path]!.is_interactive !== true),
    };
  });
  const interactive = groups.some((group) => group.prototypes.length > 0);
  return groups
    .map((group) => ({ page: group.page, name: group.name, screens: interactive ? group.prototypes : group.others }))
    .filter((group) => group.screens.length > 0);
}

/** Whether an artboard is a screen. */
export function isScreen(groups: readonly ScreenGroup[], path: string): boolean {
  return groups.some((group) => group.screens.includes(path));
}

/**
 * The screen Prototype view starts on: a selected screen, else the last one
 * shown, else the first on the page, else the first of all.
 */
export function startScreen(groups: readonly ScreenGroup[], selected: readonly string[], last: string | null, page: string | null): string | undefined {
  const all = groups.flatMap((group) => group.screens);
  return (
    all.find((path) => selected.includes(path)) ??
    all.find((path) => path === last) ??
    (groups.find((group) => group.page === page)?.screens ?? all)[0]
  );
}

/** The screen a page shows: the one shown when it is still on that page, else the page's first (undefined: the page has none). */
export function screenOnPage(canvas: Canvas, groups: readonly ScreenGroup[], file: string, page: string | null): string | undefined {
  const entry = canvas.boards[file];
  if (entry && !entry.frameless && pageOf(canvas, entry) === page) return file;
  return groups.find((group) => group.page === page)?.screens[0];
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
export function screenCamera(entry: Pick<BoardEntry, 'x' | 'y' | 'w' | 'h'>, viewport: { width: number; height: number }, minZoom: number): { x: number; y: number; zoom: number } {
  const zoom = Math.max(
    minZoom,
    Math.min(1, (viewport.width - SCREEN_INSET.x * 2) / Math.max(1, entry.w), (viewport.height - SCREEN_INSET.y * 2) / Math.max(1, entry.h)),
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
