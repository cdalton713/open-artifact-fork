/**
 * Where the keyboard goes when an artboard stops filling the window: back to
 * the button on a title that opened it.
 */

export interface Opener {
  path: string;
  /** Opened from the keyboard, not by pointing. */
  keyboard: boolean;
}

export interface Closing {
  opener: Opener | null;
  /** A screen with no mouse: there the focus always goes back. */
  touch: boolean;
  /** Prototype view comes back instead of the canvas. */
  toScreen: boolean;
}

export function givesFocusBack({ opener, touch, toScreen }: Closing): boolean {
  return !toScreen && (touch || opener?.keyboard === true);
}

/** The artboards whose button may take the focus, best first: the opener's, then the one being looked at. */
export function returnTargets(opener: Opener | null, viewed: string): string[] {
  return opener && opener.path !== viewed ? [opener.path, viewed] : [viewed];
}
