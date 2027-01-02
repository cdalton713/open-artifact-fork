/**
 * Plays the screen of Prototype view full screen: the browser shows the page
 * full screen, or the artboard takes the whole window where the browser would
 * not, and the editor around it is out of sight until Escape. A still
 * artboard also turns to the next one with the keys and clicks of a slide
 * show, and any playing screen with ← and →.
 *
 * lib/full-screen.ts has the rules and state/full-screen.ts what the
 * components read; keyboard.ts hands the window's keys over first.
 */

import { uiFormat } from '../i18n/locale.ts';
import { isLockedObject, pageOf } from '@openartifactsai/design-core';
import { askFullscreen, fullscreenElement, isApplePlatform, isTextField, keepAwake, leaveFullscreen, onFullscreenChange } from '@openartifactsai/editor-kit';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { playsInPrototype } from '../lib/board-actions.ts';
import { steppableArtboards, stepEndMessage } from '../lib/artboard-steps.ts';
import { afterFullscreenLoss, EDITOR_HIDDEN, presentingTurn, screenTurn, scrollsFurther, scrollsSideways, settleTime, turnOrder, turnTarget, type Turn } from '../lib/full-screen.ts';
import { useDocument } from '../state/document.ts';
import { editorIsHidden, FULL_SCREEN_OFF, useFullScreen } from '../state/full-screen.ts';
import { previewScale } from '../lib/touch.ts';
import { useView } from '../state/view.ts';
import { announce, boardTitle } from './announce.ts';
import { useComments } from './comments.ts';
import { useEmbed } from './embed-surface.ts';
import { frameOf } from './frames.ts';
import { leaveFrame, noteExpandOpener } from './expand-return.ts';
import { exitPrototype, fitScreen, openScreen, openScreenFromTitle, playScreen } from './prototype.ts';
import { watchSwipes } from './swipe.ts';

/** The bar that stands in for the browser's own way out; its keys and clicks stay its own. */
export const EXIT_BAR = '[data-testid="full-window-bar"]';
/** Full screen in the toolbar. */
export const FULL_SCREEN_BUTTON = '[data-testid="toggle-full-screen"]';

const POPUP = '[role="dialog"]:not([data-toast]), [role="alertdialog"]:not([data-toast]), [role="menu"]';
/** Parts of an artboard that read keys and clicks themselves. */
const INTERACTIVE = [
  'input', 'textarea', 'select', 'video', 'audio', 'canvas',
  ...['application', 'scrollbar', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'radiogroup', 'radio', 'tablist', 'tab', 'toolbar', 'menu', 'menubar', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'listbox', 'option', 'tree', 'treegrid', 'grid'].map((role) => `[role=${role}]`),
  '[aria-roledescription=carousel]', '[aria-roledescription=slide]',
].join(',');
/** What Space and a click press. */
const PRESSED = ['a[href]', 'button', 'label', 'summary', '[onclick]', ...['button', 'link', 'checkbox', 'switch'].map((role) => `[role=${role}]`)].join(',');
const SCROLLING = new Set(['auto', 'scroll']);
const CLIPPING = new Set(['hidden', 'clip']);

/** Where full screen was started from, for the way back. */
interface Start {
  /** The artboard played from the canvas, and whether it was already playing there; null from Prototype view. */
  origin: { file: string; playing: boolean } | null;
  /** Started with the keyboard: the focus goes back to the control. */
  keyboard: boolean;
}

let run = 0;
let start: Start = { origin: null, keyboard: false };
let stop: (() => void) | null = null;
/** Escape left full screen and is still down: its repeats do nothing. */
let escapeHeld = false;
type ScreenMotion = (x: number, y: number, interactive: boolean) => void;
const moved = new Set<ScreenMotion>();

/** Calls `listener` whenever the pointer moves in the playing artboard, with its window coordinates; returns the way to stop. */
export function onScreenPointerMove(listener: ScreenMotion): () => void {
  moved.add(listener);
  return () => moved.delete(listener);
}

/** The artboard that plays as the screen of Prototype view. */
function playingScreen(): string | null {
  const view = useView.getState();
  return view.mode === 'canvas' && view.screen && view.playing === view.screen.file ? view.screen.file : null;
}

const commenting = (): boolean => {
  const { on, available } = useComments.getState();
  return on && available;
};
export const popupOpen = (): boolean => document.querySelector(POPUP) !== null;
const isStill = (path: string): boolean => useDocument.getState().canvas.boards[path]?.is_interactive !== true;

/* ------------------------------- going in and out ------------------------------- */

function enter(options: { stepping: boolean; held: boolean } & Start): void {
  if (useFullScreen.getState().state !== 'off') return;
  const id = ++run;
  start = { origin: options.origin, keyboard: options.keyboard };
  const watch = watchFullScreen();
  const letSleep = keepAwake();
  stop = () => {
    watch.stop();
    letSleep();
  };
  useFullScreen.setState({ state: 'asking', stepping: options.stepping, held: options.held });
  void askFullscreen(document.documentElement).then(() => {
    if (id !== run) {
      // Left before the browser answered.
      if (useFullScreen.getState().state === 'off') void leaveFullscreen();
      return;
    }
    if (fullscreenElement()) watch.entered();
    else useFullScreen.setState({ state: 'window' });
  });
  announce(options.stepping ? EDITOR_HIDDEN.stepping : EDITOR_HIDDEN.playing);
  focusScreen();
}

/** Plays an artboard full screen from its title on the canvas. Call it from the click. */
export function playFullScreen(path: string, keyboard: boolean): void {
  const view = useView.getState();
  const origin = view.screen ? null : { file: path, playing: view.playing === path };
  if (playScreen(path) && !commenting()) enter({ stepping: false, held: false, origin, keyboard });
}

/**
 * Plays the artboard full screen; one that does not play becomes the screen of
 * Prototype view. A piece without a frame fills the window instead, and so does
 * any on a canvas shown only to read, which has no way back from Prototype
 * view. Call it from the click.
 */
export function openBoardAlone(path: string, keyboard = false): void {
  const entry = useDocument.getState().canvas.boards[path];
  if (!entry) return;
  if (playsInPrototype(entry, useView.getState().playing === path)) {
    playFullScreen(path, keyboard);
  } else if (!entry.frameless && useEmbed.getState().surface !== 'view') {
    openScreenFromTitle(path, keyboard);
  } else {
    noteExpandOpener(path, keyboard);
    useView.getState().focus(path);
    announce(EDITOR_HIDDEN.stepping);
  }
}

/** The toolbar's button: shows the screen of Prototype view full screen, or brings the editor back. */
export function toggleFullScreen(keyboard: boolean): void {
  if (useFullScreen.getState().state !== 'off') return leaveFullScreen();
  const view = useView.getState();
  if (!view.screen) return;
  const file = view.screen.file;
  if (view.playing !== file) view.play(file);
  if (playingScreen() === file) enter({ stepping: isStill(file), held: true, origin: null, keyboard });
}

/** Brings the editor back, and the canvas when that is where it was started. */
export function leaveFullScreen(): void {
  if (useFullScreen.getState().state === 'off') return;
  run++;
  const { origin } = start;
  const fromBar = document.activeElement?.closest(EXIT_BAR) && document.activeElement.matches(':focus-visible');
  const keyboard = start.keyboard || Boolean(fromBar);
  stop?.();
  stop = null;
  stopFocusing();
  useFullScreen.setState(FULL_SCREEN_OFF);
  void leaveFullscreen();

  const file = useView.getState().screen?.file;
  if (!origin) {
    if (keyboard) focusNext(FULL_SCREEN_BUTTON, '[data-play-control]');
    return;
  }
  if (!file || commenting()) return;
  exitPrototype();
  if (origin.playing) {
    useView.getState().play(file);
    if (file !== origin.file) focusNext(expandButton(file));
    return;
  }
  leaveFrame();
  focusNext(expandButton(origin.file));
}

const expandButton = (path: string): string => `[data-board-title="${CSS.escape(path)}"] [data-board-action="expand"]`;

/** Focuses the first of these that shows once the editor is back. */
function focusNext(...selectors: string[]): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (editorIsHidden()) return;
    for (const selector of selectors) {
      const control = document.querySelector<HTMLElement>(selector);
      if (!control) continue;
      control.focus({ preventScroll: true });
      if (document.activeElement === control) return;
    }
  }));
}

/** Tells the end the person asked for from one the browser made, while full screen is on. */
function watchFullScreen(): { entered(): void; stop(): void } {
  const settle = settleTime(isApplePlatform());
  let enteredAt = -Infinity;
  let escapeAt = -Infinity;
  let blurAt = -Infinity;
  let lostAt = -Infinity;
  let waiting: ReturnType<typeof setInterval> | undefined;

  const entered = (): void => {
    clearInterval(waiting);
    enteredAt = performance.now();
    useFullScreen.setState({ state: 'screen' });
  };
  const verdict = (): 'leave' | 'window' | 'wait' => {
    const now = performance.now();
    return afterFullscreenLoss({
      sinceEntered: now - enteredAt,
      sinceEscape: now - escapeAt,
      sinceBlur: now - blurAt,
      settle,
      focused: document.hasFocus(),
      inFrame: document.activeElement?.tagName === 'IFRAME',
    });
  };
  const stay = (): void => useFullScreen.setState({ state: 'window' });
  const changed = (): void => {
    if (fullscreenElement()) return entered();
    if (useFullScreen.getState().state !== 'screen') return;
    lostAt = performance.now();
    const now = verdict();
    if (now === 'leave') return leaveFullScreen();
    if (now === 'window') return stay();
    let looks = 0;
    clearInterval(waiting);
    waiting = setInterval(() => {
      if (document.hasFocus()) leaveFullScreen();
      else if (++looks === 8) {
        clearInterval(waiting);
        stay();
      }
    }, 50);
  };
  const keyUp = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    const now = performance.now();
    if (fullscreenElement()) escapeAt = now;
    else if (now - lostAt < 1_500) leaveFullScreen();
  };
  const blurred = (): void => void (blurAt = performance.now());

  const listening = new AbortController();
  const { signal } = listening;
  const own = (event: Event): boolean => event.target instanceof Element && event.target.closest(`${EXIT_BAR}, ${POPUP}`) !== null;
  const drop = (event: Event): void => {
    if (own(event)) return;
    if (event.type !== 'copy' && event.type !== 'cut' && event.type !== 'paste') event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['paste', 'copy', 'cut', 'contextmenu', 'pointerdown', 'mousedown', 'dblclick', 'dragenter', 'dragover', 'drop']) window.addEventListener(type, drop, { signal, capture: true });
  for (const type of ['wheel', 'gesturestart', 'gesturechange', 'gestureend']) window.addEventListener(type, drop, { signal, capture: true, passive: false });
  window.addEventListener('blur', blurred, { signal });
  window.addEventListener('keyup', keyUp, { signal, capture: true });
  signal.addEventListener('abort', onFrameEscapeUp(keyUp));
  signal.addEventListener('abort', onFullscreenChange(changed));
  return {
    entered,
    stop() {
      clearInterval(waiting);
      listening.abort();
    },
  };
}

/** Escape let go of inside the playing artboard. */
let frameEscapeUp: ((event: KeyboardEvent) => void) | null = null;
function onFrameEscapeUp(listener: (event: KeyboardEvent) => void): () => void {
  frameEscapeUp = listener;
  return () => void (frameEscapeUp = null);
}

/* ------------------------------------- focus ------------------------------------ */

let focusing: ReturnType<typeof setInterval> | undefined;
const stopFocusing = (): void => clearInterval(focusing);

/** Whether the keyboard is somewhere the person put it, which a playing artboard does not take it from. */
function focusTaken(frame: HTMLIFrameElement): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || active === frame || active.tagName === 'IFRAME') return false;
  return active.matches(':not([data-canvas-surface], [data-focus-region])') && active.getClientRects().length > 0;
}

/** Gives the playing artboard the keyboard, as soon as it takes it. */
function focusScreen(): void {
  stopFocusing();
  let tries = 0;
  const attempt = (): void => {
    const path = playingScreen();
    const frame = path ? frameOf(path) : null;
    if (frame) {
      if (frame.contentDocument?.hasFocus() || (tries > 0 && focusTaken(frame))) return stopFocusing();
      window.focus();
      frame.focus({ preventScroll: true });
    }
    if (++tries === 20) stopFocusing();
  };
  focusing = setInterval(attempt, 100);
}

/* ------------------------------- turning artboards ------------------------------- */

/** Whether a turn has artboards to go through now: a playing screen, and full screen only one started on a still artboard. */
export function canStepScreens(): boolean {
  const { state, stepping } = useFullScreen.getState();
  return playingScreen() !== null && (state === 'off' || stepping);
}

/** A still artboard shows full screen: Space, Home, End and clicks turn too. */
function presenting(): boolean {
  const { state, stepping } = useFullScreen.getState();
  const file = playingScreen();
  return stepping && state !== 'off' && file !== null && isStill(file);
}

/** Turns to another artboard of the screen's page; false when there is none that way. */
export function stepScreen(turn: Turn): boolean {
  const file = playingScreen();
  if (!file || !canStepScreens()) return false;
  const { canvas } = useDocument.getState();
  const order = turnOrder(canvas, file, useFullScreen.getState().state !== 'off');
  if (!order.includes(file)) return false;
  const next = turnTarget(order, file, turn);
  if (!next) {
    announce(stepEndMessage(order.length, turn.dir));
    return false;
  }
  const inFrame = document.activeElement === frameOf(file);
  openScreen(next);
  if (playingScreen() !== next) return false;
  const entry = canvas.boards[next]!;
  const page = steppableArtboards(canvas, pageOf(canvas, entry));
  const place = uiFormat`Artboard ${page.indexOf(next) + 1} of ${page.length}: ${boardTitle(next)}`;
  announce(isLockedObject(entry) ? uiFormat`${place}, locked` : place);
  if (inFrame) focusScreen();
  return true;
}

type Press = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>;

/** ←, →, Page Up and Page Down in Prototype view, from the window. */
export function turnByKey(key: string, held = false): boolean {
  const turn = held ? null : screenTurn(key);
  if (!turn || !canStepScreens() || commenting() || popupOpen()) return false;
  stepScreen(turn);
  return true;
}

/** A key while full screen: where it turns to, if anywhere. */
function turnOf(press: Press): Turn | null {
  if (press.metaKey || press.ctrlKey || press.altKey) return null;
  return (press.shiftKey ? null : screenTurn(press.key)) ?? (presenting() ? presentingTurn(press.key, press.shiftKey) : null);
}

/**
 * The window's keys while full screen, before anything else in the editor
 * sees them. Tab, the exit bar's own keys and those of an open dialog pass.
 */
export function fullScreenKey(event: KeyboardEvent): void {
  if (repeatsEscape(event)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (useFullScreen.getState().state === 'off' || event.key === 'Tab' || isComposingKey(event)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(POPUP) || (event.key === 'Escape' && popupOpen())) return;
  if ((event.key === 'Enter' || event.key === ' ') && target?.closest(EXIT_BAR)) return;
  event.stopImmediatePropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    leaveByEscape(event.repeat);
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    if (['-', '+', '=', '0', 's', 'S'].includes(event.key)) event.preventDefault();
    return;
  }
  const turn = turnOf(event);
  if (!turn) return;
  event.preventDefault();
  if (!event.repeat && !popupOpen()) stepScreen(turn);
}

/** The same for a key an artboard's frame passed on; true when full screen took it. */
export function fullScreenFrameKey(press: { key: string; repeat?: boolean | undefined }): boolean {
  if (repeatsEscape({ key: press.key, repeat: press.repeat === true })) return true;
  if (useFullScreen.getState().state === 'off') return false;
  if (press.key === 'Escape' && !popupOpen()) leaveByEscape(press.repeat === true);
  return true;
}

function repeatsEscape(press: { key: string; repeat: boolean }): boolean {
  if (!escapeHeld) return false;
  if (press.key === 'Escape' && press.repeat) return true;
  escapeHeld = false;
  return false;
}

function leaveByEscape(repeat: boolean): void {
  if (repeat) return;
  leaveFullScreen();
  escapeHeld = true;
}

/* ------------------------------- inside the artboard ------------------------------ */

function elementAt(event: Event): Element | null {
  const node = event.composedPath()[0] as Node | undefined;
  return node?.nodeType === 1 ? (node as Element) : node?.parentElement ?? null;
}

const elementsOf = (event: Event): Element[] => event.composedPath().filter((node): node is Element => (node as Node).nodeType === 1);

/** The page itself and the boxes around the event that `fits` with their overflow. */
function scrollers(event: Event, axis: 'overflowX' | 'overflowY', fits: (box: Element) => boolean): boolean {
  const from = elementAt(event);
  const doc = from?.ownerDocument;
  const view = doc?.defaultView;
  if (!doc || !view) return false;
  const roots = new Set<Element | null>([doc.documentElement, doc.body]);
  if (elementsOf(event).some((box) => !roots.has(box) && SCROLLING.has(view.getComputedStyle(box)[axis]) && fits(box))) return true;
  const page = doc.scrollingElement;
  const clipped = [...roots].some((box) => box !== null && CLIPPING.has(view.getComputedStyle(box)[axis]));
  return page !== null && !clipped && fits(page);
}

/** Whether the page under the event reads it itself. */
function pageKeeps(event: Event, presses: boolean): boolean {
  const target = elementAt(event);
  if (!target) return false;
  if (isTextField(target) || (target as HTMLElement).isContentEditable) return true;
  return target.closest(presses ? `${INTERACTIVE},${PRESSED}` : INTERACTIVE) !== null;
}

/** Turns with the keys, clicks and swipes made inside a playing artboard. */
function listenIn(path: string, frame: HTMLIFrameElement): () => void {
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) return () => {};
  const listening = new AbortController();
  const { signal } = listening;
  const free = (): boolean => playingScreen() === path && !commenting() && !popupOpen();

  win.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isComposingKey(event)) return;
    const turn = presenting() ? presentingTurn(event.key, event.shiftKey) : null;
    if (turn) {
      if (pageKeeps(event, event.key === ' ') || scrollers(event, 'overflowY', (box) => scrollsFurther(box, turn.dir))) return;
      event.preventDefault();
      if (!event.repeat && free()) stepScreen(turn);
      return;
    }
    if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.shiftKey || event.repeat || !isStill(path)) return;
    if (pageKeeps(event, false) || scrollers(event, 'overflowX', scrollsSideways)) return;
    // Once the page has had it: a listener it added later may still take the key.
    setTimeout(() => {
      if (!event.defaultPrevented && !signal.aborted && free()) stepScreen({ dir: event.key === 'ArrowRight' ? 1 : -1 });
    });
  }, { signal });

  win.addEventListener('keyup', (event) => {
    if (event.key === 'Escape') frameEscapeUp?.(event);
  }, { signal, capture: true });

  let pointer = '';
  win.addEventListener('pointerdown', (event) => void (pointer = event.pointerType), { signal, capture: true });
  win.addEventListener('pointermove', (event) => {
    const box = frame.getBoundingClientRect();
    const scale = previewScale(box.height, frame.offsetHeight);
    const x = box.left + event.clientX * scale;
    const y = box.top + event.clientY * scale;
    const hit = elementAt(event);
    const interactive = pageKeeps(event, true) || Boolean(hit && (hit.closest('a') || win.getComputedStyle(hit).cursor === 'pointer'));
    for (const listener of moved) listener(x, y, interactive);
  }, { signal, capture: true, passive: true });
  win.addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented || pageKeeps(event, true)) return;
    if (event.detail <= 1 && doc.getSelection()?.isCollapsed === false) return;
    turnByClick(event, pointer);
  }, { signal });

  const scale = (): number => frame.getBoundingClientRect().width / (frame.offsetWidth || 1);
  const stopSwipes = watchSwipes(doc, {
    scale,
    screenX: (x) => frame.getBoundingClientRect().left + x * scale(),
    enabled: () => free() && canStepScreens() && (visualViewport?.scale ?? 1) <= 1.01,
    onSwipe: (dir) => void stepScreen({ dir }),
  });
  return () => {
    listening.abort();
    stopSwipes();
  };
}

function turnByClick(event: MouseEvent, pointer: string): void {
  if (pointer !== 'mouse' || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || !presenting() || popupOpen()) return;
  event.preventDefault();
  stepScreen({ dir: 1 });
}

/* ------------------------------------- wiring ------------------------------------ */

let started = false;

/** Keeps full screen in step with Prototype view, and listens in the artboard that plays there. */
export function startFullScreen(): void {
  if (started) return;
  started = true;

  let inside: { frame: HTMLIFrameElement; path: string; stop(): void } | null = null;
  const follow = (): void => {
    const path = playingScreen();
    const frame = path && useView.getState().frames[path]?.booted ? frameOf(path) : null;
    if (inside?.frame === frame && inside?.path === path) return;
    inside?.stop();
    inside = path && frame ? { path, frame, stop: listenIn(path, frame) } : null;
  };

  // A screen opened by a link changes the page and the screen one after the other: look once both are done.
  let looking = false;
  const settle = (): void => {
    if (looking || useFullScreen.getState().state === 'off') return;
    looking = true;
    queueMicrotask(() => {
      looking = false;
      if (useFullScreen.getState().state !== 'off' && (!playingScreen() || commenting())) leaveFullScreen();
    });
  };
  useView.subscribe((state, before) => {
    follow();
    settle();
    if (state.screen?.file !== before.screen?.file && state.screen && useFullScreen.getState().state !== 'off') focusScreen();
  });
  useComments.subscribe(settle);
  useFullScreen.subscribe((state, before) => {
    if (state.state !== before.state || state.held !== before.held) fitScreen();
  });

  let pointer = '';
  window.addEventListener('pointerdown', (event) => void (pointer = event.pointerType), true);
  window.addEventListener('click', (event) => {
    if (useFullScreen.getState().state === 'off' || !event.isTrusted) return;
    if (event.target instanceof Element && event.target.closest(`${EXIT_BAR}, ${POPUP}`)) return;
    event.stopImmediatePropagation();
    turnByClick(event, pointer);
  }, true);
}
