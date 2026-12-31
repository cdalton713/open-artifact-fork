/**
 * What a page shown as a live card on a board leaves to the board: keys, wheel turns, pinches and drags the page made
 * nothing of. The board says which it takes (`card_takes`); the card passes on those and no others (`card_key`,
 * `card_gesture`). An unused Escape goes up in any case (`embed_escape`).
 */

/** Keys that turn or scroll: a show around the card can use them. */
export const CARD_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' '] as const;
export type CardKey = (typeof CARD_KEYS)[number];

/** What the board around a live card takes from it. */
export interface CardTakes {
  /** {@link CARD_KEYS}. */
  keys: boolean;
  /** Turns of the wheel that scroll nothing in the page: the board moves. */
  wheel: boolean;
  /** Pinches, and turns of the wheel with Ctrl held: the board zooms. */
  zoom: boolean;
  /** Mouse drags that start where the page has nothing to drag or select: the card moves. */
  drag: boolean;
}

export const TAKES_NOTHING: CardTakes = { keys: false, wheel: false, zoom: false, drag: false };

/**
 * One step of a gesture the page left. `x` and `y` are where in the card, each from 0 to 1 of its width and height; the
 * steps of a drag after its start say only where on the screen, since the card moves along.
 */
export type CardGesture =
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'zoom'; x: number; y: number; dy: number }
  | { kind: 'drag-start'; x: number; y: number; screenX: number; screenY: number }
  | { kind: 'drag-move' | 'drag-end' | 'drag-cancel'; screenX: number; screenY: number };

const NUMBERS: Record<CardGesture['kind'], readonly string[]> = {
  wheel: ['x', 'y', 'dx', 'dy'],
  zoom: ['x', 'y', 'dy'],
  'drag-start': ['x', 'y', 'screenX', 'screenY'],
  'drag-move': ['screenX', 'screenY'],
  'drag-end': ['screenX', 'screenY'],
  'drag-cancel': ['screenX', 'screenY'],
};

const fieldsOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? { ...value } : {});

/** A board's `takes`: only what it says outright. */
export function cardTakesOf(value: unknown): CardTakes {
  const { keys, wheel, zoom, drag } = fieldsOf(value);
  return { keys: keys === true, wheel: wheel === true, zoom: zoom === true, drag: drag === true };
}

export function cardKeyOf(value: unknown): CardKey | null {
  return CARD_KEYS.find((key) => key === value) ?? null;
}

/** A card's gesture with its numbers checked, or `null` when it is none. */
export function cardGestureOf(value: unknown): CardGesture | null {
  const said = fieldsOf(value);
  const kind = (Object.keys(NUMBERS) as CardGesture['kind'][]).find((one) => one === said.kind);
  if (!kind) return null;
  const numbers = NUMBERS[kind].map((name) => [name, said[name]] as const);
  if (!numbers.every(([, number]) => typeof number === 'number' && Number.isFinite(number))) return null;
  return Object.fromEntries([['kind', kind], ...numbers]) as CardGesture;
}
