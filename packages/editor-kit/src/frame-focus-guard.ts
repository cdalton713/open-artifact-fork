/** Keeps the page in a frame from taking the focus by itself: it stays with a frame only when the person went there. */
import { typingIn } from './typing-focus.ts';

/** A frame the pointer came over no longer ago than this may have the focus, ms. */
export const POINTER_CAME_MS = 1500;
/** A key that enters a frame gives it the focus within this, ms. */
const KEY_ENTERS_MS = 100;
const ENTERING_KEYS: ReadonlySet<string> = new Set(['Tab', 'Enter']);
/** The longest a browser takes a page as just used after a press or a key, ms. */
const JUST_USED_MS = 5000;
/** Another frame can take the focus from the one that has it without a word here, so the page looks again after this, ms. */
const INNER_FOCUS_MS = 300;

/** What the person did last, seen from the page around the frames: it is not told of a press inside one. */
export interface FrameVisit {
  /** Since the pointer came over the frame it is still over, ms. */
  overFor: number | null;
  /** Since the last press or key outside the frames, ms. */
  outsideFor: number;
  outsideBy: 'key' | 'entering key' | 'touch' | 'pointer' | null;
  /** The focus was in a field outside. */
  typing: boolean;
  /** The browser takes the page, or a frame in it, as just used. */
  used: boolean;
}

export function wentIn({ overFor, outsideFor, outsideBy, typing, used }: FrameVisit): boolean {
  if (overFor !== null && overFor <= POINTER_CAME_MS) return true;
  if (outsideBy === 'entering key' && outsideFor <= KEY_ENTERS_MS) return true;
  if (!used) return false;
  if (outsideFor > JUST_USED_MS) return true;
  return !typing && (overFor !== null || outsideBy === 'touch');
}

/** `always`: a frame of the editor's own. `visited`: when the person went there. `never`: nobody works in it. */
export type FrameMayFocus = 'always' | 'visited' | 'never';

export interface FrameFocusOptions<F> {
  mayFocus(frame: F): FrameMayFocus;
  /** `frame` took the focus, and it was taken back. */
  took?(frame: F): void;
}

export interface FocusPage<F> {
  now(): number;
  /** The frame with the focus. None: it is elsewhere in this window. Undefined: in another window. */
  focused(): F | null | undefined;
  typing(): boolean;
  used(): boolean;
  takeBack(frame: F): void;
}

export interface FrameFocus<F> {
  pointerOver(frame: F | null): void;
  outside(by: NonNullable<FrameVisit['outsideBy']>): void;
  /** Whether to look again in a while: a frame has the focus and keeps it. */
  look(): boolean;
}

export function createFrameFocus<F>(page: FocusPage<F>, options: FrameFocusOptions<F>): FrameFocus<F> {
  let over: { frame: F; since: number } | null = null;
  let last: { by: FrameVisit['outsideBy']; at: number } = { by: null, at: -Infinity };
  let visited: F | null = null;
  return {
    pointerOver(frame) {
      over = frame === null ? null : { frame, since: page.now() };
    },
    outside(by) {
      last = { by, at: page.now() };
    },
    look() {
      const frame = page.focused();
      if (frame === undefined) return visited !== null;
      if (frame === null) {
        visited = null;
        return false;
      }
      if (frame === visited) return true;
      const may = options.mayFocus(frame);
      if (may === 'always') return true;
      const now = page.now();
      const visit: FrameVisit = {
        overFor: over?.frame === frame ? now - over.since : null,
        outsideFor: now - last.at,
        outsideBy: last.by,
        typing: page.typing(),
        used: page.used(),
      };
      if (may === 'visited' && wentIn(visit)) {
        visited = frame;
        return true;
      }
      page.takeBack(frame);
      options.took?.(frame);
      return false;
    },
  };
}

const frameOf = (node: EventTarget | null): HTMLIFrameElement | null => (node instanceof HTMLIFrameElement ? node : null);

/** Guards the focus of this page. Returns the stop. */
export function guardFrameFocus(options: FrameFocusOptions<HTMLIFrameElement>): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  /** What had the focus last, while it is not given up for nothing. */
  let last: HTMLElement | null = null;
  let timer = 0;

  /** The page has the focus again, and nothing in it. */
  const land = (): void => {
    const spot = document.createElement('div');
    spot.tabIndex = -1;
    spot.setAttribute('aria-hidden', 'true');
    spot.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
    document.body.append(spot);
    spot.focus({ preventScroll: true });
    spot.remove();
  };

  const focus = createFrameFocus<HTMLIFrameElement>(
    {
      now: () => performance.now(),
      focused: () => (document.hasFocus() ? frameOf(document.activeElement) : undefined),
      typing: () => last !== null && last.isConnected && typingIn({ activeElement: last }),
      used: () => navigator.userActivation?.isActive ?? true,
      takeBack(frame) {
        const back = last;
        frame.blur();
        if (back?.isConnected) back.focus({ preventScroll: true });
        if (back === null || document.activeElement !== back) land();
      },
    },
    options,
  );

  const look = (): void => {
    clearTimeout(timer);
    if (focus.look()) timer = window.setTimeout(look, INNER_FOCUS_MS);
  };
  // Taken back while it is still moving, the focus would look back and the keys would go to the frame.
  const lookSoon = (): void => {
    clearTimeout(timer);
    timer = window.setTimeout(look, 0);
  };

  window.addEventListener('blur', lookSoon, { signal });
  // Until the person does something here, the page around this one may have the focus, and a frame takes it from there
  // without a word to this window. A frame speaks as it starts, though.
  window.addEventListener('message', ({ source }) => {
    if (source !== window && source !== window.parent && navigator.userActivation?.hasBeenActive === false) lookSoon();
  }, { signal });
  document.addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLElement && !frameOf(target)) last = target;
    lookSoon();
  }, { signal });
  document.addEventListener('focusout', ({ target }) => {
    setTimeout(() => {
      if (last === target && document.hasFocus() && document.activeElement === document.body) last = null;
    }, 0);
  }, { signal });
  document.addEventListener('pointerover', ({ target }) => focus.pointerOver(frameOf(target)), { capture: true, signal });
  document.addEventListener('pointerout', ({ target }) => {
    if (frameOf(target)) focus.pointerOver(null);
  }, { capture: true, signal });
  window.addEventListener('pointerdown', ({ pointerType }) => focus.outside(pointerType === 'touch' ? 'touch' : 'pointer'), { capture: true, signal });
  window.addEventListener('keydown', ({ key }) => focus.outside(ENTERING_KEYS.has(key) ? 'entering key' : 'key'), { capture: true, signal });

  return () => {
    clearTimeout(timer);
    listening.abort();
  };
}
