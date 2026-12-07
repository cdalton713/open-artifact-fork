/**
 * Prototype view (the View control's "Prototype"): the canvas shows one
 * screen, hides every other artboard and note, and fits the screen. The
 * screen plays while the properties panel is closed; opening the panel edits
 * it. Canvas goes back to the whole page, at the camera it had.
 *
 * The view store holds the state (`screen`, state/view.ts); this moves the
 * camera and keeps the screen on the page shown. lib/prototype-screens.ts has
 * the rules without the stores.
 */

import { useMemo } from 'react';
import { pageOf, type Canvas } from '@openartifactsai/design-core';
import { useDocument } from '../state/document.ts';
import { MIN_ZOOM, NO_SELECTION, useView, type Camera, type Selection } from '../state/view.ts';
import { prototypeScreens, screenCamera, screenOnPage, screenView, shownOnCanvas, startScreen, type ScreenGroup } from '../lib/prototype-screens.ts';
import { selectedBoardsOf } from '../lib/selection.ts';
import { pendingFit, viewportSize, zoomToFit } from './viewport.ts';

/** The camera the canvas had when Prototype view started, and on which page. */
let canvasCamera: { page: string | null; camera: Camera } | null = null;

/** The screens of the design as it is now. */
export function screensNow(): ScreenGroup[] {
  return prototypeScreens(useDocument.getState().canvas);
}

/** The screens, for components. */
export function useScreens(): ScreenGroup[] {
  const boards = useDocument((s) => s.canvas.boards);
  const order = useDocument((s) => s.canvas.order);
  const pages = useDocument((s) => s.canvas.pages);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => screensNow(), [boards, order, pages]);
}

/** The artboards the canvas shows on a page: the screen alone in Prototype view. */
export function shownBoards(canvas: Canvas, page: string | null): string[] {
  return shownOnCanvas(canvas, page, useView.getState().screen?.file ?? null).boards;
}

/** The notes the canvas shows on a page: none in Prototype view. */
export function shownNotes(canvas: Canvas, page: string | null): string[] {
  return shownOnCanvas(canvas, page, useView.getState().screen?.file ?? null).notes;
}

/** Fits the screen in the canvas (once the canvas has measured itself: until then its first fit does it). */
export function fitScreen(): void {
  const view = useView.getState();
  const entry = view.screen ? useDocument.getState().canvas.boards[view.screen.file] : undefined;
  if (!entry || pendingFit.current) return;
  view.setCamera(screenCamera(entry, viewportSize, MIN_ZOOM));
}

/** A selection of just this screen is kept; anything else is dropped. */
function keptFor(selection: Selection, file: string): Selection {
  return selection.kind === 'objects' && selection.notes.length === 0 && selection.boards.length === 1 && selection.boards[0] === file ? selection : NO_SELECTION;
}

/** Shows an artboard as the screen, turning to its page; starts Prototype view when it is off. */
export function openScreen(file: string, keepSelection = false): void {
  const { canvas } = useDocument.getState();
  const entry = canvas.boards[file];
  if (!entry || entry.frameless) return;
  let view = useView.getState();
  if (view.mode === 'focused') {
    useView.setState({ screenBehind: null });
    view.focus(null);
    view = useView.getState();
  }
  if (!view.screen) canvasCamera = { page: view.page, camera: view.camera };
  const selection = keepSelection ? keptFor(view.selection, file) : NO_SELECTION;
  const page = pageOf(canvas, entry);
  if (page !== view.page) view.setPage(page);
  useView.getState().setScreen(screenView(canvas, file, useView.getState().screen));
  useView.setState({ screenBehind: null });
  if (useView.getState().selection !== selection) useView.getState().select(selection);
  fitScreen();
}

/** Starts Prototype view on a selected screen, the last one shown, or the page's first. */
export function enterPrototype(): void {
  const view = useView.getState();
  const file = startScreen(screensNow(), selectedBoardsOf(view.selection), view.lastScreen, view.page);
  if (file) openScreen(file, true);
}

/**
 * Leaves Prototype view. The camera goes back to where the canvas was, unless
 * `keepCamera` (by default: when something on the screen is selected, so it
 * stays in view).
 */
export function exitPrototype(keepCamera?: boolean): void {
  const view = useView.getState();
  useView.setState({ screenBehind: null });
  if (!view.screen) return;
  const keep = keepCamera ?? view.selection.kind !== 'none';
  view.setScreen(null);
  const before = canvasCamera;
  canvasCamera = null;
  if (keep) return;
  if (before && before.page === useView.getState().page) useView.getState().setCamera(before.camera);
  else zoomToFit();
}

/** Canvas or Prototype, from the View control. */
export function setCanvasView(next: 'canvas' | 'prototype'): void {
  if (next === 'prototype') enterPrototype();
  else exitPrototype();
}

/** Fill (the screen takes the whole canvas while it plays) or Fit (its own size, scaled down to fit). */
export function setScreenFit(fit: boolean): void {
  const { screen, setScreen } = useView.getState();
  if (!screen || screen.fit === fit) return;
  setScreen({ ...screen, fit });
  if (fit) fitScreen();
}

/** Whether a playing screen fills the canvas (Fill). */
export function screenFills(state: { screen: { fit: boolean } | null; playing: string | null; mode: string }): boolean {
  return state.mode === 'canvas' && state.screen !== null && !state.screen.fit && state.playing !== null;
}

/** A link to `file` from a playing screen: shows it as the screen. Returns false when Prototype view is off. */
export function followScreenLink(file: string): boolean {
  if (!useView.getState().screen) return false;
  openScreen(file);
  return true;
}

let stopped: (() => void) | null = null;

/**
 * Keeps Prototype view in step with the design: a screen moved to another
 * page or deleted gives way to the first screen of the page shown (or the
 * view ends), and the screen behind the focused view comes back when it
 * closes.
 */
export function startPrototype(): () => void {
  if (stopped) return stopped;
  const check = (): void => {
    const view = useView.getState();
    if (view.mode === 'canvas' && view.screenBehind) {
      const behind = view.screenBehind;
      if (useDocument.getState().canvas.boards[behind]) openScreen(behind);
      else useView.setState({ screenBehind: null });
      return;
    }
    if (!view.screen) return;
    const { canvas } = useDocument.getState();
    const next = screenOnPage(canvas, prototypeScreens(canvas), view.screen.file, view.page);
    if (next === undefined) exitPrototype(true);
    else if (next !== view.screen.file) openScreen(next);
  };
  const offView = useView.subscribe((state, previous) => {
    if (state.page !== previous.page || state.mode !== previous.mode || state.screen !== previous.screen) check();
  });
  const offDocument = useDocument.subscribe((state, previous) => {
    if (state.canvas.boards !== previous.canvas.boards || state.canvas.pages !== previous.canvas.pages) check();
  });
  stopped = () => {
    offView();
    offDocument();
    stopped = null;
  };
  return stopped;
}
