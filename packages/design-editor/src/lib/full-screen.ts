/**
 * Playing full screen, without the stores: when the editor is out of sight,
 * what the end of the browser's full screen means, which artboards a turn
 * goes through and which keys turn.
 */

import { uiText } from '../i18n/locale.ts';
import { pageOf, type Canvas } from '@openartifactsai/design-core';
import { steppableArtboards } from './artboard-steps.ts';

/** Said as the editor gives way to one artboard. */
export const EDITOR_HIDDEN = {
  stepping: uiText('The editor is hidden. Use the left and right arrow keys to move between artboards. To bring the editor back, press Esc or exit full screen.'),
  playing: uiText('The editor is hidden and the prototype is playing. To bring the editor back, press Esc or exit full screen.'),
} as const;

/**
 * `asking`: the browser has not answered yet. `screen`: it shows the page
 * full screen. `window`: it would not, so the artboard has the whole window.
 */
export type FullScreenState = 'off' | 'asking' | 'screen' | 'window';

/** Escape pressed this recently is what ended the browser's full screen. */
export const ESCAPE_ENDS_MS = 1_500;
/** Leaving the window this recently is what ended it. */
export const BLUR_ENDS_MS = 400;
/** Until this long after it started, the browser can end full screen by itself (Apple windows animate for longer). */
export const settleTime = (apple: boolean): number => (apple ? 1_000 : 500);

/** Whether the editor around the artboard is out of sight. `held`: it stays until the browser answers. */
export function editorHidden(full: { state: FullScreenState; held: boolean }): boolean {
  return full.state !== 'off' && !(full.state === 'asking' && full.held);
}

/** What was known when the browser's full screen ended. Times are ms since each happened (`Infinity`: never). */
export interface FullscreenLoss {
  sinceEntered: number;
  sinceEscape: number;
  sinceBlur: number;
  /** How long this browser takes to settle ({@link settleTime}). */
  settle: number;
  /** The page has the keyboard. */
  focused: boolean;
  /** The keyboard is in the playing artboard. */
  inFrame: boolean;
}

/**
 * The person ended it (`leave`: the editor comes back), the browser did
 * (`window`: the artboard keeps the window), or it shows once the window has
 * the keyboard again (`wait`).
 */
export function afterFullscreenLoss(loss: FullscreenLoss): 'leave' | 'window' | 'wait' {
  if (loss.sinceEntered === Infinity) return 'window';
  if (loss.sinceEscape < ESCAPE_ENDS_MS) return 'leave';
  if (loss.sinceEntered < loss.settle) return 'window';
  if (loss.focused) return 'leave';
  return !loss.inFrame && loss.sinceBlur >= BLUR_ENDS_MS ? 'window' : 'wait';
}

export type Turn = { dir: 1 | -1; toEnd?: boolean };

/** Where a key turns to while a still artboard shows full screen. */
export function presentingTurn(key: string, shift: boolean): Turn | null {
  switch (key) {
    case ' ':
      return { dir: shift ? -1 : 1 };
    case 'PageDown':
      return { dir: 1 };
    case 'PageUp':
      return { dir: -1 };
    case 'Home':
      return { dir: -1, toEnd: true };
    case 'End':
      return { dir: 1, toEnd: true };
    default:
      return null;
  }
}

/** Where a key turns to in Prototype view, and full screen. */
export function screenTurn(key: string): Turn | null {
  if (key === 'ArrowRight' || key === 'PageDown') return { dir: 1 };
  if (key === 'ArrowLeft' || key === 'PageUp') return { dir: -1 };
  return null;
}

/** The artboards of the screen's page a turn goes through; `stills` leaves out prototypes, which keep their own keys. */
export function turnOrder(canvas: Canvas, screen: string, stills: boolean): string[] {
  const entry = canvas.boards[screen];
  if (!entry) return [];
  const order = steppableArtboards(canvas, pageOf(canvas, entry));
  return stills ? order.filter((path) => canvas.boards[path]!.is_interactive !== true) : order;
}

/** The artboard a turn lands on; null at the end, or when the screen is not one of `order`. */
export function turnTarget(order: readonly string[], screen: string, { dir, toEnd }: Turn): string | null {
  const from = order.indexOf(screen);
  if (from === -1) return null;
  const to = toEnd ? (dir === 1 ? order.length - 1 : 0) : from + dir;
  return to === from ? null : order[to] ?? null;
}

/** This much more to scroll down (CSS pixels) keeps a key in the page; upward, any amount does. */
const SCROLL_ROOM = 24;

/** Whether a box still scrolls the way a turning key would push it. */
export function scrollsFurther(box: { scrollTop: number; scrollHeight: number; clientHeight: number }, dir: 1 | -1): boolean {
  return dir === 1 ? box.scrollHeight - box.clientHeight - box.scrollTop > SCROLL_ROOM : box.scrollTop > 0;
}

/** Whether a box is wide enough to scroll sideways, so ← and → are its own. */
export function scrollsSideways(box: { scrollWidth: number; clientWidth: number }): boolean {
  return box.scrollWidth - box.clientWidth > SCROLL_ROOM;
}
