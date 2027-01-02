/** Moves a strip over selected words out from under the menu Android puts there. */

import { useEffect, useState, type RefObject } from 'react';
import { clearAndroidMenu, type Edges } from '../lib/floating.ts';
import { hasSelectionMenu, selectedWords, stripInUse, watchPopupTaps } from '../services/selection-menu.ts';

/** How far to move the strip from its own place, px (down is positive). The strip is drawn with it. `room` is where it may go. */
export function useMenuClearance(strip: RefObject<HTMLElement | null>, room: Edges | null): number {
  const [shift, setShift] = useState(0);
  // Runs after every render: the strip's own place may have changed.
  useEffect(() => {
    const element = strip.current;
    if (!element || !room) {
      // The next strip starts from its own place.
      setShift(0);
      return;
    }
    if (!hasSelectionMenu()) return;
    const doc = element.ownerDocument;
    const measure = (): void => {
      const words = selectedWords(doc);
      const { top, bottom } = element.getBoundingClientRect();
      if (stripInUse(element) && top >= room.top && bottom <= room.bottom) return;
      setShift(clearAndroidMenu({ top: top - shift, bottom: bottom - shift }, words, room, shift));
    };
    let frame = requestAnimationFrame(measure);
    const again = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    doc.addEventListener('selectionchange', again);
    const stopTaps = watchPopupTaps(element);
    return () => {
      cancelAnimationFrame(frame);
      doc.removeEventListener('selectionchange', again);
      stopTaps();
    };
  });
  return shift;
}
