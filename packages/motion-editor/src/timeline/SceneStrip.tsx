import { memo, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react';
import { cn } from '@openartifactsai/ui';
import { TIMELINE_SETTINGS } from '@openartifactsai/motion-core';
import type { SceneState } from '@openartifactsai/motion-stage';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useWorking } from '../stores/working.ts';
import { coverTimes, stillFitsFilm } from '../engine/still-revisions.ts';
import { useTimelineSeams, type LaneContext } from './lanes.ts';
import { useCardsEndingOnMark } from './HiddenMarks.tsx';
import { Folds, useFoldRoom } from '../recut/Folds.tsx';
import { SceneMenu } from './SceneMenu.tsx';
import { cancelSceneDrag, draggableScene, sceneDragHandlers, useSceneDrag } from './SceneDrag.ts';
import { spanAt, startsAfterMove, thumbnailTimes, type PartSpan } from './timeline-math.ts';
import { CARD_NAME_PX, useShownStripHeight } from './strip-height.ts';
import { useFilmStrip } from './strip-fit.ts';
import { setFocusedSceneCard, useSceneStripFocus } from './scene-focus.ts';
import { lengthSuffix, makingSceneIndex, nameRoom, plateLeft, sceneCardLabel, sceneStatusText, showsSceneName } from './scene-names.ts';
import { isBlankStill, useCardRevision, useCoverStill, useStill } from './use-still.ts';
import * as words from './words.ts';

export const STRIP_HEIGHT = 56;
const THUMB_HEIGHT = 36;
const NAME_LINE = CARD_NAME_PX;
/** A card shows its menu once it is this wide; with a hidden scene's button on its end, once it is `MENU_BY_MARK_PX` wide. */
const MENU_PX = 48;
const MENU_BY_MARK_PX = 72;

/**
 * How tall the cards' pictures are: in film mode (the filmstrip with the floating tools) the timeline's height handle
 * sets it; otherwise the cards keep their small size. With `cards: 'names'` a card shows only its name line.
 */
function usePictureHeight(filmMode: boolean): number {
  const strip = useShownStripHeight();
  if (TIMELINE_SETTINGS.cards === 'names') return 0;
  return filmMode ? strip : THUMB_HEIGHT;
}

export { focusedSceneCard, useSceneStripFocus, type FocusedSceneCard } from './scene-focus.ts';

/**
 * The scene cards along the timeline: a still or two, the name, the length, and the scene's menu. Each card is a
 * tab stop (`[data-scene-button]`); Enter opens its menu. Stills are drawn only for the part of the strip in view and
 * a screen's width either side of it.
 */
export function SceneStrip({ context }: { context: LaneContext }): ReactElement | null {
  const reports = useFilm((s) => s.meta?.scenes ?? null);
  const filmWidth = useFilm((s) => s.meta?.width ?? 1920);
  const filmHeight = useFilm((s) => s.meta?.height ?? 1080);
  const sceneEdge = useTimelineSeams((s) => s.sceneEdge);
  const sceneEnds = useTimelineSeams((s) => s.sceneEnds);
  const filmMode = useFilmStrip();
  const pictures = usePictureHeight(filmMode);
  const parts = useFilm((s) => s.clock?.parts ?? null);
  const working = useWorking((s) => s.activity === 'working');
  const agent = useWorking((s) => s.name);
  const picked = usePlayback((s) => spanAt(context.spans, s.time)?.index ?? -1);
  const writable = useWorking((s) => s.readOnlyReason === null);
  const drag = useSceneDrag((s) => s.drag);
  const markedEnds = useCardsEndingOnMark(context.spans);
  const foldRoom = useFoldRoom();
  useEffect(() => {
    if (drag === null) return;
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancelSceneDrag();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [drag]);
  if (context.spans.length === 0) return null;
  const states = context.spans.map((span) => (span.key === null ? null : (reports?.find((report) => report.id === span.key)?.state ?? null)));
  const making = makingSceneIndex(states, working);
  const seen = { from: context.offset * context.pxPerSecond, to: (context.offset + context.seen) * context.pxPerSecond };
  const near = { from: context.offset - context.seen, to: context.offset + 2 * context.seen };
  const moving = drag?.moving === true && context.spans[drag.from]?.key === drag.key ? drag : null;
  const starts = moving === null ? null : startsAfterMove(context.spans, moving.from, moving.to);
  const lineAt = moving === null || starts === null || moving.ownRow ? null : (starts[moving.from] ?? null);
  const ownRowCard = moving?.ownRow === true ? context.spans[moving.from] : undefined;
  // In film mode each still is `stripPx` wide (the stills fill the card between them); otherwise it keeps the film's shape.
  const thumbWidth = filmMode ? TIMELINE_SETTINGS.stripPx : Math.max(1, Math.round((Math.max(1, pictures) * filmWidth) / Math.max(1, filmHeight)));
  return (
    <div role="list" aria-label={words.SCENES} className="relative" style={{ height: filmMode || pictures === 0 ? pictures + NAME_LINE : STRIP_HEIGHT, marginTop: foldRoom }}>
      {context.spans.map((span) => {
        const state = states[span.index] ?? null;
        const lifted = moving?.from === span.index;
        const shift = starts === null ? 0 : lifted ? (moving?.dx ?? 0) : ((starts[span.index] ?? span.start) - span.start) * context.pxPerSecond;
        const drags = draggableScene(span, writable);
        return (
          <div
            key={`${span.index}:${span.key ?? ''}`}
            role="listitem"
            className={cn(
              'absolute top-0 bottom-0 px-px',
              drags && (lifted ? 'z-20 cursor-grabbing' : 'cursor-grab'),
              starts !== null && !lifted && 'transition-transform duration-150',
            )}
            style={{
              left: span.left,
              width: span.width,
              ...(starts === null ? {} : { transform: lifted ? `translate(${shift}px, -4px)` : `translateX(${shift}px)` }),
            }}
            data-scene-drag={drags ? (span.key ?? undefined) : undefined}
            data-lifted={lifted || undefined}
            {...(drags ? sceneDragHandlers(span, context) : {})}
          >
            {lifted ? <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 rounded-md shadow-lg ring-2 ring-chrome-accent" /> : null}
            <SceneCard
              span={span}
              before={context.spans[span.index - 1]?.key ?? null}
              count={context.spans.length}
              state={state}
              thumbWidth={thumbWidth}
              pictures={pictures}
              fill={filmMode}
              menuFrom={markedEnds.has(span.index) ? MENU_BY_MARK_PX : MENU_PX}
              picked={picked === span.index}
              making={making === span.index}
              agent={agent}
              byHand={parts?.[span.index]?.retimed === true}
              lifted={lifted}
              nearFrom={near.from}
              nearTo={near.to}
              seenFrom={seen.from}
              seenTo={seen.to}
            />
            {sceneEnds !== null ? sceneEnds(span, context, sceneEdge?.(span, context) ?? null) : (sceneEdge?.(span, context) ?? null)}
          </div>
        );
      })}
      <Folds context={context} />
      {ownRowCard !== undefined ? (
        <span
          aria-hidden="true"
          data-own-row-tip=""
          className="pointer-events-none absolute top-full z-30 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-chrome-fg/90 px-1.5 py-0.5 text-xs text-chrome-bg"
          style={{ left: ownRowCard.left + ownRowCard.width / 2 + (moving?.dx ?? 0) }}
        >
          {words.OWN_ROW}
        </span>
      ) : null}
      {lineAt !== null ? (
        <span aria-hidden="true" data-move-line="" className="pointer-events-none absolute -top-1 -bottom-1 z-30 -ml-px w-0.5 rounded-full bg-chrome-accent" style={{ left: lineAt * context.pxPerSecond }} />
      ) : null}
    </div>
  );
}

const SceneCard = memo(function SceneCard({
  span,
  before,
  count,
  state,
  thumbWidth,
  pictures,
  fill,
  menuFrom,
  picked,
  making,
  agent,
  byHand,
  lifted,
  nearFrom,
  nearTo,
  seenFrom,
  seenTo,
}: {
  span: PartSpan;
  /** The scene before it, whose transition can draw into this one. */
  before: string | null;
  count: number;
  state: SceneState | null;
  thumbWidth: number;
  pictures: number;
  fill: boolean;
  /** The card's width from which its menu shows. */
  menuFrom: number;
  /** The playhead is in this scene. */
  picked: boolean;
  /** The agent is making this scene. */
  making: boolean;
  agent: string;
  /** Its length was set by hand. */
  byHand: boolean;
  lifted: boolean;
  /** Stills are drawn for moments from `nearFrom` to `nearTo` (seconds). */
  nearFrom: number;
  nearTo: number;
  /** The part of the strip in view, in strip pixels. */
  seenFrom: number;
  seenTo: number;
}): ReactElement {
  const missing = state === 'todo' || state === 'failed';
  const menu = span.width > menuFrom;
  const name = sceneNameOf(span);
  const named = showsSceneName({ picked, making, still: pictures > 0 && !missing, room: nameRoom(span.width, menu) });
  const [menuOpen, setMenuOpen] = useState(false);
  const [plate, setPlate] = useState(false);
  const nameRef = useRef<HTMLSpanElement | null>(null);
  const nameCut = (): boolean => !named || (nameRef.current !== null && nameRef.current.scrollWidth > nameRef.current.clientWidth + 0.5);
  useEffect(() => {
    if (!plate) return;
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setPlate(false);
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]') == null) event.preventDefault();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [plate]);
  useEffect(() => {
    if (lifted) setPlate(false);
  }, [lifted]);
  const focused = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    setFocusedSceneCard({ index: span.index, key: span.key });
    if (event.currentTarget.matches(':focus-visible') && nameCut()) setPlate(true);
  };
  const blurred = (event: FocusEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (useSceneStripFocus.getState().card?.index === span.index) setFocusedSceneCard(null);
    setPlate(false);
  };
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.key === 'Enter' || event.key === ' ') && menu) {
      event.preventDefault();
      setPlate(false);
      setMenuOpen(true);
    }
  };
  return (
    <>
      <div
        className="flex h-full flex-col overflow-hidden rounded-md border border-chrome-line bg-chrome outline-none focus-visible:ring-2 focus-visible:ring-chrome-accent"
        data-scene-state={state ?? undefined}
        data-scene-button={span.index}
        role="button"
        tabIndex={0}
        aria-haspopup={menu ? 'menu' : undefined}
        aria-label={sceneCardLabel({ label: span.label, index: span.index, count, seconds: span.dur, byHand })}
        aria-description={sceneStatusText(state, making, agent) ?? undefined}
        onFocus={focused}
        onBlur={blurred}
        onKeyDown={keys}
        onPointerEnter={() => {
          if (!lifted && nameCut()) setPlate(true);
        }}
        onPointerLeave={(event) => {
          if (!event.currentTarget.matches(':focus-visible')) setPlate(false);
        }}
      >
        {pictures > 0 ? (
          <div className="flex shrink-0 overflow-hidden bg-[var(--vid-track)]" style={{ height: pictures }} data-filmstrip="">
            {missing ? <MissingScene state={state} /> : <Stills span={span} before={before} thumbWidth={thumbWidth} fill={fill} nearFrom={nearFrom} nearTo={nearTo} />}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-1 px-1.5 text-[11px] leading-none">
          {named ? (
            <span className="flex min-w-0 items-center" data-scene-name="">
              <span ref={nameRef} className="min-w-0 truncate">
                {name}
              </span>
              <span className={cn('shrink-0 tabular-nums', byHand ? 'text-chrome-accent italic' : 'text-chrome-muted')} data-length-by-hand={byHand || undefined}>
                {lengthSuffix(span.dur)}
              </span>
            </span>
          ) : null}
          <span className="flex-1" />
          {menu ? <SceneMenu span={span} count={count} open={menuOpen} onOpenChange={setMenuOpen} /> : null}
        </div>
      </div>
      {plate ? <NamePlate span={span} byHand={byHand} seenFrom={seenFrom} seenTo={seenTo} /> : null}
    </>
  );
});

const sceneNameOf = (span: PartSpan): string => words.sceneName(span.label, span.index);

/** A card's name and length over it, for a card too narrow to show them; kept within the part of the strip in view. */
function NamePlate({ span, byHand, seenFrom, seenTo }: { span: PartSpan; byHand: boolean; seenFrom: number; seenTo: number }): ReactElement {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    setWidth(ref.current?.offsetWidth ?? 0);
  }, [span.label, span.dur]);
  const left = plateLeft({ left: span.left, width: span.width }, width, { from: seenFrom, to: seenTo }) - span.left;
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-scene-plate=""
      className={cn('pointer-events-none absolute bottom-full z-30 mb-1 whitespace-nowrap rounded-md bg-chrome px-1.5 py-0.5 text-[11px] shadow-chrome', width === 0 && 'invisible')}
      style={{ left }}
    >
      {words.sceneName(span.label, span.index)}
      <span className={byHand ? 'text-chrome-accent italic' : 'text-chrome-muted'}>{lengthSuffix(span.dur)}</span>
    </span>
  );
}

function MissingScene({ state }: { state: SceneState | null }): ReactElement {
  const working = useWorking((s) => s.activity === 'working');
  const text = state === 'failed' ? words.FAILED : working ? words.MAKING : words.NOT_MADE_YET;
  return <span className="m-auto truncate px-1 text-[11px] text-chrome-muted">{text}</span>;
}

/**
 * The card's stills; in film mode (`fill`) they share the card's whole width, with no gap at the end. Only moments
 * between `nearFrom` and `nearTo` are drawn. A still that is one flat colour gives way to the card's cover: the first
 * moment of the scene, middle first, that is not.
 */
function Stills({ span, before, thumbWidth, fill, nearFrom, nearTo }: { span: PartSpan; before: string | null; thumbWidth: number; fill: boolean; nearFrom: number; nearTo: number }): ReactElement {
  const times = thumbnailTimes(span, thumbWidth);
  const revision = useCardRevision({ key: span.key, before, start: span.start, dur: span.dur });
  const [blank, setBlank] = useState(false);
  const cover = useCoverStill(coverTimes(span), thumbWidth, revision, blank);
  useEffect(() => setBlank(false), [revision]);
  return (
    <>
      {times.map((t) => (
        <Still key={t} t={t >= nearFrom && t <= nearTo ? t : null} width={thumbWidth} fill={fill} revision={revision} cover={cover} onBlank={() => setBlank(true)} />
      ))}
    </>
  );
}

function Still({ t, width, fill, revision, cover, onBlank }: { t: number | null; width: number; fill: boolean; revision: string | undefined; cover: string | null; onBlank: () => void }): ReactElement {
  const own = useStill(t, width, revision);
  const filmWidth = useFilm((s) => s.meta?.width ?? 1920);
  const filmHeight = useFilm((s) => s.meta?.height ?? 1080);
  const [misfit, setMisfit] = useState<string | null>(null);
  const blank = isBlankStill(own);
  useEffect(() => {
    if (blank) onBlank();
  }, [blank, onBlank]);
  const url = blank ? cover : own;
  return (
    <span className={fill ? 'block h-full min-w-0 flex-1' : 'block h-full shrink-0'} style={fill ? undefined : { width }} data-still={url === null ? undefined : blank ? 'cover' : 'picture'}>
      {url === null || misfit === url ? null : (
        <img
          src={url}
          alt=""
          draggable={false}
          className="block h-full w-full object-cover"
          onLoad={(event) => {
            const image = event.currentTarget;
            const sized = image.naturalWidth > 0 && image.naturalHeight > 0;
            if (sized && !stillFitsFilm(image.naturalWidth, image.naturalHeight, filmWidth, filmHeight)) setMisfit(url);
          }}
        />
      )}
    </span>
  );
}
