/**
 * The board as it shows in a frame on another artifact's page: fitted, without the editor's tools, scrolling with the
 * page around it. It can be zoomed and moved, and its words changed where they are by someone who may edit. What it does
 * is in `services/inline-view.ts` and `services/inline-press.ts`.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { boardPages, countReadableElements } from '@openartifactsai/whiteboard-core';
import { Grid } from '../canvas/Grid.tsx';
import { surfaceRef } from '../canvas/surface.ts';
import { whiteboardRegionLabel } from '../elements/describe.ts';
import { ElementsLayer } from '../elements/ElementsLayer.tsx';
import { editCoalesceKey } from '../elements/TextEditor.tsx';
import { uiText } from '../i18n/locale.ts';
import { cameraLayerTransform } from '../lib/camera.ts';
import { INLINE_ZOOM_STEP, itemsShownAt, showsWholePage } from '../lib/inline-view.ts';
import { canEditBoard } from '../services/actions.ts';
import { EMPTY_BOARD_MESSAGE } from '../services/announce.ts';
import { installEditFieldUndo } from '../services/edit-field-undo.ts';
import { installGrowingNotes } from '../services/growing-notes.ts';
import { installInlinePresses, useInlineHover } from '../services/inline-press.ts';
import { fitInlineView, turnInlinePage, useInlineView, zoomInlineView } from '../services/inline-view.ts';
import { PAGE_MESSAGES, listedPages } from '../services/pages.ts';
import { BOARD_STOP_ID } from '../state/board-entry.ts';
import { useBoard } from '../state/board.ts';
import { useCamera } from '../state/camera.ts';
import { usePreferences } from '../state/preferences.ts';
import { useSelection } from '../state/selection.ts';
import { SaveStatus } from './BoardPill.tsx';
import { Card, ChromeButton, ChromeMenu, ChromeMenuItem } from './chrome.tsx';

/** The small view. `ready`: the board's services run. */
export function InlineBoardView({ ready }: { ready: boolean }) {
  const place = useInlineView((state) => state.place);
  const elements = useBoard((state) => state.board.content.elements);
  const loaded = useBoard((state) => state.status !== 'loading');
  const shown = useMemo(() => itemsShownAt(place, elements), [place, elements]);
  const only = useMemo(() => (shown === elements ? undefined : new Set(shown.map((item) => item.id))), [shown, elements]);
  return (
    <>
      <BoardRegion />
      <InlineSurface over={ready ? <InlineControls filled={shown.length > 0} /> : null}>
        <ElementsLayer only={only} />
      </InlineSurface>
      {loaded && elements.length === 0 ? (
        <div className="wb-empty">
          <p className="wb-empty-line">{EMPTY_BOARD_MESSAGE}</p>
        </div>
      ) : null}
    </>
  );
}

/** Names the board to a screen reader. Someone who may edit can reach it with Tab, to zoom and move the view. */
function BoardRegion() {
  const elements = useBoard((state) => state.board.content.elements);
  const count = useMemo(() => countReadableElements(elements), [elements]);
  const pageName = useBoard((state) => {
    const pages = boardPages(state.whole.content);
    return pages.length > 1 ? pages.find((page) => page.id === state.page)?.name : undefined;
  });
  return (
    <div
      id={BOARD_STOP_ID}
      className="wb-stop"
      tabIndex={canEditBoard() ? 0 : -1}
      role="region"
      aria-label={pageName === undefined ? whiteboardRegionLabel(count) : PAGE_MESSAGES.region(pageName, count)}
    />
  );
}

/** The board itself; `over` is drawn on top of it. */
function InlineSurface({ children, over }: { children: ReactNode; over: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const moved = useInlineView((state) => state.moved);
  const pointer = useInlineHover((state) => (state.acts ? 'act' : state.words === null ? undefined : 'type'));
  const revealed = useBoard((state) => state.revealed);
  const stillLines = usePreferences((state) => !state.animateLines);

  useEffect(() => {
    const element = surface.current;
    if (element === null) return;
    surfaceRef.current = element;
    const measure = (): void => {
      const { width, height } = element.getBoundingClientRect();
      useCamera.getState().setViewport(width, height);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    const stops = [installInlinePresses(element), installGrowingNotes(), installEditFieldUndo(editCoalesceKey)];
    return () => {
      for (const stop of stops) stop();
      observer.disconnect();
      if (surfaceRef.current === element) surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const element = layer.current;
    if (element === null) return;
    const apply = (): void => {
      const { camera } = useCamera.getState();
      element.style.transform = cameraLayerTransform(camera, window.devicePixelRatio || 1);
      element.toggleAttribute('data-wb-zoomed-out', camera.zoom < 1);
    };
    apply();
    return useCamera.subscribe((state, previous) => {
      if (state.camera !== previous.camera) apply();
    });
  }, []);

  return (
    <div
      ref={surface}
      className="wb-surface wb-inline"
      data-wb-moved={moved ? '' : undefined}
      data-wb-pointer={pointer}
      data-wb-still-lines={stillLines ? '' : undefined}
      data-wb-arrives={revealed ? '' : undefined}
      tabIndex={-1}
      data-wb-region="canvas"
      data-testid="board-surface"
    >
      <Grid />
      <div ref={layer} className="wb-layer">
        {children}
      </div>
      <WordsRing />
      {over}
    </div>
  );
}

/** The ring around the words a double-click types in. */
function WordsRing() {
  const words = useInlineHover((state) => state.words);
  if (words === null || surfaceRef.current === null) return null;
  const box = words.getBoundingClientRect();
  const frame = surfaceRef.current.getBoundingClientRect();
  return <div aria-hidden="true" className="wb-inline-ring" style={{ left: box.left - frame.left, top: box.top - frame.top, width: box.width, height: box.height }} />;
}

/** The one row of controls, in the bottom corner. `filled`: something is on show. */
function InlineControls({ filled }: { filled: boolean }) {
  const zoomOut = useRef<HTMLButtonElement>(null);
  const moved = useInlineView((state) => state.moved);
  const typing = useSelection((state) => state.editing !== null);
  return (
    <Card role="toolbar" aria-label={uiText('Board zoom')} data-wb-region="zoom" className="wb-corner-zoom">
      {canEditBoard() ? <SaveStatus /> : null}
      {filled && moved && !typing ? <ResetView next={zoomOut} /> : null}
      <InlinePages />
      {filled ? (
        <>
          <ChromeButton ref={zoomOut} square aria-label={uiText('Zoom out')} aria-keyshortcuts="-" onClick={() => zoomInlineView(1 / INLINE_ZOOM_STEP)}>
            <Minus aria-hidden="true" />
          </ChromeButton>
          <ChromeButton square aria-label={uiText('Zoom in')} aria-keyshortcuts="Plus =" onClick={() => zoomInlineView(INLINE_ZOOM_STEP)}>
            <Plus aria-hidden="true" />
          </ChromeButton>
        </>
      ) : null}
    </Card>
  );
}

/** Goes away once pressed; the focus it had goes to `next`. */
function ResetView({ next }: { next: RefObject<HTMLButtonElement | null> }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (document.hasFocus() && document.activeElement === node) next.current?.focus({ preventScroll: true });
    };
  }, [next]);
  return (
    <ChromeButton ref={button} aria-keyshortcuts="0" onClick={fitInlineView}>
      {uiText('Reset view')}
    </ChromeButton>
  );
}

/** Turns the board's pages, when it has several and the frame shows a whole one. */
function InlinePages() {
  const whole = useBoard((state) => state.whole.content);
  const open = useBoard((state) => state.page);
  const place = useInlineView((state) => state.place);
  const pages = useMemo(() => listedPages(whole), [whole]);
  const current = pages.find((page) => page.id === open);
  if (pages.length < 2 || current === undefined || !showsWholePage(place)) return null;
  return (
    <ChromeMenu
      side="top"
      align="end"
      label={PAGE_MESSAGES.list}
      trigger={
        <ChromeButton aria-label={PAGE_MESSAGES.button(current.name, pages.length)} className="min-w-0 max-w-[180px] shrink">
          <span className="truncate">{current.name}</span>
          <ChevronDown aria-hidden="true" className="!size-3.5" />
        </ChromeButton>
      }
    >
      {pages.map((page) => (
        <ChromeMenuItem key={page.id} checked={page.id === open} onSelect={() => turnInlinePage(page.id)}>
          <span style={{ paddingInlineStart: page.depth * 12 }}>{page.name}</span>
        </ChromeMenuItem>
      ))}
    </ChromeMenu>
  );
}
