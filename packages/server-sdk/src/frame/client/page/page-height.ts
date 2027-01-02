/**
 * Tells the shell how tall the page is. A print from the browser's own menu leaves no time to ask: the shell prints the
 * frame as tall as the page last was.
 */

import { pageHeight } from '../print/boxes.ts';
import { parsed, post } from './frame.ts';

const TELL_AFTER_MS = 200;

/** `isHeld`: the page is laid out for a print, and has another height for now. */
export function tellPageHeight(Observer: typeof ResizeObserver, isHeld: () => boolean): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let told = 0;
  const tell = (): void => {
    timer = undefined;
    const height = isHeld() ? told : pageHeight();
    if (height === told) return;
    told = height;
    post({ __frame_page_height: height });
  };
  const soon = (): void => void (timer ??= setTimeout(tell, TELL_AFTER_MS));
  const sizes = new Observer(soon);
  // What reaches out of the body changes the height of neither the body nor the root.
  const parts = new MutationObserver(soon);
  sizes.observe(document.documentElement);
  void parsed.then(() => {
    if (!document.body) return;
    sizes.observe(document.body);
    parts.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
  });
  addEventListener('resize', soon);
  // Pictures, wherever they are.
  addEventListener('load', soon, { capture: true });
}
