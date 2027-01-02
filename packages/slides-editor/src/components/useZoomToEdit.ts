/**
 * Typing on a touch screen. On a phone, and on a tablet whose keyboard leaves
 * a low page, the stage zooms in on the text that is edited until it can be
 * read, holds still while the text is typed into, and goes back afterwards.
 * It stays where it is once the person has zoomed it themselves.
 */

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { pathKey } from '@openartifactsai/slides-core';
import { insetBox, type Box } from '../lib/reveal.ts';
import { maxStageScale, type Zoom } from '../lib/stage-zoom.ts';
import { aboveKeyboard, isLowPage, steadyScale, zoomForEditing } from '../lib/zoom-to-edit.ts';
import { isCoarsePointer, isPhone } from '../services/pointer.ts';
import { stageScale, useView } from '../state/view.ts';
import { activeEditor } from './TextEditor.tsx';
import { glideStage, putStage, type Glide, type StageView } from './stage/move-view.ts';

/** How long a low page waits for the double tap that opened the text to end before it zooms, ms. */
const SETTLE_MS = 500;
/** How long after a tap the browser's own mouse events for it can still come, ms. */
const GHOST_MS = 500;
/** An edit ended by a tap on something else within this time leaves the zoom for the next one, ms. */
const NEXT_TEXT_MS = 1000;
/** How long a tablet stays zoomed after an edit, for the next one, ms. */
const LINGER_MS = 600;

/** The zoom that typing asked for, and where the stage was before it. */
interface Held {
  slideId: string;
  from: { zoom: Zoom; left: number; top: number };
}

/** What the last look at the text was made for. */
interface Aimed {
  text: string;
  cell: string;
  w: number;
  h: number;
  /** Whether the text was small enough to zoom in on; an edit does not change its mind. */
  zooms: boolean;
}

export interface TextZoom {
  /** The stage is zoomed in for the text being edited. */
  held(): boolean;
}

/** `area` is the part of the stage nothing covers; `reveal` brings the caret into view. Neither may change between renders. */
export function useZoomToEdit(scroller: RefObject<HTMLElement | null>, rootRef: RefObject<HTMLElement | null>, size: { w: number; h: number } | null, area: (stage: HTMLElement) => Box, reveal: (view: StageView) => void): TextZoom {
  const edited = useView((s) => (s.textEdit && !s.canvasEdit ? `${s.textEdit.slideId}:${pathKey(s.textEdit.path)}` : null));
  const cell = useView((s) => s.textEdit?.cell?.join(':') ?? '');
  const selected = useView((s) => s.selection.length > 0);
  const current = useView((s) => s.current);
  const low = useLowPage(edited, scroller, size?.h);
  const text = edited !== null && isCoarsePointer() && (isPhone() || low) ? edited : null;
  const [zoom] = useState(() => textZoom(() => {
    const [stage, root] = [scroller.current, rootRef.current];
    return stage && root ? { scroller: stage, root } : null;
  }, area, reveal));

  useEffect(() => zoom.watch(), [zoom]);
  useLayoutEffect(() => {
    // The stage cannot lay out again inside this commit; right after it, nothing has been painted yet.
    if (text !== null) queueMicrotask(() => zoom.begin(text));
  }, [text, zoom]);
  useEffect(() => {
    if (text !== null) zoom.again(text);
    else zoom.end(selected, current);
  }, [text, cell, size?.w, size?.h, selected, current, zoom]);
  return zoom;
}

/** On a tablet: whether the page is too low to type in at the usual size. One that was low already first waits out the double tap. */
function useLowPage(edited: string | null, scroller: RefObject<HTMLElement | null>, stageHeight: number | undefined): boolean {
  const [low, setLow] = useState(false);
  const last = useRef<{ edited: string | null; lowest: number | null }>({ edited: null, lowest: null });
  useEffect(() => {
    const height = scroller.current?.closest('[data-slide-workspace]')?.clientHeight ?? null;
    const started = last.current.edited !== edited;
    const lowest = started ? null : last.current.lowest;
    const lowNow = edited !== null && height !== null && isCoarsePointer() && !isPhone() && !isApplePlatform() && isLowPage(height, lowest);
    last.current = { edited, lowest: lowNow ? Math.min(lowest ?? height, height) : null };
    setLow(lowNow && !started);
    if (!lowNow || !started) return;
    const timer = setTimeout(() => setLow(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [edited, scroller, stageHeight]);
  return low;
}

interface TextZoomControl extends TextZoom {
  /** Hears of the person's own zooms and of taps on other elements. */
  watch(): () => void;
  begin(text: string): void;
  /** Looks again, as the room or the cell has changed. */
  again(text: string): void;
  end(selected: boolean, current: string | null): void;
}

function textZoom(stage: () => StageView | null, area: (stage: HTMLElement) => Box, reveal: (view: StageView) => void): TextZoomControl {
  let held: Held | null = null;
  let aimed: Aimed | null = null;
  /** The person zoomed during this edit: the stage is theirs. */
  let own = false;
  let [moving, lingers, lingering] = [false, false, 0];
  let glide: Glide | null = null;
  let tappedAnother = -Infinity;
  let stopGhosts = (): void => {};

  const move = (change: () => void): void => {
    moving = true;
    try {
      change();
    } finally {
      moving = false;
    }
  };
  const go = (view: StageView, zoom: Zoom, place: () => void, jump: boolean): void => {
    glide?.stop();
    glide = null;
    if (jump) move(() => putStage(zoom, place));
    else glide = glideStage(view, zoom, place, move);
  };

  const aim = (text: string, first: boolean): void => {
    // The place to go back to is where a glide under way ends.
    if (!held) glide?.finish();
    const view = stage();
    const state = useView.getState();
    const edit = state.textEdit;
    const element = edit && view?.root.querySelector<HTMLElement>(`[data-open-artifacts-path="${pathKey(edit.path)}"]`);
    if (!view || !edit || !element || own) return;
    const apple = isApplePlatform();
    const free = area(view.scroller);
    const keyboardUp = view.scroller.closest<HTMLElement>('[data-slide-workspace]')?.style.getPropertyValue('--slide-keyboard');
    if (first && apple && !keyboardUp) free.bottom = Math.min(free.bottom, aboveKeyboard(window.innerHeight));
    const room = { w: free.right - free.left, h: free.bottom - free.top };
    const cell = edit.cell?.join(':') ?? '';
    if (aimed?.text === text && aimed.cell === cell && aimed.w === room.w && aimed.h === room.h) return;

    const scale = stageScale(state);
    const box = element.getBoundingClientRect();
    // A new fit may not have been laid out yet, so the slide is measured as it is drawn.
    const drawn = view.root.getBoundingClientRect().width / view.root.offsetWidth || scale;
    const fontSize = parseFloat(getComputedStyle(activeEditor() ?? element).fontSize) || null;
    const base = !held ? scale : held.from.zoom === 'fit' ? state.fitScale : held.from.zoom;
    const same = aimed?.text === text ? aimed : null;
    const place = zoomForEditing({ w: box.width / drawn, h: box.height / drawn, fontSize }, {
      ...room,
      scale: base,
      max: same && !same.zooms ? base : maxStageScale(state.fitScale),
      oneLine: isPhone() && !apple,
      toolbarBelow: apple && !edit.cell,
    });
    aimed = { text, cell, ...room, zooms: same?.zooms ?? place.scale !== base };

    // An iPhone's keyboard was reckoned with at the start; from then on only the slide's place changes.
    const next = first ? place.scale : apple ? scale : steadyScale(scale, place.scale);
    const steady = Math.abs(next / scale - 1) < 1e-4;
    if (!steady) held ??= { slideId: edit.slideId, from: { zoom: state.zoom, left: view.scroller.scrollLeft, top: view.scroller.scrollTop } };
    const settle = (): void => {
      const now = element.getBoundingClientRect();
      const { left, right, top } = insetBox(area(view.scroller), { top: place.top });
      const down = now.top - top;
      view.scroller.scrollBy({ left: steady ? 0 : (now.left + now.right - left - right) / 2, top: steady ? Math.max(0, down) : down, behavior: 'instant' });
      if (edit.cell) reveal(view);
    };
    go(view, steady ? state.zoom : next, settle, first);
    if (!steady && first && isPhone()) stopGhosts = ignoreMouse(view.scroller);
  };

  const restore = (): void => {
    const view = stage();
    const before = held;
    held = null;
    lingers = false;
    if (!before || !view || useView.getState().current !== before.slideId) return;
    const { zoom, left, top } = before.from;
    go(view, zoom, () => view.scroller.scrollTo({ left, top, behavior: 'instant' }), !isPhone());
  };

  return {
    held: () => held !== null && !own,
    watch() {
      const controller = new AbortController();
      const { signal } = controller;
      const stopView = useView.subscribe((state, before) => {
        if (moving || state.zoom === before.zoom || state.fitScale !== before.fitScale) return;
        glide?.stop();
        if (held) own = true;
      });
      window.addEventListener('pointerdown', (event) => {
        const { textEdit } = useView.getState();
        if (!textEdit || event.pointerType !== 'touch' || !(event.target instanceof Element)) return;
        const path = stage()?.root.contains(event.target) && event.target.closest('[data-open-artifacts-path]')?.getAttribute('data-open-artifacts-path');
        if (path && path !== pathKey(textEdit.path)) tappedAnother = performance.now();
      }, { signal, capture: true });
      return () => {
        controller.abort();
        stopView();
        glide?.stop();
        stopGhosts();
        clearTimeout(lingering);
      };
    },
    begin(text) {
      if (aimed?.text === text) return;
      clearTimeout(lingering);
      lingers = false;
      stopGhosts();
      aim(text, true);
    },
    again: (text) => {
      if (aimed?.text === text) aim(text, false);
    },
    end(selected, current) {
      const ended = aimed !== null;
      aimed = null;
      if (!held) return;
      if (own) {
        own = false;
        held = null;
      } else if (held.slideId !== current) {
        restore();
      } else if (!isPhone()) {
        clearTimeout(lingering);
        lingering = window.setTimeout(restore, useView.getState().textEdit ? LINGER_MS + SETTLE_MS : LINGER_MS);
      } else if (ended && performance.now() - tappedAnother < NEXT_TEXT_MS) {
        lingers = true;
      } else if (!lingers || !selected) {
        restore();
      }
    },
  };
}

/** The browser's mouse events for the tap that opened the text now come out over something else: they are dropped until the next touch. */
function ignoreMouse(stage: HTMLElement): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const drop = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) stage.addEventListener(type, drop, { signal, capture: true });
  const stop = (): void => controller.abort();
  stage.addEventListener('touchstart', stop, { signal, capture: true, passive: true });
  const timer = setTimeout(stop, GHOST_MS);
  signal.addEventListener('abort', () => clearTimeout(timer));
  return stop;
}
