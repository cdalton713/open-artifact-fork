import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject } from 'react';
import { TIMELINE_SETTINGS, playSeconds } from '@openartifactsai/motion-core';
import { announce } from '@openartifactsai/editor-kit';
import { Tooltip } from '@openartifactsai/ui';
import { pause, play, seekTo } from '../engine/actions.ts';
import { selectChapters, selectDuration, selectFps, selectParts, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import { formatPlaybackTime, spokenPosition } from '../transport/time-format.ts';
import { TimelineMarks } from '../comments/TimelineMarks.tsx';
import { useTimelineSeams, type LaneContext } from './lanes.ts';
import { SceneStrip } from './SceneStrip.tsx';
import { partSpans, scrubTime, spanAt, timeToX } from './timeline-math.ts';
import { useStill } from './use-still.ts';
import { HiddenMarks } from './HiddenMarks.tsx';
import { Ruler } from './Ruler.tsx';
import { CARD_NAME_PX, DRAG_SLOP, STRIP_MIN_PX, clampStripHeight, heightAfterKey, setStripHeight, stripDefault, stripMost, useLowStrip, useShownStripHeight, useWindowHeight } from './strip-height.ts';
import { useFilmStrip, useStripForm } from './strip-fit.ts';
import { useTimelineGestures } from './gestures.ts';
import { Overview } from './Overview.tsx';
import { keepView, pannedBy, revealed, useTimelineView, wheelZoom, zoomViewBy } from './view.ts';
import * as words from './words.ts';

const PREVIEW_WIDTH = 160;
/** The timeline's side padding (px-3, both sides): the strip is this much narrower than the timeline. */
const SIDE_PADDING = 24;

function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = (): void => setWidth(Math.max(0, element.clientWidth - SIDE_PADDING));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The window follows the playhead while the film plays, a window's width at a time. */
function useFollowPlayhead(total: number): void {
  useEffect(
    () =>
      usePlayback.subscribe((state, previous) => {
        if (!state.playing || state.time === previous.time) return;
        const { zoom, offset, set } = useTimelineView.getState();
        if (zoom <= 1) return;
        const view = keepView({ zoom, offset }, total);
        const next = revealed(view, total, state.time, state.time);
        if (next !== view) set(keepView({ zoom, offset: state.time }, total));
      }),
    [total],
  );
}

/** Pinch or Ctrl/Command and the wheel zoom about the pointer; a sideways turn, or Shift and the wheel, scrolls. */
function useWheel(element: RefObject<HTMLDivElement | null>, total: number): void {
  useEffect(() => {
    const target = element.current;
    if (target === null) return;
    const turn = (event: WheelEvent): void => {
      const { zoom, offset, set } = useTimelineView.getState();
      const view = keepView({ zoom, offset }, total);
      const rect = target.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const share = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
        set(zoomViewBy(view, total, wheelZoom(event.deltaY, event.ctrlKey && !event.metaKey), share));
        return;
      }
      const sideways = event.shiftKey ? event.deltaY : event.deltaX;
      if (view.zoom <= 1 || Math.abs(sideways) < Math.abs(event.shiftKey ? 0 : event.deltaY) || sideways === 0) return;
      event.preventDefault();
      set(pannedBy(view, total, (sideways / Math.max(1, rect.width)) * (total / view.zoom)));
    };
    target.addEventListener('wheel', turn, { passive: false });
    return () => target.removeEventListener('wheel', turn);
  }, [element, total]);
}

/**
 * The timeline's top edge in film mode: drag it, or use the arrow and page keys on it, to make the filmstrip taller;
 * Home and End go to the least and most, Enter back to the default.
 */
function HeightHandle(): ReactElement {
  const height = useShownStripHeight();
  const low = useLowStrip();
  const most = stripMost(useWindowHeight());
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = heightAfterKey(height, event.key, most);
    if (next === null) return;
    event.preventDefault();
    setStripHeight(next === 'default' ? null : next);
  };
  const grab = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, height, moved: false };
  };
  // A press only becomes a drag once the pointer has gone a few pixels, so a click on the edge changes nothing.
  const pull = (y: number): void => {
    const start = drag.current;
    if (start === null) return;
    const rise = start.y - y;
    if (start.moved || Math.abs(rise) >= DRAG_SLOP) {
      start.moved = true;
      setStripHeight(clampStripHeight(start.height + rise, most));
    }
  };
  const reset = (): void => {
    drag.current = null;
    setStripHeight(null);
    announce(words.scenesHigh(stripDefault(low) + CARD_NAME_PX));
  };
  return (
    <Tooltip label={words.HEIGHT_HANDLE_TIP} side="top">
    <div
      role="separator"
      tabIndex={0}
      aria-label={words.TIMELINE_HEIGHT}
      aria-orientation="horizontal"
      aria-valuemin={STRIP_MIN_PX}
      aria-valuemax={most}
      aria-valuenow={height}
      aria-valuetext={words.stripHeightText(height)}
      className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize touch-none outline-none focus-visible:bg-chrome-accent/40 hover:bg-chrome-line"
      data-timeline-height=""
      onKeyDown={keys}
      onPointerDown={(event) => {
        if (event.button === 0) grab(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pull(event.clientY);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={reset}
    />
    </Tooltip>
  );
}

/**
 * Under the player: the scrub track with chapters and comment marks, the scene strip, and the rows under it, all in
 * one window that zooms and scrolls together (see {@link LaneContext}).
 */
export function Timeline(): ReactElement | null {
  const total = useFilm(selectDuration);
  const fps = useFilm(selectFps);
  const parts = useFilm(selectParts);
  const lanes = useTimelineSeams((s) => s.lanes);
  const zoom = useTimelineView((s) => s.zoom);
  const offset = useTimelineView((s) => s.offset);
  const [ref, viewWidth] = useWidth();
  const windowRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const view = keepView({ zoom, offset }, total);
  const width = viewWidth * view.zoom;
  const spans = useMemo(() => partSpans(parts, total, width), [parts, total, width]);
  const context: LaneContext = useMemo(
    () => ({ total, width, spans, pxPerSecond: total > 0 ? width / total : 0, offset: view.offset, seen: total / view.zoom }),
    [total, width, spans, view.offset, view.zoom],
  );
  useFollowPlayhead(total);
  useWheel(windowRef, total);
  useTimelineGestures(windowRef, railRef, total);
  const filmStrip = useFilmStrip();
  const form = useStripForm((s) => s.form);
  const strip = TIMELINE_SETTINGS.strip && form !== 'plain';
  const shift = total > 0 ? (view.offset / total) * width : 0;
  return (
    <div ref={ref} role="group" aria-label={words.TIMELINE} className="relative flex shrink-0 flex-col px-3 pt-1 pb-3" data-video-timeline="">
      {filmStrip && TIMELINE_SETTINGS.cards !== 'names' ? <HeightHandle /> : null}
      {total > 0 && viewWidth > 0 ? <Overview total={total} /> : null}
      {total > 0 && viewWidth > 0 ? (
        <div ref={windowRef} className="overflow-clip" data-timeline-window="">
          <div className="relative flex flex-col gap-1.5" data-timeline-rows="" style={{ width: `${view.zoom * 100}%`, transform: `translateX(${-shift}px)` }}>
            {strip ? <Ruler total={total} width={width} /> : null}
            <ScrubTrack total={total} fps={fps} width={width} rail={railRef} />
            <div className="relative">
              <SceneStrip context={context} />
              <HiddenMarks context={context} />
            </div>
            {lanes.map((lane) => (
              <div key={lane.id} className="relative" style={{ height: lane.height }} data-timeline-lane={lane.id}>
                {lane.render(context)}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ScrubTrack({ total, fps, width, rail }: { total: number; fps: number; width: number; rail: RefObject<HTMLDivElement | null> }): ReactElement {
  const time = usePlayback((s) => s.time);
  const chapters = useFilm(selectChapters);
  const parts = useFilm(selectParts);
  const hover = useUi((s) => s.hoverTime);
  const scrubbing = useRef<{ resume: boolean } | null>(null);
  const track = rail;
  const timeAt = (event: ReactPointerEvent): number => {
    const rect = track.current?.getBoundingClientRect();
    return rect === undefined ? 0 : scrubTime(event.clientX - rect.left, total, rect.width, fps);
  };
  const down = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubbing.current = { resume: usePlayback.getState().playing };
    pause();
    seekTo(timeAt(event));
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const t = timeAt(event);
    useUi.setState({ hoverTime: playSeconds(t) });
    if (scrubbing.current !== null) seekTo(t);
  };
  const up = (): void => {
    const resume = scrubbing.current?.resume ?? false;
    scrubbing.current = null;
    if (resume) play();
  };
  const spans = partSpans(parts, total, width);
  const chapter = spanAt(spans, time)?.label ?? chapterAt(chapters, time);
  const paged = chapters.length > 0 ? 'chapter' : parts.length > 1 ? 'scene' : null;
  return (
    <div className="relative pt-1">
      {paged !== null ? (
        <span id="video-page-keys" hidden>
          {words.pageKeysHint(paged)}
        </span>
      ) : null}
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label={words.PLAYHEAD}
        aria-valuemin={0}
        aria-valuemax={Math.floor(total)}
        aria-valuenow={Math.floor(time)}
        aria-valuetext={spokenPosition(time, total, chapter)}
        aria-describedby={paged !== null ? 'video-page-keys' : undefined}
        className="relative h-5 cursor-pointer touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-chrome-accent"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => useUi.setState({ hoverTime: null })}
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-[var(--vid-track)]">
          <div className="h-full rounded-full bg-[var(--vid-played)]" style={{ width: `${(Math.min(time, total) / total) * 100}%` }} />
        </div>
        {chapters.map((mark) => (
          <span
            key={`${mark.t}:${mark.label}`}
            title={mark.label}
            className="absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-chrome-muted"
            style={{ left: `${(mark.t / total) * 100}%` }}
          />
        ))}
        <TimelineMarks total={total} />
        <span
          aria-hidden="true"
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--vid-played)] shadow"
          style={{ left: `${(Math.min(time, total) / total) * 100}%` }}
        />
      </div>
      {hover !== null && scrubbing.current === null ? <HoverPreview t={hover} total={total} width={width} /> : null}
    </div>
  );
}

function chapterAt(chapters: readonly { t: number; label: string }[], time: number): string | null {
  let label: string | null = null;
  for (const mark of chapters) if (mark.t <= time + 1e-6) label = mark.label;
  return label;
}

/** A still and the time under the pointer, above the track. */
function HoverPreview({ t, total, width }: { t: number; total: number; width: number }): ReactElement {
  const filmWidth = useFilm((s) => s.meta?.width ?? 1920);
  const filmHeight = useFilm((s) => s.meta?.height ?? 1080);
  const url = useStill(t, PREVIEW_WIDTH);
  const height = Math.round((PREVIEW_WIDTH * filmHeight) / Math.max(1, filmWidth));
  const left = Math.min(Math.max(0, timeToX(t, total, width) - PREVIEW_WIDTH / 2), Math.max(0, width - PREVIEW_WIDTH));
  return (
    <div aria-hidden="true" className="pointer-events-none absolute bottom-full z-10 mb-1 flex flex-col items-center gap-1" style={{ left, width: PREVIEW_WIDTH }}>
      <div className="overflow-hidden rounded-md border border-chrome-line bg-[var(--vid-track)] shadow-chrome" style={{ width: PREVIEW_WIDTH, height }}>
        {url === null ? null : <img src={url} alt="" className="block h-full w-full" />}
      </div>
      <span className="rounded bg-chrome px-1.5 py-0.5 text-[11px] tabular-nums shadow-chrome">{formatPlaybackTime(t)}</span>
    </div>
  );
}
