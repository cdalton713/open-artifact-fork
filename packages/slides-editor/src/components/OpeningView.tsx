import { uiText } from '../i18n/locale.ts';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CrashBoundary, cn } from '@openartifactsai/ui';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from '@openartifactsai/slides-core';
import { useOpening } from '../services/opening.ts';
import { resolveSrc } from '../services/session.ts';
import { propertiesWanted, railWanted, useView } from '../state/view.ts';
import { breathing } from '../lib/breathing.ts';
import { sayWhileOpening } from '../lib/opening-voice.ts';
import { fitScale, stageSide } from '../lib/stage-fit.ts';
import { SlideView, useElementSize } from '../render/SlideView.tsx';
import { COLUMN_ROOM } from '../lib/rail-strip.ts';
import { withoutScenes } from '../lib/without-scenes.ts';
import { useDeck } from '../state/deck.ts';
import { propertiesWidth } from './properties/PropertiesPanel.tsx';
import { railThumbWidth } from './Rail.tsx';
import { slideCorner, useStageRoom } from './Stage.tsx';
import { useEdgeLinesShown } from './useEdgeLinesShown.ts';

const THUMBS = [0, 1, 2];

/** The deck while its files load: the parts of the editor where they will be, with the first slide in place as soon as it is read. */
export function OpeningView({ compact = false, show = false }: { compact?: boolean; show?: boolean }): ReactNode {
  const early = useOpening((s) => s.preview);
  const current = useView((s) => s.current);
  const read = useDeck((s) => (current ? s.slides[current]?.slide : undefined));
  const first = early ?? read;
  const preview = useMemo(() => (first ? withoutScenes(first) : null), [first]);
  return (
    <>
      <OpeningVoice />
      <div data-opening={preview ? 'preview' : 'loading'} role="group" aria-busy aria-label={uiText('Opening slides')} className={cn('h-full', show ? 'bg-black' : 'bg-stage')}>
        {show ? <ShowOpening slide={preview} /> : compact ? <FramedOpening slide={preview} /> : <EditorOpening slide={preview} />}
      </div>
    </>
  );
}

/** Beside the busy part, not in it, where a screen reader may hold its words back. */
function OpeningVoice(): ReactNode {
  const [words, setWords] = useState('');
  useEffect(() => sayWhileOpening(setWords), []);
  return (
    <p role="status" className="sr-only">
      {words}
    </p>
  );
}

function EditorOpening({ slide }: { slide: Slide | null }): ReactNode {
  const editing = useView((s) => s.mode === 'edit');
  const rail = useView(railWanted) && editing;
  const compact = useView((s) => s.compact);
  const bottomRail = useView((s) => s.compact || s.bottomRail);
  const properties = useView(propertiesWanted) && editing;
  const { top, bottom } = useStageRoom();
  const side = stageSide(useEdgeLinesShown(true));
  const stage = useRef<HTMLDivElement>(null);
  const size = useElementSize(stage);
  const scale = size && size.w > 0 && size.h > 0 ? fitScale(size, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT }, { top, bottom, side }) : 0;
  return (
    <div className="flex h-full" inert>
      {rail && !bottomRail ? <OpeningRail /> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <div ref={stage} className="absolute inset-0 grid place-items-center overflow-hidden" style={{ padding: `${top}px ${side}px ${bottom}px` }}>
            <OpeningSlide slide={slide} scale={scale} />
          </div>
          <OpeningBar className="absolute bottom-[29px] left-1/2 -translate-x-1/2" />
        </div>
        {rail && bottomRail ? <OpeningRail bottom /> : null}
      </div>
      {properties && !compact ? <div className="shrink-0 border-l border-chrome-sep bg-chrome" style={{ width: propertiesWidth() }} /> : null}
    </div>
  );
}

/** Framed by another page, the deck has no rail and no cards around the slide. */
function FramedOpening({ slide }: { slide: Slide | null }): ReactNode {
  const stage = useRef<HTMLDivElement>(null);
  const size = useElementSize(stage);
  const scale = size ? Math.max(0, Math.min(size.w / SLIDE_WIDTH, size.h / SLIDE_HEIGHT)) : 0;
  return (
    <div className="flex h-full flex-col items-center gap-4 px-4 py-5 sm:p-8" inert>
      <div ref={stage} className="grid min-h-0 w-full flex-1 place-items-center">
        <OpeningSlide slide={slide} scale={scale} />
      </div>
      <OpeningBar />
    </div>
  );
}

/** A deck that opens in the show: the slide waits on black, edge to edge. */
function ShowOpening({ slide }: { slide: Slide | null }): ReactNode {
  const stage = useRef<HTMLDivElement>(null);
  const size = useElementSize(stage);
  const scale = size ? Math.max(0, Math.min(size.w / SLIDE_WIDTH, size.h / SLIDE_HEIGHT)) : 0;
  return (
    <div ref={stage} className="grid h-full place-items-center overflow-hidden" inert>
      {slide && scale > 0 ? (
        <div className="overflow-hidden" style={{ width: scale * SLIDE_WIDTH, height: scale * SLIDE_HEIGHT }}>
          <CrashBoundary fallback={null}>
            <SlideAt slide={slide} scale={scale} />
          </CrashBoundary>
        </div>
      ) : null}
    </div>
  );
}

function SlideAt({ slide, scale }: { slide: Slide; scale: number }): ReactNode {
  return (
    <div className="origin-top-left" style={{ transform: `scale(${scale})`, width: SLIDE_WIDTH, height: SLIDE_HEIGHT }}>
      <SlideView slide={slide} options={{ mode: 'thumb', resolveSrc }} />
    </div>
  );
}

function OpeningSlide({ slide, scale }: { slide: Slide | null; scale: number }): ReactNode {
  if (scale <= 0) return null;
  const blank = <div className="oa-breathe h-full w-full bg-chrome" style={breathing()} />;
  return (
    <div data-opening-slide="" className="overflow-hidden shadow-slide" style={{ width: scale * SLIDE_WIDTH, height: scale * SLIDE_HEIGHT, borderRadius: slideCorner(scale) }}>
      {slide ? (
        <CrashBoundary fallback={blank}>
          <SlideAt slide={slide} scale={scale} />
        </CrashBoundary>
      ) : (
        blank
      )}
    </div>
  );
}

function OpeningBar({ className }: { className?: string }): ReactNode {
  return (
    <div className={cn('h-1.5 w-32 overflow-hidden rounded-full bg-chrome-hover', className)}>
      <div className="oa-breathe h-full w-2/3 rounded-full bg-chrome-muted" style={breathing()} />
    </div>
  );
}

/** The slide rail's place: its header and a few thumbnails at the remembered size. */
function OpeningRail({ bottom = false }: { bottom?: boolean }): ReactNode {
  const thumb = railThumbWidth(bottom, useView((s) => s.thumbWidth));
  const cell: CSSProperties = { width: thumb, aspectRatio: `${SLIDE_WIDTH} / ${SLIDE_HEIGHT}` };
  return (
    <div
      data-opening-rail={bottom ? 'bottom' : 'side'}
      className={cn('flex shrink-0 flex-col border-chrome-sep bg-chrome', bottom ? 'border-t pb-[env(safe-area-inset-bottom)]' : 'h-full border-r')}
      style={{ width: bottom ? undefined : thumb + COLUMN_ROOM }}
    >
      {bottom ? null : <div className="h-[41px] shrink-0 border-b border-chrome-sep" />}
      <div className={cn('flex min-h-0 items-end overflow-hidden py-2', bottom ? 'gap-8 pl-9 pr-4' : 'flex-1 flex-col px-3')}>
        {THUMBS.map((row) => (
          <div key={row} className={cn('mb-1 shrink-0 p-1', !bottom && 'mt-1')}>
            <div className="oa-breathe rounded-[4px] bg-chrome-hover" style={{ ...cell, ...breathing(row) }} />
          </div>
        ))}
      </div>
    </div>
  );
}
