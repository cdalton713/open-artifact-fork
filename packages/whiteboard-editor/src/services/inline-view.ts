/**
 * Runs the small view of a board shown inside another artifact (`ui/InlineBoardView.tsx` draws it, the rules are in
 * `lib/inline-view.ts`, presses on the board are in `inline-press.ts`).
 *
 * It alone fits the camera: the view shows everything there is to show until the person moves it, and goes back to that
 * with Reset view, or once they leave the frame. Any camera set by other code counts as the person's move.
 */

import { create } from 'zustand';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { asksAgain, frameHeight } from '@openartifactsai/editor-kit/frame-height';
import { startPartReport } from '@openartifactsai/editor-kit/part-report';
import type { ChromeCommand } from '@openartifactsai/runtime';
import { boardPageAnchor, elementAnchor, groupAnchor, type BoardElement, type PageId } from '@openartifactsai/whiteboard-core';
import { surfaceRef } from '../canvas/surface.ts';
import { panBy, type Camera, type Point, type Rect } from '../lib/camera.ts';
import { localCardHost } from '../lib/card-size.ts';
import { INLINE_MARGIN, fitInline, frameShape, holdInFrame, inlineKeyAction, itemsShownAt, pageShownAt, showsWholePage, tallPart, typingZoom, zoomToField } from '../lib/inline-view.ts';
import { setOpenPage, useBoard } from '../state/board.ts';
import { boundCamera, useCamera } from '../state/camera.ts';
import { useMeasures } from '../state/measures.ts';
import { useSelection, type TextEditTarget } from '../state/selection.ts';
import { canEditBoard } from './actions.ts';
import { announce, notify } from './announce.ts';
import { redo, undo } from './commands.ts';
import { placeThere } from './deep-links.ts';
import { undoKeyCommand } from './keyboard.ts';
import { PAGE_LINK_GONE_MESSAGE } from './link-card.ts';
import { contentBounds } from './navigation.ts';
import { PAGE_MESSAGES, listedPages } from './pages.ts';
import { maybeSession } from './session.ts';
import { onShellCommand } from './shell.ts';
import { setCamera, zoomTo } from './viewport.ts';

interface InlineView {
  /** The fragment the board was opened at: a page, an item or a group (`''`: the board). */
  place: string;
  /** The person moved the view off the fitted one. */
  moved: boolean;
}

export const useInlineView = create<InlineView>()(() => ({ place: '', moved: false }));

const typing = (): boolean => useSelection.getState().editing !== null;

/* -------------------------------------------------------------------------- */
/* The fitted view                                                            */
/* -------------------------------------------------------------------------- */

/** The bounds of what is shown (`undefined`: nothing is), and whether that is one place on the board, not all of a page. */
let content: Rect | undefined;
let part = false;
/** Set while this module moves the camera. */
let moving = false;

function moveView(camera: Camera): void {
  moving = true;
  setCamera(camera);
  moving = false;
}

/** Shows everything there is to show. */
export function fitInlineView(): void {
  useInlineView.setState({ moved: false });
  const { width, height } = useCamera.getState();
  if (content !== undefined && width > 1 && height > 1) moveView(fitInline(content, width, height));
}

/** Zooms about the middle of the view. */
export function zoomInlineView(factor: number): void {
  if (content !== undefined) zoomTo(useCamera.getState().camera.zoom * factor);
}

/** After the frame or what it shows changed: a view nobody moved is fitted again, a moved one kept on the content. */
function settleView(): void {
  if (typing()) return;
  if (useInlineView.getState().moved && content !== undefined) setCamera(useCamera.getState().camera);
  else fitInlineView();
}

/* -------------------------------------------------------------------------- */
/* The frame's height                                                         */
/* -------------------------------------------------------------------------- */

/** What the height was last asked for: the shape the content had when it first showed, and the frame's width. */
let asked: { part: boolean; shape: number; width?: number } | undefined;

function askForHeight(): void {
  if (document.fullscreenElement !== null) return;
  if (asked?.part !== part) {
    const shape = frameShape(content, part);
    if (shape === undefined) return;
    asked = { part, shape };
  }
  const { width, height } = useCamera.getState();
  if (width <= 1 || !asksAgain(asked.width, width)) return;
  asked.width = width;
  const shell = maybeSession()?.shell;
  if (!shell?.embedSize) return;
  const query = new URLSearchParams(location.search);
  const readCard = part && query.get('open_artifacts_card') === 'read' && query.get('open_artifacts_embed') !== '1' && localCardHost(new URL(shell.origin));
  const tall = readCard ? tallPart(asked.shape, width, height) : undefined;
  shell.embedSize(frameHeight({ width, shape: asked.shape, screenHeight: window.screen.availHeight, margin: INLINE_MARGIN }), tall);
}

/* -------------------------------------------------------------------------- */
/* What is shown                                                              */
/* -------------------------------------------------------------------------- */

/** The items on show: those of the open page, or of the one place the view was opened at. */
export function inlineItems(): readonly BoardElement[] {
  return itemsShownAt(useInlineView.getState().place, useBoard.getState().board.content.elements);
}

function showContent(): void {
  const shown = inlineItems();
  content = contentBounds(shown);
  part = shown !== useBoard.getState().board.content.elements;
  settleView();
}

let drawing: ReturnType<typeof setTimeout> | undefined;

/** Looks again once what changed is drawn and measured; only then is the content's shape known. */
function contentChanged(): void {
  drawing ??= setTimeout(() => {
    drawing = undefined;
    showContent();
    askForHeight();
  }, 0);
}

/** Opens the page of the board the place is on. */
function openPlace(): void {
  const { status, whole } = useBoard.getState();
  if (status === 'loading') return;
  const page = pageShownAt(useInlineView.getState().place, whole.content);
  if (page !== undefined) setOpenPage(page);
  showContent();
  contentChanged();
}

/** Shows what a fragment names; one that names nothing here changes nothing. */
function goToPlace(hash: string): void {
  if (!showsWholePage(hash) && pageShownAt(hash, useBoard.getState().whole.content) === undefined) return;
  useInlineView.setState({ place: hash, moved: false });
  openPlace();
}

function commandPlace(command: ChromeCommand): string | undefined {
  if (command.cmd === 'goto_element') return elementAnchor(command.id);
  if (command.cmd === 'goto_group') return groupAnchor(command.group);
  return command.cmd === 'goto_board_page' ? boardPageAnchor(command.page) : undefined;
}

/** Turns to another page of the board. */
export function turnInlinePage(id: PageId): void {
  const page = listedPages().find((each) => each.id === id);
  if (page === undefined) {
    announce(PAGE_LINK_GONE_MESSAGE);
    notify(PAGE_LINK_GONE_MESSAGE);
    return;
  }
  setOpenPage(id);
  announce(PAGE_MESSAGES.shown(page.name));
}

/* -------------------------------------------------------------------------- */
/* Typing in place                                                            */
/* -------------------------------------------------------------------------- */

/** The editor takes a moment to open: how often it is looked for, and how many times. */
const FIELD_WAIT_MS = 60;
const FIELD_LOOKS = 50;

/** The view the typing started from, and where the double-click that started it was. */
let before: { camera: Camera; moved: boolean; zoomed: boolean } | undefined;
let pressedAt: Point | undefined;
let looking: ReturnType<typeof setTimeout> | undefined;

/** Starts typing in words on the board; `at` is where they were pressed, in the view. */
export function typeInline(target: TextEditTarget, at: Point): void {
  pressedAt = at;
  useSelection.getState().edit(target);
}

/** Zooms in on the field being typed in when its words are too small to read. */
function zoomForTyping(looks: number): void {
  const field = document.activeElement?.closest<HTMLElement>('.wb-edit');
  const surface = surfaceRef.current;
  if (before === undefined || surface === null) return;
  if (field == null) {
    if (looks > 1) looking = setTimeout(() => zoomForTyping(looks - 1), FIELD_WAIT_MS);
    return;
  }
  const { camera, width, height } = useCamera.getState();
  const box = field.getBoundingClientRect();
  const frame = surface.getBoundingClientRect();
  // A section's title keeps a size of its own as the board zooms.
  const scale = field.closest('.wb-container-title') !== null && field.offsetHeight > 0 ? box.height / field.offsetHeight : camera.zoom;
  const factor = typingZoom(Number.parseFloat(getComputedStyle(field).fontSize) * scale);
  if (factor === undefined) return;
  before.zoomed = true;
  const place = { x: box.left - frame.left, y: box.top - frame.top, w: box.width, h: box.height };
  moveView(zoomToField(camera, factor, pressedAt ?? { x: place.x + place.w / 2, y: place.y + place.h / 2 }, place, width, height));
}

function startTyping(): void {
  before = { camera: useCamera.getState().camera, moved: useInlineView.getState().moved, zoomed: false };
  looking = setTimeout(() => zoomForTyping(FIELD_LOOKS), 0);
}

function endTyping(): void {
  clearTimeout(looking);
  pressedAt = undefined;
  const from = before;
  before = undefined;
  if (from?.moved !== true) fitInlineView();
  else if (from.zoomed) setCamera(from.camera);
}

/* -------------------------------------------------------------------------- */
/* Keys and focus                                                             */
/* -------------------------------------------------------------------------- */

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || typing() || isComposingKey(event)) return;
  if (event.target instanceof Element && event.target.closest('[role="menu"]') !== null) return;
  const step = canEditBoard() ? undoKeyCommand(event) : undefined;
  if (step !== undefined) {
    event.preventDefault();
    if (step === 'undo') undo();
    else redo();
    return;
  }
  const action = inlineKeyAction(event, useInlineView.getState().moved);
  if (action === undefined || content === undefined) return;
  event.preventDefault();
  if (action.kind === 'reset') fitInlineView();
  else if (action.kind === 'zoom') zoomInlineView(action.factor);
  else setCamera(panBy(useCamera.getState().camera, action.dx, action.dy));
}

/** Leaving the frame puts a moved view back. Whether focus went is known only once the event is over. */
function onLeave(): void {
  setTimeout(() => {
    if (!document.hasFocus() && useInlineView.getState().moved && !typing()) fitInlineView();
  }, 0);
}

/** A moved view holds the focus, so that the arrow keys reach it and leaving it is noticed. */
function keepFocus(): void {
  if (!useInlineView.getState().moved || typing()) return;
  if (document.hasFocus() && document.activeElement === document.body) surfaceRef.current?.focus({ preventScroll: true });
}

/* -------------------------------------------------------------------------- */
/* Start                                                                      */
/* -------------------------------------------------------------------------- */

/** Starts the small view; returns a function that stops it. */
export function startInlineView(): () => void {
  useInlineView.setState({ place: location.hash, moved: false });
  const onHash = (): void => goToPlace(location.hash);
  const stops = [
    boundCamera((camera) => {
      const { width, height } = useCamera.getState();
      return content === undefined || width <= 1 || height <= 1 ? camera : holdInFrame(camera, content, width, height);
    }),
    useCamera.subscribe((state, previous) => {
      if (state.camera !== previous.camera && !moving && content !== undefined) useInlineView.setState({ moved: true });
      if (state.width === previous.width && state.height === previous.height) return;
      askForHeight();
      settleView();
    }),
    useBoard.subscribe((state, previous) => {
      if (previous.status === 'loading' && state.status !== 'loading') openPlace();
      else if (state.page !== previous.page) {
        useInlineView.setState({ moved: false });
        showContent();
      }
      if (state.board !== previous.board) contentChanged();
    }),
    useMeasures.subscribe(contentChanged),
    useSelection.subscribe((state, previous) => {
      if (state.editing !== null && previous.editing === null) startTyping();
      if (state.editing === null && previous.editing !== null) endTyping();
      // Nothing is selected here: an item is held only while its words are typed in.
      if (state.editing === null && state.ids.length > 0) state.clear();
    }),
    onShellCommand((command: ChromeCommand) => {
      const place = commandPlace(command);
      if (place !== undefined) goToPlace(place);
    }),
    startPartReport({ shell: maybeSession()?.shell, present: placeThere, subscribe: (changed) => useBoard.subscribe(changed), arrive: goToPlace }),
  ];
  window.addEventListener('hashchange', onHash);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('blur', onLeave);
  window.addEventListener('pointerup', keepFocus);
  window.addEventListener('keyup', keepFocus);
  openPlace();
  return () => {
    clearTimeout(drawing);
    clearTimeout(looking);
    for (const stop of stops) stop();
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('blur', onLeave);
    window.removeEventListener('pointerup', keepFocus);
    window.removeEventListener('keyup', keepFocus);
    drawing = undefined;
    content = undefined;
    asked = undefined;
    before = undefined;
  };
}
