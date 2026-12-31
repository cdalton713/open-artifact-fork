/**
 * VoiceOver on a phone or a tablet: WebKit reads the page when its frame has another size than the one it is shown in,
 * and VoiceOver then finds parts of the page where they are not. Hidden from it for a moment, the page is read again.
 */

import { loaded, nextFrame } from './frame.ts';
import { isTouchWebKit } from './touch-text.ts';

export function readAgainOnceShown(): void {
  if (!isTouchWebKit()) return;
  void loaded.then(() => nextFrame(() => {
    const { documentElement: root } = document;
    if (root.hasAttribute('aria-hidden')) return;
    root.getBoundingClientRect();
    root.setAttribute('aria-hidden', 'true');
    root.removeAttribute('aria-hidden');
  }));
}
