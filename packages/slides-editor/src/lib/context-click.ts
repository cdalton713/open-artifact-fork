/** Presses that open a context menu, and where one opened from the keyboard goes. */

/** The fields of a key press {@link isContextMenuKey} reads. */
export interface MenuKeyPress {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/** The menu key, or Shift+F10. */
export function isContextMenuKey(event: MenuKeyPress): boolean {
  if (event.key === 'ContextMenu') return true;
  return event.key === 'F10' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
}

/** The fields of a pointer press {@link isMacControlClick} reads. */
export interface ClickPress {
  pointerType: string;
  button: number;
  ctrlKey: boolean;
}

/**
 * A Control-click on a Mac: a mouse, or a pen on a device without touch
 * points, pressed with Control. The system turns it into a context click, so
 * it neither drags nor changes the selection.
 */
export function isMacControlClick(event: ClickPress, apple: boolean, maxTouchPoints: number): boolean {
  if (!apple || !event.ctrlKey || event.button !== 0) return false;
  return event.pointerType === 'mouse' || (event.pointerType === 'pen' && maxTouchPoints === 0);
}

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Whether a press on `pressed` is in something typed into, where the browser's own menu selects and pastes. */
export function startsInField(pressed: { closest(selector: string): unknown } | null): boolean {
  return Boolean(pressed?.closest(FIELD));
}

/** A point in the window, or a box in it. */
export interface MenuPoint {
  x: number;
  y: number;
}
export interface MenuBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const BESIDE = { x: 40, y: 24, edge: 8 };

/** Where a menu opened from the keyboard on `box` starts: over its near end, inside the window. */
export function menuPointOn(box: MenuBox, view: { width: number; height: number }): MenuPoint {
  const inside = (at: number, size: number): number => Math.max(BESIDE.edge, Math.min(size - BESIDE.edge, at));
  return {
    x: inside(box.left + Math.min(BESIDE.x, box.width / 2), view.width),
    y: inside(box.top + Math.min(BESIDE.y, box.height / 2), view.height),
  };
}
