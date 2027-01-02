/**
 * The deck framed read only by another page (`#view-inline`): one slide
 * fitted to the frame with every build shown, and, when there is more than
 * one slide, a pager under it. ← and → page from anywhere in the view.
 * Skipped slides are left out unless every slide is skipped.
 *
 * In a card the pager goes step by step through the builds, as a show does
 * (Page Up and Page Down too), and presents the deck full screen. A show
 * around the card can take the steps (services/inline.ts).
 */

import { uiText } from '../i18n/locale.ts';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronLeft, ChevronRight, Play, Presentation, TriangleAlert } from 'lucide-react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from '@openartifactsai/slides-core';
import { Announcer } from '@openartifactsai/editor-kit/react';
import { CrashBoundary, EmptyState, IconButton, cn } from '@openartifactsai/ui';
import { useDeck } from '../state/deck.ts';
import { useInlineView } from '../state/inline.ts';
import { useView } from '../state/view.ts';
import { pagerStep, pagerText, slideAfterChange, takesTyping } from '../lib/inline-view.ts';
import { openWithRetry } from '../services/open-retry.ts';
import { watchViewer } from '../services/card-surface.ts';
import { inCard, pagerPlace, presentable, presentView, startInlineView, turnView, viewedSlides, viewedTitle, viewedTurns } from '../services/inline.ts';
import { buildSteps, restingPhases } from '../services/present.ts';
import { resolveSrc } from '../services/session.ts';
import { stepWords, type Spoken } from '../services/words-brought-in.ts';
import { BUILD_MS } from '../render/css.ts';
import { syncDeckFonts } from '../render/fonts.ts';
import { SlideView, useElementSize, type RenderOptions } from '../render/SlideView.tsx';
import { OpenFailed } from './OpenFailed.tsx';
import { OpeningView } from './OpeningView.tsx';
import { CrashCard } from './CrashCard.tsx';
import { Presenter } from './present/Presenter.tsx';
import { ShowSlide } from './present/ShowSlide.tsx';

const openInline = openWithRetry(startInlineView);

/** A slide as it looks once all its builds have played, scaled to `scale`. */
export function ViewedSlide({ slide, scale, capture = false }: { slide: Slide; scale: number; capture?: boolean }): ReactNode {
  const builds = useMemo(() => restingPhases(slide), [slide]);
  const [startedClips, setStartedClips] = useState<ReadonlySet<string>>(() => new Set());
  const onStartClip = useCallback((key: string) => setStartedClips((keys) => new Set(keys).add(key)), []);
  const options = useMemo<RenderOptions>(() => ({ mode: capture ? 'thumb' : 'present', resolveSrc, builds, startedClips, onStartClip }), [capture, builds, startedClips, onStartClip]);
  return (
    <div className="absolute left-1/2 top-1/2 overflow-hidden" style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale, translate: '-50% -50%' }}>
      <div className="origin-top-left" style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, transform: `scale(${scale})` }}>
        <SlideView slide={slide} options={options} />
      </div>
    </div>
  );
}

/** A slide while the view steps through it: each step comes in as in a show, and the ones that follow by themselves do. */
function SteppedSlide({ slide, scale, done }: { slide: Slide; scale: number; done: number }): ReactNode {
  const { animate, seen } = useInlineView(useShallow((s) => ({ animate: s.animate, seen: s.seen })));
  const steps = useMemo(() => buildSteps(slide), [slide]);
  const [startedClips, setStartedClips] = useState<ReadonlySet<string>>(() => new Set());
  const onStartClip = useCallback((key: string) => setStartedClips((keys) => new Set(keys).add(key)), []);
  const presenting = useView((s) => s.presenting !== null);
  useEffect(() => {
    if (presenting || !steps[done]?.auto) return;
    const timer = setTimeout(() => useInlineView.getState().step({ id: slide.id, done: done + 1 }, 1), done === 0 ? 0 : (steps[done - 1]?.ms ?? BUILD_MS));
    return () => clearTimeout(timer);
  }, [presenting, steps, slide.id, done]);
  return <ShowSlide slide={slide} done={done} animate={animate} seen={seen} motion scale={scale} startedClips={startedClips} onStartClip={onStartClip} />;
}

/** A step rests this long in the view before it is said, ms; longer when the next one comes by itself. */
const REST_MS = 500;
const REST_BEFORE_AUTO_MS = 700;

/** What the view says to a screen reader: which slide is on, and in a card what each step brings in. */
function useSpoken(slide: Slide | undefined, index: number, count: number): string {
  // Filled after mounting: a live region that already holds its text when it appears is not read out.
  const [spoken, setSpoken] = useState('');
  const { announcement } = pagerText(index, count, slide ? viewedTitle(slide.id) : undefined);
  const played = useInlineView((s) => s.done);
  const presenting = useView((s) => s.presenting !== null);
  const rest = slide && played !== null && buildSteps(slide)[played]?.auto ? REST_BEFORE_AUTO_MS : REST_MS;
  const last = useRef<Spoken | null>(null);
  const say = useEffectEvent(() => {
    if (!slide) return;
    const steps = buildSteps(slide);
    const done = played ?? steps.length;
    setSpoken(stepWords(slide, steps, done, { index, count }, last.current));
    last.current = { id: slide.id, done, blank: false };
  });
  useEffect(() => {
    if (!inCard) setSpoken(announcement);
  }, [announcement]);
  useEffect(() => {
    if (!inCard || presenting) return;
    const timer = setTimeout(() => say(), rest);
    return () => clearTimeout(timer);
  }, [slide?.id, played, index, count, presenting, rest]);
  return spoken;
}

function Pager({ index, count, slide, over }: { index: number; count: number; slide: Slide | undefined; over: boolean }): ReactNode {
  const { counter } = pagerText(index, count, undefined);
  const spoken = useSpoken(slide, index, count);
  const { back, on } = useDeck(useShallow(() => viewedTurns()));

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || useView.getState().presenting) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const direction = pagerStep(event, takesTyping(target), inCard);
      if (direction === 0) return;
      // At its end a card leaves the key to the page around it.
      if (turnView(direction) || !inCard) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const turn = (direction: 1 | -1, can: boolean) => ({
    noTooltip: true,
    className: cn('!size-10', inCard && !can && 'opacity-40'),
    // A card's steps end under the finger: a button that goes dead there would drop the focus.
    ...(inCard ? { 'aria-disabled': !can || undefined } : { disabled: !can }),
    onClick: () => void turnView(direction),
  });
  return (
    <nav
      data-slide-pager=""
      aria-label={uiText('Slide navigation')}
      className={cn(
        'flex shrink-0 items-center justify-center gap-2 bg-chrome text-chrome-fg',
        over ? 'absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full border border-chrome-sep px-1 shadow-md' : 'h-12 border-t border-chrome-sep',
      )}
    >
      <IconButton label={inCard ? uiText('Previous') : uiText('Previous slide')} aria-keyshortcuts={inCard ? 'ArrowLeft PageUp' : 'ArrowLeft'} icon={<ChevronLeft className="size-5" />} {...turn(-1, back)} />
      {count > 1 ? <span className="min-w-14 text-center text-xs tabular-nums text-chrome-muted">{counter}</span> : null}
      <IconButton label={inCard ? uiText('Next') : uiText('Next slide')} aria-keyshortcuts={inCard ? 'ArrowRight PageDown' : 'ArrowRight'} icon={<ChevronRight className="size-5" />} {...turn(1, on)} />
      {presentable() ? (
        <span data-slides-present-entry="" className="inline-flex">
          <IconButton label={uiText('Present')} noTooltip className="!size-10" icon={<Play className="size-4" />} onClick={presentView} />
        </span>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {spoken}
      </span>
    </nav>
  );
}

export function InlineView(): ReactNode {
  const status = useDeck((s) => s.status);
  const faces = useDeck((s) => s.index.faces);
  const slides = useDeck(useShallow(() => viewedSlides()));
  const current = useInlineView((s) => s.current);
  const done = useInlineView((s) => s.done);
  const walked = useInlineView((s) => s.walked);
  const pager = useDeck(() => pagerPlace(walked));
  const slide = useDeck((s) => (current ? s.slides[current]?.slide : undefined));
  const held = useDeck((s) => (current ? s.slides[current]?.held : undefined));
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const lastIndex = useRef(0);

  useEffect(() => {
    openInline();
    return watchViewer();
  }, []);

  useEffect(() => {
    if (status === 'ready') syncDeckFonts(faces, resolveSrc);
  }, [status, faces]);

  // Slides added, removed or skipped elsewhere: stay on this slide, or take the one now in its place.
  useEffect(() => {
    if (status !== 'ready') return;
    const next = slideAfterChange(slides, current, lastIndex.current);
    if (next !== current) useInlineView.getState().show(next);
    else if (current) lastIndex.current = slides.indexOf(current);
  }, [status, slides, current]);

  if (status === 'loading') return <OpeningView compact />;
  if (status === 'error') return <OpenFailed retry={openInline} land={() => box.current?.focus({ preventScroll: true })} />;
  if (slides.length === 0) {
    return (
      <div className="h-full bg-canvas">
        <EmptyState icon={<Presentation className="size-6" />} title={uiText('This presentation has no slides yet')}>
          <p>{uiText('Slides will show here once they are added.')}</p>
        </EmptyState>
      </div>
    );
  }

  const index = current ? Math.max(0, slides.indexOf(current)) : 0;
  const scale = size ? Math.min(size.w / SLIDE_WIDTH, size.h / SLIDE_HEIGHT) : 0;
  return (
    <CrashBoundary fallback={<CrashCard viewing />}>
      <div data-open-artifacts-inline-view="" className="relative flex h-full flex-col bg-stage">
        <div ref={box} tabIndex={-1} className="relative min-h-0 flex-1 overflow-hidden outline-none" data-open-artifacts-slide={current ?? undefined}>
          {!slide || scale === 0 ? null : done === null ? <ViewedSlide key={slide.id} slide={slide} scale={scale} /> : <SteppedSlide key={slide.id} slide={slide} scale={scale} done={done} />}
        </div>
        {held ? (
          <p role="note" className="flex shrink-0 items-center gap-1.5 border-t border-chrome-sep bg-chrome px-3 py-1.5 text-xs text-chrome-muted">
            <TriangleAlert className="size-3.5 shrink-0" />
            {uiText('This slide\'s file has errors, so it may not show as written:')} {held}
          </p>
        ) : null}
        {pager ? <Pager index={index} count={slides.length} slide={slide} over={pager === 'over'} /> : null}
        <Announcer />
      </div>
      {inCard ? <Presenter /> : null}
    </CrashBoundary>
  );
}
