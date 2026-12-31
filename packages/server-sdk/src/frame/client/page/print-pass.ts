/**
 * What a print has to know about the page from its start, and the prints that the browser begins by itself (its menu, or
 * its shortcut with the focus in the page). Those give no time to load client/print.ts, which lays the page out for the
 * shell: the page is only opened to its full height, so that nothing at its end is lost.
 */

import { documentAndShadows, pageHeight, reachesBelow } from '../print/boxes.ts';
import { keepPlaces, ScrollPlaces } from '../print/places.ts';
import type { PageHistory } from '../print/reveal.ts';
import { readRules } from '../print/rules.ts';
import { Changes, keepStyleTexts } from '../print/undo.ts';
import { Drawings } from './drawings.ts';
import { LightLines } from './light-lines.ts';
import { tellPageHeight } from './page-height.ts';
import { SafariGrids } from './safari-grids.ts';
import { TransitionLog } from './transition-log.ts';

/** Handed to client/print.ts when it starts. */
export interface PrintRecords {
  history: PageHistory;
  places: ScrollPlaces;
  transitions: TransitionLog;
  grids: SafariGrids;
  drawings: Drawings;
  lightLines: LightLines;
  /** The browser's own, whatever the page has put in its place. */
  Observer: typeof ResizeObserver;
  /** The shell's print has the page, or gives it back. */
  hold(isLaidOut: boolean): void;
}

/** The classes of each element when the page began to wait for it to come into view. */
function followWatched(): WeakMap<Element, string> {
  const classes = new WeakMap<Element, string>();
  if (typeof IntersectionObserver !== 'function') return classes;
  const { observe } = IntersectionObserver.prototype;
  IntersectionObserver.prototype.observe = function (target) {
    observe.call(this, target);
    if (classes.has(target)) return;
    const note = (): void => void classes.set(target, target.classList.value);
    note();
    // The page often adds the class for the state before in the same task.
    queueMicrotask(note);
  };
  return classes;
}

function followTouched(): WeakSet<EventTarget> {
  const touched = new WeakSet<EventTarget>();
  function onTouch(event: Event): void {
    for (const target of event.composedPath()) touched.add(target);
  }
  addEventListener('click', onTouch, { capture: true, passive: true });
  addEventListener('input', onTouch, { capture: true, passive: true });
  addEventListener('keydown', onTouch, { capture: true, passive: true });
  return touched;
}

/** For how long a resize may belong to a print that has not been announced yet. */
const RESIZE_AHEAD_MS = 1000;

/** The height of the window; right after a resize the one before it, as some browsers resize the page for paper first. */
function followHeight(Observer: typeof ResizeObserver): () => number {
  let [height, before, changedAt] = [innerHeight, innerHeight, -Infinity];
  const isRecent = (): boolean => performance.now() - changedAt < RESIZE_AHEAD_MS;
  const update = (): void => {
    if (innerHeight === height) return;
    if (!isRecent()) before = height;
    height = innerHeight;
    changedAt = performance.now();
  };
  addEventListener('resize', update);
  new Observer(update).observe(document.documentElement);
  return () => (isRecent() ? before : height);
}

export function followPrints(): PrintRecords {
  const Observer = ResizeObserver;
  const paper = matchMedia('print');
  let isHeld = false;
  /** What the browser's own print changes, and what told of it. */
  const own = new Changes();
  let heardBy: 'beforeprint' | 'medium' | null = null;
  const isIdle = (): boolean => !isHeld && heardBy === null;

  const watched = followWatched();
  const transitions = new TransitionLog(watched, isIdle);
  const grids = new SafariGrids();
  const drawings: Drawings = new Drawings(() => lightLines.note());
  const lightLines = new LightLines(drawings, transitions);
  const windowHeight = followHeight(Observer);

  const settle = (): void => {
    transitions.settle();
    grids.refresh();
  };
  const readFor = (height: number, changes: Changes): void => {
    readRules(document, { height }, changes);
    settle();
  };
  /** What `measure` says of the page in a window this high. */
  const inWindow = <T>(height: number, measure: () => T): T => {
    const changes = new Changes();
    try {
      readFor(height, changes);
      return measure();
    } finally {
      changes.undo();
      transitions.noteLayout();
      transitions.settle();
    }
  };
  const close = (): void => {
    if (heardBy === null) return;
    heardBy = null;
    own.undo();
    transitions.noteLayout();
  };
  const open = (by: 'beforeprint' | 'medium'): void => {
    const height = windowHeight();
    if (!isIdle() || height <= 0) return;
    transitions.startPass();
    const changes = new Changes();
    changes.add(keepPlaces());
    changes.add(keepStyleTexts(documentAndShadows));
    // A page that ends with its window, even one as high as all of it, needs nothing.
    const full = inWindow(height, pageHeight);
    if (!inWindow(full, () => reachesBelow(full))) return changes.undo();
    heardBy = by;
    own.absorb(changes);
    readFor(height, own);
    for (const { style, scrollHeight } of [document.documentElement, document.body]) {
      const { minHeight } = style;
      own.add(() => (style.minHeight = minHeight));
      style.minHeight = `${scrollHeight}px`;
    }
    own.listen(window, 'pointerdown', close);
  };

  const dark = new Changes();
  const lighten = (): void => dark.undo();
  addEventListener('beforeprint', () => {
    lighten();
    drawings.keep(true);
    if (!isHeld) {
      lightLines.darkenOnPaper(dark);
      dark.listen(window, 'pointerdown', lighten, { capture: true, once: true });
    }
    // With the focus in the page and something selected, the selection is what gets printed.
    if (!document.hasFocus() || getSelection()?.isCollapsed !== false) open('beforeprint');
    drawings.cover();
  });
  addEventListener('afterprint', () => {
    lighten();
    close();
  });
  paper.addEventListener('change', ({ matches }) => {
    if (matches) {
      if (isIdle()) transitions.startPass();
      transitions.settle();
    }
    grids.forget();
    grids.refresh();
    if (matches) {
      drawings.keep(false);
      if (innerHeight !== windowHeight()) open('medium');
      drawings.cover();
    } else if (heardBy === 'medium') close();
  });
  tellPageHeight(Observer, () => !isIdle());
  let width = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth !== width) transitions.noteLayout();
    width = innerWidth;
    grids.refresh(true);
  });

  return {
    history: { watched, touched: followTouched() },
    places: new ScrollPlaces(),
    transitions,
    grids,
    drawings,
    lightLines,
    Observer,
    hold: (isLaidOut) => {
      if (isLaidOut) {
        lighten();
        close();
      } else transitions.noteLayout();
      isHeld = isLaidOut;
    },
  };
}
