/**
 * Presses on the small view of a board (`inline-view.ts`): a drag moves the view once it is off the fitted one, a click
 * follows a link or plays a video, a double-click types in the words under it. Everything else is the page's: nothing on
 * the board takes a press itself (`ui/inline-board.css`), so all of them arrive at the surface.
 */

import { create } from 'zustand';
import { hitSlop, type BoardElement, type ElementId } from '@openartifactsai/whiteboard-core';
import { elementDomId } from '../elements/item.tsx';
import { boardLinkElement, boardLinkPage, boardPageUrl, elementPageUrl, openBoardLink } from '../elements/links.ts';
import { runVideoPress, useVideoPlayback } from '../elements/video-playback.ts';
import { panBy, screenToBoard, type Point } from '../lib/camera.ts';
import { dragPansBoard, isClick, showsWholePage, takesTyping } from '../lib/inline-view.ts';
import { isApplePlatform } from '../lib/tools.ts';
import { useCamera } from '../state/camera.ts';
import { useSelection, type TextEditTarget } from '../state/selection.ts';
import { containerAtPoint, hitContext, hitElementAt } from '../tools/hit.ts';
import { canEditBoard } from './actions.ts';
import { inlineItems, turnInlinePage, typeInline, useInlineView } from './inline-view.ts';
import { openLink } from './link-card.ts';
import { attachViewportGestures, isPinching, setCamera } from './viewport.ts';

interface InlineHover {
  /** What draws the words under the pointer, when a double-click types in them. */
  words: Element | null;
  /** A click here does something. */
  acts: boolean;
}

export const useInlineHover = create<InlineHover>()(() => ({ words: null, acts: false }));

function clearHover(): void {
  const { words, acts } = useInlineHover.getState();
  if (words !== null || acts) useInlineHover.setState({ words: null, acts: false });
}

/** A point of the window, and the same point in the view. */
interface Place {
  client: Point;
  at: Point;
}

function placeOf(event: MouseEvent, surface: HTMLElement): Place {
  const box = surface.getBoundingClientRect();
  return { client: { x: event.clientX, y: event.clientY }, at: { x: event.clientX - box.left, y: event.clientY - box.top } };
}

function drawnAt(node: Element, { x, y }: Point): boolean {
  return [...node.getClientRects()].some((box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom);
}

/* -------------------------------------------------------------------------- */
/* What is under a point                                                      */
/* -------------------------------------------------------------------------- */

function itemAt(at: Point, pointerType: string): BoardElement | undefined {
  const context = { ...hitContext(), elements: inlineItems() };
  const point = screenToBoard(useCamera.getState().camera, at);
  const item = hitElementAt(context, point, pointerType);
  if (item !== undefined && item.type !== 'container') return item;
  // Of a section, only its title counts.
  return containerAtPoint(context.elements, point, hitSlop(pointerType, context.zoom), context.measures, context.zoom, true);
}

function cellAt(table: ElementId, client: Point): Extract<TextEditTarget, { kind: 'cell' }> | undefined {
  const cells = document.getElementById(elementDomId(table))?.querySelectorAll<HTMLElement>('[data-wb-row][data-wb-col]') ?? [];
  const cell = [...cells].find((each) => drawnAt(each, client));
  return cell === undefined ? undefined : { kind: 'cell', id: table, row: cell.dataset.wbRow!, col: cell.dataset.wbCol! };
}

/** The words a double-click here types in, and what draws them. */
function wordsAt({ client, at }: Place, pointerType: string): { target: TextEditTarget; drawn: Element } | undefined {
  const item = canEditBoard() ? itemAt(at, pointerType) : undefined;
  if (item === undefined || !takesTyping(item)) return undefined;
  const box = document.getElementById(elementDomId(item.id));
  const drawn = item.type === 'container' ? box?.querySelector('.wb-container-title') : box;
  if (drawn == null) return undefined;
  if (item.type === 'arrow') return { target: { kind: 'arrow-label', id: item.id }, drawn };
  if (item.type !== 'table') return { target: { kind: 'element', id: item.id, ...(pointerType === 'mouse' ? { caretAt: client } : {}) }, drawn };
  const target = cellAt(item.id, client);
  return target && { target, drawn };
}

function follow(href: string): void {
  const element = boardLinkElement(href);
  const page = element === undefined ? boardLinkPage(href) : undefined;
  if (element !== undefined) openBoardLink(elementPageUrl(element));
  else if (page === undefined) openLink(href);
  else if (showsWholePage(useInlineView.getState().place)) turnInlinePage(page);
  else openBoardLink(boardPageUrl(page));
}

/** What a click here does. */
function actAt({ client, at }: Place, pointerType: string): (() => void) | undefined {
  const item = itemAt(at, pointerType);
  const box = item && document.getElementById(elementDomId(item.id));
  if (item === undefined || box == null) return undefined;
  const link = [box, ...box.querySelectorAll<HTMLElement>('[data-wb-link]')].find((node) => node.dataset.wbLink !== undefined && drawnAt(node, client));
  if (link !== undefined) return () => follow(link.dataset.wbLink!);
  if (item.type !== 'image' || item.video === undefined) return undefined;
  return () => runVideoPress(item.id, useVideoPlayback.getState().playing === item.id ? 'toggle' : 'play');
}

/* -------------------------------------------------------------------------- */
/* Presses                                                                    */
/* -------------------------------------------------------------------------- */

const onControls = (event: Event): boolean => event.target instanceof Element && event.target.closest('[data-wb-chrome]') !== null;

/** Listens to the surface of the small view; returns a function that stops. */
export function installInlinePresses(surface: HTMLElement): () => void {
  let press: { pointer: number; type: string; from: Point; last: Point; pans: boolean; dragged: boolean } | undefined;

  const release = (): void => {
    if (press !== undefined) press.pans = false;
    delete surface.dataset.wbGrabbing;
  };

  const onDown = (event: PointerEvent): void => {
    if (onControls(event) || isPinching(surface)) return;
    const { editing } = useSelection.getState();
    if (editing !== null) {
      press = undefined;
      // Another cell of the table being typed in: the typing goes on there.
      const cell = editing.kind === 'cell' && !(event.target instanceof Element && event.target.closest('.wb-edit')) ? cellAt(editing.id, { x: event.clientX, y: event.clientY }) : undefined;
      if (cell === undefined) return;
      event.preventDefault();
      useSelection.getState().edit(cell);
      return;
    }
    clearHover();
    const from = { x: event.clientX, y: event.clientY };
    press = { pointer: event.pointerId, type: event.pointerType, from, last: from, pans: dragPansBoard(event.button, useInlineView.getState().moved), dragged: false };
    if (!press.pans) return;
    try {
      surface.setPointerCapture(event.pointerId);
    } catch {
      /* the pointer is already up */
    }
  };

  const onMove = (event: PointerEvent): void => {
    if (press?.pans === true && press.pointer === event.pointerId) {
      const now = { x: event.clientX, y: event.clientY };
      if (!press.dragged && isClick(press.from, now)) return;
      press.dragged = true;
      surface.dataset.wbGrabbing = '';
      setCamera(panBy(useCamera.getState().camera, now.x - press.last.x, now.y - press.last.y));
      press.last = now;
      return;
    }
    if (event.pointerType === 'touch' || event.buttons !== 0) return;
    if (onControls(event) || useSelection.getState().editing !== null) return clearHover();
    const place = placeOf(event, surface);
    const words = wordsAt(place, event.pointerType)?.drawn ?? null;
    const acts = actAt(place, event.pointerType) !== undefined;
    const shown = useInlineHover.getState();
    if (words !== shown.words || acts !== shown.acts) useInlineHover.setState({ words, acts });
  };

  const onClick = (event: MouseEvent): void => {
    if (onControls(event) || useSelection.getState().editing !== null) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wb-link]') : null;
    if (link !== null) {
      // Return on a link the keyboard is on.
      event.preventDefault();
      event.stopPropagation();
      follow(link.dataset.wbLink!);
      return;
    }
    if (press === undefined || press.dragged || (event.ctrlKey && isApplePlatform())) return;
    if (press.type !== 'touch' && !isClick(press.from, { x: event.clientX, y: event.clientY })) return;
    const place = placeOf(event, surface);
    if (event.detail === 2 && wordsAt(place, press.type) !== undefined) return;
    actAt(place, press.type)?.();
  };

  const onDoubleClick = (event: MouseEvent): void => {
    if (onControls(event) || press === undefined || useSelection.getState().editing !== null) return;
    const place = placeOf(event, surface);
    const words = wordsAt(place, press.type);
    if (words === undefined) return;
    clearHover();
    typeInline(words.target, place.at);
  };

  // The middle button moves the view; the browser would start scrolling by itself.
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button === 1 && !onControls(event)) event.preventDefault();
  };

  const stopGestures = attachViewportGestures({ element: surface, pageScrolls: true, onGestureStart: release });
  const stopCamera = useCamera.subscribe((state, previous) => {
    if (state.camera !== previous.camera) clearHover();
  });
  surface.addEventListener('pointerdown', onDown);
  surface.addEventListener('pointermove', onMove);
  surface.addEventListener('pointerup', release);
  surface.addEventListener('pointercancel', release);
  surface.addEventListener('pointerleave', clearHover);
  surface.addEventListener('wheel', clearHover, { passive: true });
  surface.addEventListener('mousedown', onMouseDown);
  surface.addEventListener('click', onClick, { capture: true });
  surface.addEventListener('dblclick', onDoubleClick);
  window.addEventListener('keydown', clearHover, { capture: true });
  return () => {
    release();
    clearHover();
    stopGestures();
    stopCamera();
    surface.removeEventListener('pointerdown', onDown);
    surface.removeEventListener('pointermove', onMove);
    surface.removeEventListener('pointerup', release);
    surface.removeEventListener('pointercancel', release);
    surface.removeEventListener('pointerleave', clearHover);
    surface.removeEventListener('wheel', clearHover);
    surface.removeEventListener('mousedown', onMouseDown);
    surface.removeEventListener('click', onClick, { capture: true });
    surface.removeEventListener('dblclick', onDoubleClick);
    window.removeEventListener('keydown', clearHover, { capture: true });
  };
}
