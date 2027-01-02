/**
 * When a live card on a canvas is in use (the person is working in its frame), so the selection bar can say so and
 * offer the way back.
 */

/** How often focus is looked at, ms. */
export const CARD_FOCUS_MS = 100;
/** How many looks in a row the frame must have focus, so passing through it changes nothing. */
const LOOKS_TO_ENTER = 2;

export interface CardFocus {
  /** The card's frame has focus. */
  frame: boolean;
  /** This window has focus. */
  window: boolean;
  /** Focus is on the bar. */
  bar: boolean;
}

export interface CardUse {
  using: boolean;
  seen: number;
  /** Left by Done: not entered again until focus has left the frame once. */
  held: boolean;
}

export const CARD_IDLE: CardUse = { using: false, seen: 0, held: false };

export function cardLook(use: CardUse, focus: CardFocus): CardUse {
  if (focus.frame) {
    if (use.held || use.using) return use;
    const seen = use.seen + 1;
    return { using: seen >= LOOKS_TO_ENTER, seen, held: false };
  }
  if (use.using && (!focus.window || focus.bar)) return use;
  return use.using || use.seen > 0 || use.held ? CARD_IDLE : use;
}

/** Done, or a press outside the card and its bar. */
export function cardLeft(use: CardUse): CardUse {
  return { using: false, seen: 0, held: use.using || use.held };
}

const SLIDE_PLACE = /^#slide-(?:~[A-Za-z0-9_-]{1,64}|[0-9a-f]{12})$/;

/** Whether what is edited in a card changes the artifact it was made from: its whole, or one page or slide of it. */
export function cardEditsOriginal(type: string, hash: string): boolean {
  if (type === 'motion') return false;
  if (type === 'data' || !hash) return !hash;
  return hash.startsWith('#page-') || SLIDE_PLACE.test(hash);
}

/**
 * Whether an artifact of `type` can be edited in its card at `place` (its address's `#…`, or none): documents and
 * sheets anywhere, a page never (it has no editor of its own), others where the card shows the whole of it, a page or
 * a slide.
 */
export function canEditInCard(type: string | undefined, place: string | undefined): boolean {
  if (type === undefined || type === 'page') return false;
  return type === 'docs' || type === 'sheets' || cardEditsOriginal(type, place ?? '');
}

/** What people with access can change of an artifact in its card: nothing, its words by a double-click, or all of it. */
export type CardEditing = 'none' | 'words' | 'all';

const WORDS_BY_DOUBLE_CLICK: ReadonlySet<string> = new Set(['slides', 'whiteboard', 'design']);

export function cardEditing(editable: boolean, type: string | undefined): CardEditing {
  if (!editable) return 'none';
  return WORDS_BY_DOUBLE_CLICK.has(type ?? '') ? 'words' : 'all';
}

export interface CardWatchOptions {
  /** `node` when it is the frame of a live card that can be worked in. */
  card(node: Element): HTMLIFrameElement | null;
  /** Elements whose presses and focus belong to the card's bar. */
  bar: string;
  /** A drag or resize is under way. */
  paused(): boolean;
  /** The card now in use, or none. */
  changed(frame: HTMLIFrameElement | null): void;
  /** Takes focus back to the canvas. */
  leave(): void;
}

export function watchCardInUse(options: CardWatchOptions): { done(): void; stop(): void } {
  if (matchMedia('(pointer: coarse)').matches) return { done: () => undefined, stop: () => undefined };
  let use = CARD_IDLE;
  let card: HTMLIFrameElement | null = null;
  const settle = (next: CardUse): void => {
    const was = use.using;
    use = next;
    if (next.using !== was) options.changed(next.using ? card : null);
  };
  const inBar = (node: EventTarget | null): boolean => node instanceof Element && node.closest(options.bar) !== null;
  const timer = setInterval(() => {
    if (options.paused()) return;
    const active = document.activeElement;
    const focused = active ? options.card(active) : null;
    if (focused && focused !== card) {
      settle(CARD_IDLE);
      card = focused;
    }
    if (card && !card.isConnected) return settle(CARD_IDLE);
    settle(cardLook(use, { frame: focused !== null, window: document.hasFocus(), bar: inBar(active) }));
  }, CARD_FOCUS_MS);
  const done = (): void => {
    if (!use.using) return;
    settle(cardLeft(use));
    options.leave();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (use.using && !inBar(event.target) && event.target !== card) done();
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  return {
    done,
    stop() {
      clearInterval(timer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      settle(CARD_IDLE);
    },
  };
}
