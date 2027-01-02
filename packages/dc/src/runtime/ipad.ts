/** Touch keyboard behavior of an iPad. */

/** An iPad, or one asking for the desktop site: a Mac with more than one touch point. */
export function isIPad(): boolean {
  if (typeof navigator === 'undefined' || navigator.maxTouchPoints <= 1) return false;
  const platform = navigator.platform.toLowerCase();
  return ['mac', 'iphone', 'ipad'].some((name) => platform.includes(name));
}

/**
 * Whether Shift counts for a key typed into edited text. An iPad holds Shift on
 * its own to capitalize: Enter keeps it only at a caret in words, Tab never.
 */
export function shiftHeld(event: { key: string; shiftKey: boolean }, ipad: boolean, text: { empty: boolean; collapsed: boolean }): boolean {
  if (!ipad || !event.shiftKey) return event.shiftKey;
  if (event.key === 'Tab') return false;
  return event.key !== 'Enter' || (!text.empty && text.collapsed);
}
