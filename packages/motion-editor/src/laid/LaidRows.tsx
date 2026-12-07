/**
 * The rows of the timeline for what is laid over the film: what is in front of the titles, what is behind them, what
 * lost its scene, the sounds, and the clips' own sound. A bar is pressed to pick it, dragged to move it, and its edges
 * dragged to start later or end sooner. On a picked bar Left and Right move it (Shift: by a second), with Alt they
 * change its length and with Alt and Shift its start; Up and Down draw it over or under the others; Delete deletes it.
 * Presses close together are one undo step.
 */

import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { AudioLines, Undo2 } from 'lucide-react';
import { cn } from '@openartifactsai/ui';
import {
  laidItemsOffTimeline,
  laidSpan,
  laidVideosLeftOut,
  placeLaidAt,
  removeLaidItem,
  reorderLaidBy,
  upsertLaidItem,
  type LaidItem,
  type LaidLayer,
  type LaidPart,
} from '@openartifactsai/motion-core';
import { useComments } from '../comments/comments.ts';
import { pause, seekTo } from '../engine/actions.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useWorking } from '../stores/working.ts';
import type { LaneContext } from '../timeline/lanes.ts';
import {
  LAID_KEY_COMMIT_MS,
  WAVE_BAR_PX,
  barKeyOf,
  clipSoundRow,
  coverCrop,
  draggedItem,
  keyedItem,
  keyedOrder,
  laidInkValue,
  laidTiles,
  rowTracks,
  soundOutOfStep,
  waveBarCount,
  waveBars,
  wavePath,
  type BarKeyWhat,
  type ClipSoundRowItem,
  type Grip,
} from './model.ts';
import { canRestore, detachDragged, detachSound, restoreSound, useClipSound } from './sound.ts';
import { changeItem, changeLaid, laidNow, laidParts, previewItem, previewLaid, selectLaid, useLaidInks, useLaidParts, useLaidRecord, useLaidUi } from './state.ts';
import { tileFrame, tileRatio } from './tiles.ts';
import { useWave } from './waves.ts';
import * as words from './words.ts';

/** The height of one track of a row: a row has as many tracks as bars playing at once. */
export const PICTURE_TRACK_HEIGHT = 18;
export const SOUND_TRACK_HEIGHT = 26;
/** The height of the row of one item that lost its scene. */
export const LOST_ROW_HEIGHT = 24;
const EDGE_PX = 6;
const DRAG_START_PX = 3;

const spanStyle = (start: number, end: number, total: number): { left: string; width: string } => {
  const across = Math.max(0.001, total);
  return { left: `${(start / across) * 100}%`, width: `max(4px, calc(${((end - start) / across) * 100}% - 2px))` };
};

const nameOf = (item: LaidItem): string => item.name ?? words.KIND_NAMES[item.kind];

function useLocked(): boolean {
  const readOnly = useWorking((s) => s.readOnlyReason !== null);
  const atWork = useWorking((s) => s.activity === 'working');
  const commenting = useComments((s) => s.on);
  return readOnly || atWork || commenting;
}

const focusBar = (id: string): void => {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-laid-id="${id}"]`)?.focus({ preventScroll: true }));
};

function pressBar(event: ReactPointerEvent<HTMLElement>, item: LaidItem, parts: readonly LaidPart[], context: LaneContext, locked: boolean): void {
  if (event.button !== 0) return;
  event.stopPropagation();
  commitHeld();
  selectLaid(item.id);
  const span = laidSpan(item, parts);
  if (span !== null) {
    const t = usePlayback.getState().time;
    if (t < span.start || t >= span.end) seekTo(span.start);
  }
  if (locked) return;
  const target = event.currentTarget;
  const rect = target.getBoundingClientRect();
  const fromLeft = event.clientX - rect.left;
  const grip: Grip = rect.width > EDGE_PX * 3 && fromLeft < EDGE_PX ? 'start' : rect.width > EDGE_PX * 3 && rect.right - event.clientX < EDGE_PX ? 'end' : 'move';
  target.setPointerCapture(event.pointerId);
  const x0 = event.clientX;
  const perSecond = Math.max(0.001, context.pxPerSecond);
  let moved = false;
  const at = (e: PointerEvent): number => (e.clientX - x0) / perSecond;
  const onMove = (e: PointerEvent): void => {
    if (!moved && Math.abs(e.clientX - x0) < DRAG_START_PX) return;
    if (!moved) pause();
    moved = true;
    const seconds = at(e);
    previewItem(item.id, (now) => draggedItem(now, parts, grip, seconds));
  };
  const stop = (e: PointerEvent): void => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', stop);
    target.removeEventListener('pointercancel', stop);
    if (!moved) return;
    if (e.type !== 'pointerup') return previewLaid(null);
    const seconds = at(e);
    const next = draggedItem(item, parts, grip, seconds);
    const span = laidSpan(next, parts);
    const said = span === null ? undefined : grip === 'move' ? words.startsAt(span.start) : words.span(nameOf(item), span.start, span.end);
    changeItem(item.id, grip === 'move' ? words.MOVE_LAID : words.TRIM_LAID, (now) => draggedItem(now, parts, grip, seconds), said);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', stop);
  target.addEventListener('pointercancel', stop);
}

/** A run of arrow presses on one bar, shown and not yet written. */
interface Held {
  id: string;
  what: BarKeyWhat;
  /** The item as the time keys left it. */
  item: LaidItem;
  /** Places moved by Up and Down. */
  by: number;
  timer: ReturnType<typeof setTimeout>;
}

let held: Held | null = null;

/** Writes the run of arrow presses on show, as one undo step. */
function commitHeld(): void {
  const now = held;
  held = null;
  if (now === null) return;
  clearTimeout(now.timer);
  const parts = laidParts();
  if (now.what === 'order') {
    changeLaid(words.ORDER_LAID, (record) => reorderLaidBy(record, parts, now.id, now.by));
    return;
  }
  const span = laidSpan(now.item, parts);
  const said = span === null ? undefined : now.what === 'move' ? words.startsAt(span.start) : words.span(nameOf(now.item), span.start, span.end);
  changeItem(now.id, now.what === 'move' ? words.MOVE_LAID : words.TRIM_LAID, () => now.item, said);
}

function barKeys(event: ReactKeyboardEvent<HTMLElement>, item: LaidItem, parts: readonly LaidPart[], locked: boolean): void {
  if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    commitHeld();
    selectLaid(null);
    return;
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    event.stopPropagation();
    if (locked) return;
    commitHeld();
    if (changeLaid(words.DELETE_LAID, (record) => removeLaidItem(record, item.id), words.deleted(item)) !== null) selectLaid(null);
    return;
  }
  const key = barKeyOf(event);
  if (key === null) return;
  event.preventDefault();
  event.stopPropagation();
  if (locked) return;
  selectLaid(item.id);
  if (held !== null && (held.id !== item.id || (held.what === 'order') !== (key.what === 'order'))) commitHeld();
  const base = held;
  if (base !== null) clearTimeout(base.timer);
  const record = laidNow();
  const now = record.items.find((entry) => entry.id === item.id) ?? item;
  let next: Omit<Held, 'timer'>;
  if (key.what === 'order') {
    const by = keyedOrder(record, parts, now, (base?.by ?? 0) + key.step);
    next = { id: item.id, what: 'order', item: now, by };
    previewLaid(reorderLaidBy(record, parts, item.id, by));
  } else {
    const changed = keyedItem(base?.item ?? now, parts, key.what, key.step);
    // Moved and trimmed in one run, it is called a move.
    next = { id: item.id, what: base !== null && base.what !== key.what ? 'move' : key.what, item: changed, by: 0 };
    previewItem(item.id, () => changed);
  }
  held = { ...next, timer: setTimeout(commitHeld, LAID_KEY_COMMIT_MS) };
}

const Wave = memo(function Wave({ asset, from, dur, px, level }: { asset: string | undefined; from: number; dur: number; px: number; level: number }): ReactElement | null {
  const wave = useWave(asset);
  const count = waveBarCount(px);
  const path = useMemo(() => (wave === null || count === 0 ? '' : wavePath(waveBars(wave, from, dur, count, level))), [wave, from, dur, count, level]);
  if (path === '') return null;
  return (
    <svg aria-hidden="true" data-laid-wave="" viewBox={`0 0 ${count * WAVE_BAR_PX} 1`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full opacity-70">
      <path d={path} fill="currentColor" />
    </svg>
  );
});

/** One frame of a video bar, drawn once it is read; frames are not read while the film plays or a bar is dragged. */
function Tile({ asset, second, width, height, read }: { asset: string; second: number; width: number; height: number; read: boolean }): ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!read) return;
    let live = true;
    void tileFrame(asset, second).then((frame) => {
      const target = canvas.current;
      const context = target?.getContext('2d');
      if (!live || frame === null || target === null || context === null || context === undefined) return;
      // Drawn at the screen's pixel density, so the frame stays sharp on fine screens.
      const dense = (css: number): number => Math.max(1, Math.round(css * Math.max(1, window.devicePixelRatio)));
      const w = dense(width);
      const h = dense(height);
      if (target.width !== w) target.width = w;
      if (target.height !== h) target.height = h;
      const { sx, sy, sw, sh } = coverCrop(frame.width, frame.height, w, h);
      context.drawImage(frame, sx, sy, sw, sh, 0, 0, w, h);
    });
    return () => {
      live = false;
    };
  }, [asset, second, width, height, read]);
  return <canvas ref={canvas} aria-hidden="true" className="h-full shrink-0" style={{ width }} />;
}

const VideoTiles = memo(function VideoTiles({ asset, from, dur, px, height }: { asset: string; from: number; dur: number; px: number; height: number }): ReactElement | null {
  const playing = usePlayback((s) => s.playing);
  const dragging = useLaidUi((s) => s.draft !== null);
  const [ratio, setRatio] = useState<number | null>(() => tileRatio(asset));
  useEffect(() => {
    if (ratio !== null) return;
    let live = true;
    void tileFrame(asset, from).then(() => live && setRatio(tileRatio(asset)));
    return () => {
      live = false;
    };
  }, [asset, from, ratio]);
  const tiles = laidTiles(px, height, ratio ?? Number.NaN, from, dur);
  if (tiles.length === 0) return null;
  return (
    <div aria-hidden="true" data-laid-tiles="" className="pointer-events-none absolute inset-0 flex overflow-hidden opacity-60">
      {tiles.map((tile) => (
        <Tile key={tile.left} asset={asset} second={tile.second} width={tile.width} height={height} read={!playing && !dragging} />
      ))}
    </div>
  );
});

function Bar({
  item,
  parts,
  context,
  locked,
  track = 0,
  tracks = 1,
  height,
  leftOut = false,
  ink,
  children,
}: {
  item: LaidItem;
  parts: readonly LaidPart[];
  context: LaneContext;
  locked: boolean;
  track?: number;
  tracks?: number;
  height: number;
  leftOut?: boolean;
  ink?: string;
  children?: ReactElement | null;
}): ReactElement | null {
  const selected = useLaidUi((s) => s.selected === item.id);
  const time = usePlayback((s) => s.time);
  const clockParts = useFilm((s) => s.clock?.parts ?? null);
  const driftId = useId();
  const drift = clockParts !== null && soundOutOfStep(item, clockParts);
  const span = laidSpan(item, parts);
  if (span === null) return null;
  const name = nameOf(item);
  const playing = time >= span.start && time < span.end;
  const px = (span.end - span.start) * context.pxPerSecond;
  const label =
    item.kind === 'sound'
      ? words.soundSays(name, span.start, span.end, item.of !== undefined)
      : leftOut
        ? words.spanNotPlaying(name, span.start, span.end)
        : words.span(name, span.start, span.end);
  return (
    <button
      type="button"
      data-laid-id={item.id}
      data-selected={selected ? '' : undefined}
      data-now={playing ? '' : undefined}
      data-left-out={leftOut ? '' : undefined}
      data-drift={drift ? '' : undefined}
      aria-label={label}
      aria-describedby={drift ? driftId : undefined}
      aria-pressed={selected}
      aria-keyshortcuts={locked ? undefined : words.ROW_KEYS}
      className={cn(
        'absolute flex touch-none select-none items-center gap-1 overflow-hidden rounded-md border bg-chrome px-1.5 text-left text-[10px] text-chrome-fg outline-none',
        'focus-visible:ring-2 focus-visible:ring-chrome-ring',
        selected ? 'border-chrome-accent' : 'border-chrome-line',
        leftOut && 'border-dashed opacity-60',
        locked ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing',
      )}
      style={{ ...spanStyle(span.start, span.end, context.total), top: `calc(${(track / tracks) * 100}% + 1px)`, height: `calc(${100 / tracks}% - 2px)` }}
      onPointerDown={(event) => pressBar(event, item, parts, context, locked)}
      onKeyDown={(event) => barKeys(event, item, parts, locked)}
      onBlur={() => {
        if (held?.id === item.id) commitHeld();
      }}
      onClick={(event) => {
        // A keyboard press (detail 0) picks the bar; a pointer press already did.
        if (event.detail === 0) selectLaid(item.id);
      }}
    >
      {item.kind === 'video' && item.asset !== undefined ? <VideoTiles asset={item.asset} from={item.from ?? 0} dur={span.end - span.start} px={px} height={height - 2} /> : null}
      {children}
      {ink !== undefined ? <span aria-hidden="true" data-laid-ink="" className="relative size-2 shrink-0 rounded-full border border-chrome-line" style={{ background: ink }} /> : null}
      <span className="relative truncate">{name}</span>
      {drift ? (
        <span id={driftId} hidden>
          {words.OUT_OF_STEP}
        </span>
      ) : null}
    </button>
  );
}

/** The videos, photos and shapes on one side of the titles. */
export function PictureRow({ layer, context }: { layer: LaidLayer; context: LaneContext }): ReactElement | null {
  const record = useLaidRecord();
  const parts = useLaidParts();
  const locked = useLocked();
  const inks = useLaidInks();
  const items = record.items.filter((item) => item.kind !== 'sound' && (item.layer ?? 'back') === layer && laidSpan(item, parts) !== null);
  const leftOut = useMemo(() => laidVideosLeftOut(record.items, parts), [record, parts]);
  const { track, count } = rowTracks(items.map((item) => laidSpan(item, parts)));
  if (items.length === 0 || !(context.total > 0)) return null;
  return (
    <div role="group" aria-label={layer === 'front' ? words.FRONT_ROW : words.BACK_ROW} data-laid-row={layer} className="relative h-full min-w-0">
      {items.map((item, index) => (
        <Bar
          key={item.id}
          item={item}
          parts={parts}
          context={context}
          locked={locked}
          track={track[index]}
          tracks={count}
          height={PICTURE_TRACK_HEIGHT}
          leftOut={leftOut.has(item.id)}
          ink={item.kind === 'shape' ? laidInkValue(item.ink, inks) : undefined}
        />
      ))}
    </div>
  );
}

/** What lost its scene (cut or hidden): each waits in a row of its own, to be put back at the playhead or removed. */
export function LostRows(): ReactElement | null {
  const record = useLaidRecord();
  const parts = useLaidParts();
  const locked = useLocked();
  const lost = laidItemsOffTimeline(record, parts);
  if (lost.length === 0) return null;
  const place = (item: LaidItem): void => {
    const playhead = usePlayback.getState().time;
    const written = changeLaid(words.PLACE_AT_PLAYHEAD, (now) => upsertLaidItem(now, placeLaidAt(item, laidParts(), playhead)), words.PLACED_AT_PLAYHEAD);
    if (written !== null) {
      selectLaid(item.id);
      focusBar(item.id);
    }
  };
  const remove = (item: LaidItem): void => {
    const index = lost.indexOf(item);
    if (changeLaid(words.REMOVE, (now) => removeLaidItem(now, item.id), words.REMOVED) === null) return;
    const next = lost[index + 1] ?? lost[index - 1];
    if (next !== undefined) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-laid-waiting="${next.id}"] button`)?.focus({ preventScroll: true }));
  };
  return (
    <div data-laid-row="lost" className="flex h-full flex-col">
      {lost.map((item) => (
        <div key={item.id} data-laid-waiting={item.id} className="flex items-center gap-1 px-1 text-[10px] text-chrome-muted" style={{ height: LOST_ROW_HEIGHT }}>
          <span className="truncate">{words.lostScene(nameOf(item))}</span>
          <button type="button" disabled={locked} className="shrink-0 rounded border border-chrome-line px-1.5 py-0.5 text-chrome-fg hover:bg-chrome-hover disabled:opacity-40" onClick={() => place(item)}>
            {words.PLACE_AT_PLAYHEAD}
          </button>
          <button type="button" disabled={locked} className="shrink-0 rounded border border-chrome-line px-1.5 py-0.5 text-chrome-fg hover:bg-chrome-hover disabled:opacity-40" onClick={() => remove(item)}>
            {words.REMOVE}
          </button>
        </div>
      ))}
    </div>
  );
}

/** The sounds: each with its wave. */
export function SoundRow({ context }: { context: LaneContext }): ReactElement | null {
  const record = useLaidRecord();
  const parts = useLaidParts();
  const locked = useLocked();
  const items = record.items.filter((item) => item.kind === 'sound');
  const { track, count } = rowTracks(items.map((item) => laidSpan(item, parts)));
  if (items.length === 0 || !(context.total > 0)) return null;
  return (
    <div role="group" aria-label={words.SOUND_ROW} data-laid-row="sound" className="relative h-full min-w-0">
      {items.map((item, index) => {
        const span = laidSpan(item, parts);
        const px = span === null ? 0 : (span.end - span.start) * context.pxPerSecond;
        return (
          <Bar key={item.id} item={item} parts={parts} context={context} locked={locked} track={track[index]} tracks={count} height={SOUND_TRACK_HEIGHT}>
            <Wave asset={item.asset} from={item.from ?? 0} dur={span === null ? 0 : span.end - span.start} px={px} level={item.level ?? 1} />
          </Bar>
        );
      })}
    </div>
  );
}

/** A press on a clip's own sound: dragged, it is split off its clip and moved in one step. */
function pressClipSound(event: ReactPointerEvent<HTMLElement>, row: ClipSoundRowItem, context: LaneContext, locked: boolean, shift: (px: number) => void): void {
  if (event.button !== 0 || locked || row.off) return;
  if (event.target instanceof Element && event.target.closest('button') !== null) return;
  event.stopPropagation();
  const target = event.currentTarget;
  target.setPointerCapture(event.pointerId);
  const x0 = event.clientX;
  let moved = false;
  const onMove = (e: PointerEvent): void => {
    if (!moved && Math.abs(e.clientX - x0) < DRAG_START_PX) return;
    if (!moved) pause();
    moved = true;
    shift(e.clientX - x0);
  };
  const stop = (e: PointerEvent): void => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', stop);
    target.removeEventListener('pointercancel', stop);
    shift(0);
    if (!moved || e.type !== 'pointerup') return;
    detachDragged(row, (e.clientX - x0) / Math.max(0.001, context.pxPerSecond));
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', stop);
  target.addEventListener('pointercancel', stop);
}

function ClipSoundBar({ row, context, locked }: { row: ClipSoundRowItem; context: LaneContext; locked: boolean }): ReactElement {
  const record = useLaidRecord();
  const [dx, setDx] = useState(0);
  const detached = row.off ? record.items.find((item) => canRestore(item) && item.of === row.source.scene && item.asset === row.source.asset) : undefined;
  const label = words.clipSoundSays(row.source.label, row.start, row.end, row.off);
  const px = (row.end - row.start) * context.pxPerSecond;
  return (
    <div
      role="group"
      aria-label={label}
      data-clip-sound={row.source.scene}
      data-off={row.off ? '' : undefined}
      className={cn(
        'absolute inset-y-0.5 flex touch-none items-center gap-1 overflow-hidden rounded-md border border-chrome-line bg-chrome px-1 text-[10px] text-chrome-muted',
        row.off && 'border-dashed opacity-60',
        !row.off && !locked && 'cursor-grab active:cursor-grabbing',
      )}
      style={{ ...spanStyle(row.start, row.end, context.total), transform: dx === 0 ? undefined : `translateX(${dx}px)` }}
      onPointerDown={(event) => pressClipSound(event, row, context, locked, setDx)}
    >
      {row.off ? null : <Wave asset={row.source.asset} from={row.source.from} dur={row.end - row.start} px={px} level={row.source.level} />}
      <span className="relative truncate">{row.off ? words.NOT_PLAYING : words.soundOf(row.source.label)}</span>
      {locked ? null : row.off ? (
        detached === undefined ? null : (
          <button
            type="button"
            data-laid-restore=""
            aria-label={`${words.RESTORE_AUDIO}: ${words.soundOf(row.source.label)}`}
            title={words.RESTORE_AUDIO}
            className="relative ml-auto shrink-0 rounded p-0.5 hover:bg-chrome-hover"
            onClick={() => restoreSound(detached.id)}
          >
            <Undo2 className="size-3" />
          </button>
        )
      ) : (
        <button
          type="button"
          data-laid-detach=""
          aria-label={`${words.DETACH}: ${words.soundOf(row.source.label)}`}
          title={words.DETACH}
          className="relative ml-auto shrink-0 rounded p-0.5 hover:bg-chrome-hover"
          onClick={() => void detachSound(row)}
        >
          <AudioLines className="size-3" />
        </button>
      )}
    </div>
  );
}

/** The clips' own sound, where it plays: Detach, or a drag, splits it off into the sound row. */
export function ClipSoundRow({ context }: { context: LaneContext }): ReactElement | null {
  const own = useClipSound((s) => s.own);
  const record = useLaidRecord();
  const parts = useLaidParts();
  const locked = useLocked();
  const rows = useMemo(() => clipSoundRow(own, parts, record), [own, parts, record]);
  if (rows.length === 0 || !(context.total > 0)) return null;
  return (
    <div role="group" aria-label={words.CLIP_SOUND_ROW} data-laid-row="clip-sound" className="relative h-full min-w-0">
      {rows.map((row, index) => (
        <ClipSoundBar key={`${row.source.scene}\u0000${row.source.asset}\u0000${index}`} row={row} context={context} locked={locked} />
      ))}
    </div>
  );
}
