/**
 * Follows a comment card's edges: dragged with a mouse or a pen, or moved with the arrow keys. The width goes to every
 * card (`card-width.ts`); the card in hand also stays where its edges were left until it closes, while the next one
 * opens at a place of its own.
 *
 * Escape during a drag puts the card back and closes nothing. The key can be pressed in the comments layer, whose
 * shield keeps it from the window, or on the page, where the editor listens on the window too: so one listener is put
 * on the window as this module loads, ahead of the editor's, and another on the layer's root for as long as a drag lasts.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { EDGE_LEAP, EDGE_STEP, heldLeft, holdCard, keepCardWidth, moveEdge, useCardWidth, type CardEdge, type CardHold, type Span } from './card-width.ts';

/** Pixels the pointer travels before a press on an edge is a drag. */
const DRAG_START = 5;

let duringDrag: ((event: Event) => void) | null = null;
if (typeof window !== 'undefined') window.addEventListener('keydown', (event) => duringDrag?.(event), true);

const NO_FINE_POINTER = '(pointer: coarse), (hover: none)';
const watchPointer = (changed: () => void): (() => void) => {
  const query = window.matchMedia(NO_FINE_POINTER);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};

/** Where the person left this card, and how wide it was before they did. */
interface Moved {
  hold: CardHold;
  openedAt: number;
}

interface Drag {
  pointer: number;
  x: number;
  y: number;
  edge: CardEdge;
  card: Span;
  /** What Escape goes back to. */
  before: { chosen: number; moved: Moved | null };
  going: boolean;
  over: AbortController;
}

export interface EdgeHandlers {
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
  onPointerMove(event: ReactPointerEvent<HTMLElement>): void;
  onPointerUp(event: ReactPointerEvent<HTMLElement>): void;
  onPointerCancel(event: ReactPointerEvent<HTMLElement>): void;
  onLostPointerCapture(event: ReactPointerEvent<HTMLElement>): void;
  onMouseDown(event: ReactMouseEvent<HTMLElement>): void;
  onKeyDown(event: ReactKeyboardEvent<HTMLElement>): void;
}

export interface CardEdges {
  /** The width the person chose for the cards; 0 without one, and where cards are not resized. */
  chosen: number;
  /** This card's left edge and the width it opened with, once an edge of it was moved. */
  moved: { left: number; openedAt: number } | null;
  /** The edge being dragged. */
  held: CardEdge | null;
  /** What an edge's handle listens to, for the card as it is drawn; `null` without a precise pointer (a touch screen). */
  handlers: ((edge: CardEdge, card: Span) => EdgeHandlers) | null;
}

/** `own`: the card's width by itself. `beside`: the pin, or the point, it stands beside. `surface`: its layer's width. */
export function useCardEdges(own: number, beside: Span, surface: number): CardEdges {
  const chosen = useCardWidth((state) => state.chosen);
  const coarse = useSyncExternalStore(watchPointer, () => window.matchMedia(NO_FINE_POINTER).matches);
  const [moved, setMoved] = useState<Moved | null>(null);
  const [held, setHeld] = useState<CardEdge | null>(null);
  const drag = useRef<Drag | null>(null);

  /** Whether the edge is anywhere else than it was. */
  const move = (edge: CardEdge, card: Span, by: number): boolean => {
    const next = moveEdge(card, edge, by, own, surface);
    if (next === null) return false;
    setMoved({ hold: holdCard(next.left, beside), openedAt: moved?.openedAt ?? card.width });
    useCardWidth.setState({ chosen: next.width });
    return true;
  };
  const putBack = ({ before }: Drag): void => {
    setMoved(before.moved);
    useCardWidth.setState({ chosen: before.chosen });
  };
  /** The edge is let go: `keeps` its place, or not. */
  const letGo = (keeps: boolean): void => {
    const last = drag.current;
    if (last === null) return;
    drag.current = null;
    duringDrag = null;
    last.over.abort();
    setHeld(null);
    if (!last.going) return;
    if (keeps) keepCardWidth();
    else putBack(last);
  };
  const latest = useRef(letGo);
  latest.current = letGo;
  useEffect(() => () => latest.current(true), []);

  const press = (edge: CardEdge, card: Span, event: ReactPointerEvent<HTMLElement>): void => {
    // With Control held a Mac's press asks for the context menu.
    if (event.pointerType === 'touch' || event.button !== 0 || event.ctrlKey) return;
    letGo(true);
    const handle = event.currentTarget;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      return; // Already up.
    }
    const over = new AbortController();
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, edge, card, before: { chosen, moved }, going: false, over };
    setHeld(edge);
    duringDrag = (key) => {
      if (!(key instanceof KeyboardEvent) || key.key !== 'Escape' || !drag.current?.going) return;
      key.preventDefault();
      key.stopImmediatePropagation();
      latest.current(false);
    };
    handle.getRootNode().addEventListener('keydown', duringDrag, { capture: true, signal: over.signal });
    window.addEventListener('blur', () => latest.current(true), { signal: over.signal });
  };

  const follow = (event: ReactPointerEvent<HTMLElement>): void => {
    const now = drag.current;
    if (now?.pointer !== event.pointerId) return;
    // The button came up where nothing told the page.
    if ((event.buttons & 1) === 0) return letGo(true);
    const by = event.clientX - now.x;
    now.going ||= Math.hypot(by, event.clientY - now.y) > DRAG_START;
    if (now.going && !move(now.edge, now.card, by)) putBack(now);
  };

  const release = (event: ReactPointerEvent<HTMLElement>): void => {
    if (drag.current?.pointer === event.pointerId) letGo(true);
  };

  const step = (edge: CardEdge, card: Span, event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    const by = event.shiftKey ? EDGE_LEAP : EDGE_STEP;
    if (move(edge, card, event.key === 'ArrowRight' ? by : -by)) keepCardWidth();
  };

  return {
    chosen: coarse ? 0 : chosen,
    moved: moved && { left: heldLeft(moved.hold, beside), openedAt: moved.openedAt },
    held,
    handlers: coarse
      ? null
      : (edge, card) => ({
          onPointerDown: (event) => press(edge, card, event),
          onPointerMove: follow,
          onPointerUp: release,
          onPointerCancel: release,
          onLostPointerCapture: release,
          // The keyboard stays where it is, in a reply being written.
          onMouseDown: (event) => event.preventDefault(),
          onKeyDown: (event) => step(edge, card, event),
        }),
  };
}
