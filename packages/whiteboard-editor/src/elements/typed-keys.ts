/**
 * Keys typed on the on-screen keyboard of an iPhone or iPad. While it
 * capitalizes the next letter by itself, Return and Tab arrive as if Shift
 * were held: a key event alone cannot tell the two apart, so a page keeps
 * track of the Shift key itself.
 */

/** What tells a touch Apple device: its platform name and how many fingers it follows. */
export type TouchDevice = Pick<Navigator, 'platform' | 'maxTouchPoints'>;

/** Whether this is an iPhone or iPad (an iPad calls itself a Mac). */
export function isTouchAppleDevice(device: TouchDevice | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (device === undefined || device.maxTouchPoints < 2) return false;
  const platform = device.platform.toLowerCase();
  return ['iphone', 'ipad', 'mac'].some((name) => platform.includes(name));
}

/** The state of the real Shift key in a window. */
export interface ShiftKeyWatch {
  /** Whether a Shift key is down on a hardware keyboard. */
  held(): boolean;
}

const watches = new WeakMap<Window, ShiftKeyWatch>();

/** Follows the window's Shift key from now on (once per window). */
export function watchShiftKey(view: Window): ShiftKeyWatch {
  const running = watches.get(view);
  if (running) return running;
  let down = false;
  const letGo = (event: KeyboardEvent | TouchEvent): void => {
    if (!event.shiftKey) down = false;
  };
  view.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Shift') down = true;
      else letGo(event);
    },
    true,
  );
  view.addEventListener('keyup', letGo, true);
  view.addEventListener('touchstart', letGo, { capture: true, passive: true });
  view.addEventListener('blur', () => {
    down = false;
  });
  const watch: ShiftKeyWatch = { held: () => down };
  watches.set(view, watch);
  return watch;
}

/** What the field a key is typed in is like at that moment. */
export interface TypingField {
  /** It holds no words. */
  empty: boolean;
  /** Words are selected, not just a caret. */
  selected: boolean;
}

/**
 * The chord meant by a pressed one: on a touch Apple device, Shift that no
 * key holds down is the keyboard's own capitalizing, which leaves Tab as
 * Tab, and Return as Return where a line starts (an empty field, or words
 * about to be replaced).
 */
export function meantChord(chord: string, field: TypingField, shiftHeld: boolean, touchApple: boolean = isTouchAppleDevice()): string {
  if (shiftHeld || !touchApple) return chord;
  if (chord === 'Shift+Tab') return 'Tab';
  return chord === 'Shift+Return' && (field.empty || field.selected) ? 'Return' : chord;
}
