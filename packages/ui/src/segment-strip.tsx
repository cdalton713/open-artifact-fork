/**
 * The frame of a segmented control. Its segments share the width there is; when their words need more, the row stays
 * on one line and scrolls, with an arrow at each end for a mouse.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { useControlLabels } from './control-language.ts';
import { endFade, pageStop, reveal, spills, type Span } from './segment-scroll.ts';

/** Props of {@link SegmentStrip}. */
export interface SegmentStripProps {
  /** The look and size of the frame. */
  className?: string;
  /** The look of the arrows. */
  arrowClassName?: string;
  /** The segment picked: it scrolls into view when it changes. */
  picked: string | null;
  /** The group of segments, a button each. */
  children: ReactNode;
  /** Marks the frame as a field, for an editor that gives its fields a look. */
  'data-ui-field'?: string;
}

interface Ends {
  back: boolean;
  on: boolean;
}

/** Placement of the row's segments and of its visible part, from the start of the row on. */
function measured(row: HTMLElement): { segments: Span[]; view: Span; rtl: boolean } {
  const rtl = getComputedStyle(row).direction === 'rtl';
  const frame = row.getBoundingClientRect();
  const scrolled = Math.abs(row.scrollLeft);
  const segments = [...row.querySelectorAll('button')].map((button) => {
    const box = button.getBoundingClientRect();
    const start = (rtl ? frame.right - box.right : box.left - frame.left) + scrolled;
    return { start, end: start + box.width };
  });
  return { segments, view: { start: scrolled, end: scrolled + frame.width }, rtl };
}

const ARROW =
  'hidden h-full w-4 shrink-0 items-center justify-center rounded-[4px] text-fg-muted hover:text-fg aria-disabled:opacity-40 [@media(hover:hover)_and_(pointer:fine)]:flex [&>svg]:size-3 rtl:[&>svg]:-scale-x-100';

export function SegmentStrip({ className, arrowClassName, picked, children, 'data-ui-field': field }: SegmentStripProps) {
  const { uiText } = useControlLabels();
  const frame = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [ends, setEnds] = useState<Ends>({ back: false, on: false });

  const look = useCallback(() => {
    if (!frame.current || !row.current || frame.current.clientWidth === 0) return;
    const { segments, view } = measured(row.current);
    const first = segments[0];
    const last = segments.at(-1);
    if (!first || !last) return;
    const { paddingLeft, paddingRight } = getComputedStyle(frame.current);
    const tight = spills(last.end - first.start, frame.current.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight));
    setScrolls(tight);
    const next = { back: tight && view.start > 1, on: tight && last.end - view.end > 1 };
    setEnds((now) => (now.back === next.back && now.on === next.on ? now : next));
  }, []);

  useLayoutEffect(look);
  useLayoutEffect(() => {
    if (!frame.current || !row.current || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(look);
    sizes.observe(frame.current);
    for (const button of row.current.querySelectorAll('button')) sizes.observe(button);
    return () => sizes.disconnect();
  }, [look, scrolls]);

  const scrollTo = (el: HTMLElement, distance: number, rtl: boolean, behavior: ScrollBehavior): void => el.scrollTo({ left: rtl ? -distance : distance, behavior });

  useLayoutEffect(() => {
    const el = row.current;
    if (!scrolls || !el) return;
    const at = [...el.querySelectorAll('button')].findIndex((button) => button.getAttribute('aria-pressed') === 'true');
    const { segments, view, rtl } = measured(el);
    const segment = segments[at];
    if (segment) scrollTo(el, reveal(segment, view), rtl, 'instant');
  }, [picked, scrolls]);

  const page = (on: boolean): void => {
    const el = row.current;
    if (!el || !(on ? ends.on : ends.back)) return;
    const { segments, view, rtl } = measured(el);
    scrollTo(el, pageStop(segments, view, on), rtl, matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
  };
  const arrow = (on: boolean): ReactNode => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={on ? uiText('Scroll forward') : uiText('Scroll back')}
      aria-disabled={!(on ? ends.on : ends.back) || undefined}
      // The segment that has the focus keeps it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => page(on)}
      className={cn(ARROW, arrowClassName)}
    >
      {on ? <ChevronRight /> : <ChevronLeft />}
    </button>
  );
  const mask = scrolls ? endFade(ends, row.current ? getComputedStyle(row.current).direction === 'rtl' : false) : undefined;

  return (
    <div ref={frame} data-ui-field={field} data-fit={scrolls ? 'scrolls' : undefined} className={cn('flex items-center', className)}>
      {scrolls ? arrow(false) : null}
      <div
        key="row"
        ref={row}
        onScroll={look}
        style={mask ? { maskImage: mask } : undefined}
        className={cn('flex h-full min-w-0 flex-1', scrolls && 'overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&>*]:w-max [&>*]:min-w-full [&>*]:shrink-0')}
      >
        {children}
      </div>
      {scrolls ? arrow(true) : null}
    </div>
  );
}
