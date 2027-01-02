/**
 * Every slide of the show as a grid to pick from, over the stage or in the
 * speaker views. The arrows, Home and End move through it, Enter or Space
 * goes to the slide, and a click does the same. The show hands it the keys
 * (`keys`), so they work wherever the focus is.
 */

import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from '@openartifactsai/slides-core';
import { cn } from '@openartifactsai/ui';
import { uiText } from '../../i18n/locale.ts';
import { gridKey, slideOnScreen, tileText } from '../../lib/show-grid.ts';
import { useElementSize } from '../../render/SlideView.tsx';
import { playOrder, type Firing } from '../../services/click-triggers.ts';
import { buildPhases } from '../../services/present.ts';
import { SlideThumb } from '../SlideThumb.tsx';
import { ShowSlide } from './ShowSlide.tsx';

/** What the show gives the grid's keys to. */
export interface ShowGridKeys {
  /** True when the grid took the key. */
  press(event: KeyboardEvent): boolean;
}

/** Where the show is on its slide. */
export interface GridStep {
  done: number;
  firings: readonly Firing[];
}

/** Props of {@link ShowGrid}. */
export interface ShowGridProps {
  slides: readonly Slide[];
  /** Each slide's number in the deck. */
  numbers: readonly number[];
  /** The slide on screen. */
  at: number;
  /** Draws the slide on screen as it stands; without it the tile shows the whole slide. */
  step?: GridStep;
  onPick: (index: number) => void;
  keys: Ref<ShowGridKeys>;
  /** Over the stage, with room for the control bar under it. */
  overStage?: boolean;
}

/** Slides whose tiles are within a screenful of the grid's view; null where that cannot be watched. */
function useNearTiles(box: RefObject<HTMLElement | null>, slides: readonly Slide[]): ReadonlySet<string> | null {
  const [near, setNear] = useState<ReadonlySet<string> | null>(() => (typeof IntersectionObserver === 'function' ? new Set() : null));
  const ids = slides.map((slide) => slide.id).join(' ');
  useEffect(() => {
    const root = box.current;
    const Observer = root?.ownerDocument.defaultView?.IntersectionObserver;
    if (!root || !Observer) return;
    const observer = new Observer(
      (entries) =>
        setNear((before) => {
          const now = new Set(before);
          for (const { target, isIntersecting } of entries) {
            const id = target.getAttribute('data-presenter-tile')!;
            if (isIntersecting) now.add(id);
            else now.delete(id);
          }
          return now;
        }),
      { root, rootMargin: '100% 0px' },
    );
    for (const tile of root.children) observer.observe(tile);
    return () => observer.disconnect();
  }, [box, ids]);
  return near;
}

/** The slide on screen at its step. A scene has no picture until its slide has played through. */
function SlideAtStep({ slide, done, firings, steps }: GridStep & { slide: Slide; steps: number }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  return (
    <div ref={box} className={cn('pointer-events-none absolute inset-0', done < steps && '[&_[data-open-artifacts-kind=embed]:not(.open-artifacts-embed-still)]:invisible')}>
      {size?.w ? <ShowSlide slide={slide} done={done} firings={firings} animate={false} scale={size.w / SLIDE_WIDTH} preview /> : null}
    </div>
  );
}

export function ShowGrid({ slides, numbers, at, step, onPick, keys, overStage = false }: ShowGridProps): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const near = useNearTiles(box, slides);
  const here = slides[at];
  /** The tile Tab and the arrows are on, once it is not the slide on screen. */
  const [away, setAway] = useState<string | null>(null);
  if (away !== null && away === here?.id) setAway(null);
  const [ringed, setRinged] = useState(false);
  const awayAt = slides.findIndex((slide) => slide.id === away);
  const cursor = awayAt < 0 ? at : awayAt;

  /** Where to bring the cursor's tile when it moves by a key (or first shows). */
  const bring = useRef<ScrollLogicalPosition | undefined>('center');
  const lastFocused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const block = bring.current;
    bring.current = undefined;
    const tile = box.current?.children[cursor] as HTMLElement | undefined;
    if (!tile) return;
    const page = tile.ownerDocument;
    const focused = page.activeElement as HTMLElement | null;
    const lost = focused === page.body && lastFocused.current?.isConnected === false;
    if (!block && !lost && !box.current!.contains(focused)) return;
    tile.scrollIntoView({ block: block ?? 'nearest' });
    if (block || page.hasFocus()) tile.focus({ preventScroll: true });
    else focused?.blur();
  }, [cursor]);

  useImperativeHandle(keys, () => ({
    press(event) {
      const corners = () =>
        [...box.current!.children].map((tile) => {
          const { left, right, top } = tile.getBoundingClientRect();
          return { x: getComputedStyle(tile).direction === 'rtl' ? right : left, y: top };
        });
      const action = gridKey(event, cursor, slides.length, corners);
      if (!action) return false;
      event.preventDefault();
      setRinged(true);
      if (action === 'pick') {
        if (!event.repeat) onPick(cursor);
      } else if (action !== 'stay') {
        bring.current = 'nearest';
        setAway(slides[action.tile]!.id);
      }
      return true;
    },
  }));

  const order = useMemo(() => (step && here ? playOrder(here, step.firings) : undefined), [step, here]);
  const onScreen = useMemo(() => {
    if (!step || !order || !here) return undefined;
    return slideOnScreen(here, buildPhases(here, [...order.past, ...order.steps], order.past.length + step.done, false));
  }, [step, order, here]);

  const empty = <span className="block" style={{ aspectRatio: `${SLIDE_WIDTH} / ${SLIDE_HEIGHT}` }} />;
  return (
    <div
      ref={box}
      role="group"
      aria-label={uiText('Grid')}
      data-presenter-grid=""
      className={cn(
        'grid min-h-0 flex-1 content-start overflow-y-auto overscroll-contain text-white [@media(max-height:420px)]:grid-cols-[repeat(auto-fill,minmax(140px,1fr))]!',
        overStage
          ? 'scroll-pt-3 scroll-pb-22 grid-cols-[repeat(auto-fill,minmax(clamp(min(150px,45%),18%,320px),1fr))] gap-5 px-6 pb-22 pt-6'
          : 'grid-cols-[repeat(auto-fill,minmax(clamp(150px,30%,220px),1fr))] gap-3 px-4 pb-4 pt-2',
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    >
      {slides.map((slide, index) => {
        const current = index === at;
        const { name, title } = tileText((current && onScreen) || slide, numbers[index]!, numbers.at(-1)!);
        return (
          <button
            key={slide.id}
            type="button"
            data-presenter-tile={slide.id}
            tabIndex={index === cursor ? 0 : -1}
            aria-label={name}
            aria-current={current ? 'true' : undefined}
            className={cn(
              'group/tile block w-full touch-manipulation scroll-m-3 rounded-md text-start outline-none',
              current ? 'cursor-default' : 'cursor-pointer',
              ringed && index === cursor && 'outline-3 outline-offset-4 outline-accent',
            )}
            onFocus={(event) => {
              lastFocused.current = event.currentTarget;
              if (index !== cursor) setAway(slide.id);
            }}
            onClick={() => onPick(index)}
          >
            <span className={cn('relative block w-full overflow-hidden rounded-md bg-neutral-900', current ? 'outline-3 outline-accent' : 'ring-1 ring-white/15 group-hover/tile:ring-white/45')}>
              {current && step && order ? (
                <>
                  {empty}
                  <SlideAtStep slide={slide} {...step} steps={order.steps.length} />
                </>
              ) : current || !near || near.has(slide.id) ? (
                <SlideThumb slide={slide} />
              ) : (
                empty
              )}
            </span>
            <span className={cn('mt-1 block truncate', overStage ? 'text-sm' : 'text-xs', current ? 'font-semibold text-white' : 'text-white/80')}>
              {numbers[index]}
              {title ? <span className="font-normal text-white/50"> {'\u00b7'} {title}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
