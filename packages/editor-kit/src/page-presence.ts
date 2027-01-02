/**
 * Whether the person is in this page: the pointer is over it, or it has the focus. A page framed by another uses this
 * to rest its own controls while the person is elsewhere.
 */

interface PresenceTarget<E> {
  addEventListener(name: string, listener: (event: E) => void): void;
  removeEventListener(name: string, listener: (event: E) => void): void;
}

export interface PresenceWindow extends PresenceTarget<unknown> {
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(timer: number): void;
  readonly document: {
    hasFocus(): boolean;
    readonly activeElement: { readonly tagName: string } | null;
    readonly documentElement: PresenceTarget<{ readonly pointerType: string }>;
  };
}

const WINDOW_EVENTS = ['focus', 'blur'];
/** A frame inside this page that has the focus gives it up without a word here, so the page looks again after this. */
const INNER_FOCUS_MS = 300;

/** Calls `changed` now and whenever the pointer or the focus comes or goes. Returns the stop. */
export function watchPagePresence(changed: (here: boolean) => void, win: PresenceWindow = window): () => void {
  const root = win.document.documentElement;
  // A touch leaves no pointer resting here, so only a mouse or a pen counts.
  let over = false;
  let timer = 0;
  const look = (): void => {
    win.clearTimeout(timer);
    const focused = win.document.hasFocus();
    changed(focused || over);
    if (focused && win.document.activeElement?.tagName === 'IFRAME') timer = win.setTimeout(look, INNER_FOCUS_MS);
  };
  // The focus is where it is going only once the event is over.
  const lookSoon = (): void => {
    win.clearTimeout(timer);
    timer = win.setTimeout(look, 0);
  };
  const enter = (event: { readonly pointerType: string }): void => {
    over = event.pointerType !== 'touch';
    look();
  };
  const leave = (): void => {
    over = false;
    look();
  };
  look();
  for (const name of WINDOW_EVENTS) win.addEventListener(name, lookSoon);
  root.addEventListener('pointerenter', enter);
  root.addEventListener('pointerleave', leave);
  return () => {
    win.clearTimeout(timer);
    for (const name of WINDOW_EVENTS) win.removeEventListener(name, lookSoon);
    root.removeEventListener('pointerenter', enter);
    root.removeEventListener('pointerleave', leave);
  };
}
