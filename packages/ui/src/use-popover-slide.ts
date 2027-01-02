import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { slideOff, type PopoverSubject } from './popover-slide.ts';

interface SlidAnchor {
  contextElement: Element;
  getBoundingClientRect: () => DOMRect;
}

/** Where a slid popover goes: `offset` px from its button's left edge, `width` px wide. */
interface Slid {
  offset: number;
  width: number;
}

/**
 * Keeps a popover above or below its button off its `subject`: measured once it is placed, and again when its size
 * changes. Spread `positioner` on the popover's positioner and give `button` to its trigger.
 */
export function usePopoverSlide(subject: (() => PopoverSubject | null) | undefined): {
  button: RefObject<HTMLButtonElement | null>;
  positioner: { ref: (element: HTMLElement | null) => void; anchor: SlidAnchor | undefined };
} {
  const button = useRef<HTMLButtonElement>(null);
  const [placed, setPlaced] = useState<HTMLElement | null>(null);
  const [slid, setSlid] = useState<Slid | null>(null);
  const latest = useRef(subject);
  useEffect(() => {
    latest.current = subject;
  });
  const slides = subject !== undefined;
  useEffect(() => {
    const opener = button.current;
    if (!slides || !placed || !opener) return;
    let unslid: number | null = null;
    let frame = 0;
    const place = (): void => {
      const from = opener.getBoundingClientRect();
      const at = placed.getBoundingClientRect();
      const middle = (from.top + from.bottom) / 2;
      const changes = latest.current?.() ?? null;
      if (!changes || (at.bottom > middle && at.top < middle)) return;
      unslid ??= at.left - from.left;
      const left = from.left + unslid;
      const by = slideOff({ left, right: left + at.width, top: at.top, bottom: at.bottom }, changes, from, document.documentElement.clientWidth);
      const next = by === 0 ? null : { offset: unslid + by, width: at.width };
      flushSync(() => setSlid(next));
    };
    const sized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    });
    sized.observe(placed);
    return () => {
      sized.disconnect();
      cancelAnimationFrame(frame);
      setSlid(null);
    };
  }, [placed, slides]);
  const anchor = useMemo((): SlidAnchor | undefined => {
    const opener = button.current;
    if (!slid || !opener) return undefined;
    return {
      contextElement: opener,
      getBoundingClientRect: () => {
        const from = opener.getBoundingClientRect();
        return new DOMRect(from.x + slid.offset, from.y, slid.width, from.height);
      },
    };
  }, [slid]);
  return { button, positioner: { ref: setPlaced, anchor } };
}
