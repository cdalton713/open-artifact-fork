/**
 * "Scroll to zoom": a choice kept in this browser and shared by the design
 * canvas, the whiteboard and the slides Canvas view. Off (the default), the
 * wheel pans and ⌘/Ctrl + wheel zooms. On, the wheel zooms at the pointer
 * without a modifier key, and panning is a drag with the right or middle
 * button or with Space held. It is meant for a mouse: while it is on, a
 * trackpad's two-finger scroll zooms too. A pinch zooms either way.
 */

const KEY = 'open-artifacts-canvas-wheel-zoom';

const listeners = new Set<() => void>();

/** Whether a plain wheel zooms. */
export function wheelZooms(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Turns "Scroll to zoom" on or off for this browser. */
export function setWheelZooms(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage may be unavailable */
  }
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` when the choice changes here or in another tab. */
export function onWheelZoomsChange(listener: () => void): () => void {
  listeners.add(listener);
  const storage = (event: StorageEvent): void => {
    if (event.key === KEY || event.key === null) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', storage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', storage);
  };
}
