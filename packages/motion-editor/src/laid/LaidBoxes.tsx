/**
 * What is laid over the picture, as boxes a person can press, drag and resize while the film is paused: the item
 * picked shows its frame, its corner handles (a line or an arrow: its two ends) and its card.
 */

import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react';
import {
  isStrokeShape,
  laidLineEnds,
  laidLineFrom,
  laidSpan,
  removeLaidItem,
  type LaidItem,
  type LaidPart,
  type LaidXY,
} from '@openartifactsai/motion-core';
import type { StageOverlayContext } from '../player/overlays.ts';
import { usePlayback } from '../stores/playback.ts';
import { useWorking } from '../stores/working.ts';
import { useComments } from '../comments/comments.ts';
import { LaidCard } from './LaidCard.tsx';
import { CORNERS, moveBox, resizeFrom } from './model.ts';
import { useLaidPanelRoom } from './room.ts';
import { changeItem, changeLaid, laidItem, previewItem, previewLaid, selectLaid, useLaidParts, useLaidRecord, useLaidUi } from './state.ts';
import * as words from './words.ts';

const HANDLE = 10;

const shownAt = (item: LaidItem, parts: readonly LaidPart[], t: number): boolean => {
  const span = laidSpan(item, parts);
  return span !== null && t >= span.start && t < span.end;
};

const nameOf = (item: LaidItem): string => item.name ?? words.KIND_NAMES[item.kind];

/** Follows the pointer from `event` on, calling `move` with how far it went (fractions of the picture) and `end` when let go. */
function track(
  event: ReactPointerEvent<HTMLElement>,
  size: { width: number; height: number },
  move: (dx: number, dy: number) => void,
  end: (dx: number, dy: number, moved: boolean) => void,
): void {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const target = event.currentTarget;
  target.setPointerCapture(event.pointerId);
  const x0 = event.clientX;
  const y0 = event.clientY;
  let last = { dx: 0, dy: 0 };
  let moved = false;
  const onMove = (e: PointerEvent): void => {
    last = { dx: (e.clientX - x0) / size.width, dy: (e.clientY - y0) / size.height };
    if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 3) return;
    moved = true;
    move(last.dx, last.dy);
  };
  const stop = (e: PointerEvent): void => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', stop);
    target.removeEventListener('pointercancel', cancel);
    if (e.type === 'pointerup') end(last.dx, last.dy, moved);
  };
  const cancel = (e: PointerEvent): void => {
    stop(e);
    previewLaid(null);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', stop);
  target.addEventListener('pointercancel', cancel);
}

function SelectedFrame({ item, size }: { item: LaidItem; size: { width: number; height: number } }): ReactElement {
  const box = item.box ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = box.x * size.width;
  const top = box.y * size.height;
  const width = box.w * size.width;
  const height = box.h * size.height;
  const name = nameOf(item);
  const stroke = item.kind === 'shape' && isStrokeShape(item.shape);

  const onKey = (event: ReactKeyboardEvent): void => {
    const step = event.shiftKey ? 0.1 : 0.01;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      const next = moveBox(box, move[0], move[1]);
      changeItem(item.id, words.MOVE_LAID, (now) => ({ ...now, box: next }), words.movedTo(next.x, next.y));
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (changeLaid(words.DELETE_LAID, (record) => removeLaidItem(record, item.id), words.deleted(item)) !== null) selectLaid(null);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      selectLaid(null);
    }
  };

  const ends = stroke ? laidLineEnds(box, item.points ?? ['w', 'e']) : null;
  return (
    <>
      <button
        type="button"
        aria-label={`${words.onPicture(name)}. ${words.MOVE_ON_PICTURE}`}
        data-laid-box={item.id}
        data-laid-move=""
        className="absolute cursor-move outline-2 outline-chrome-accent outline-solid focus-visible:outline-offset-2"
        style={{ left, top, width, height, pointerEvents: 'auto', touchAction: 'none' }}
        onKeyDown={onKey}
        onPointerDown={(event) => {
          track(
            event,
            size,
            (dx, dy) => previewItem(item.id, (now) => ({ ...now, box: moveBox(box, dx, dy) })),
            (dx, dy, moved) => {
              if (!moved) return;
              const next = moveBox(box, dx, dy);
              changeItem(item.id, words.MOVE_LAID, (now) => ({ ...now, box: next }), words.movedTo(next.x, next.y));
            },
          );
        }}
      />
      {ends === null
        ? CORNERS.map((corner) => (
            <button
              key={corner}
              type="button"
              aria-label={words.HANDLES[corner]}
              data-laid-handle={corner}
              className="absolute rounded-sm border border-chrome-accent bg-white"
              style={{
                left: left + (corner.includes('w') ? 0 : width) - HANDLE / 2,
                top: top + (corner.includes('n') ? 0 : height) - HANDLE / 2,
                width: HANDLE,
                height: HANDLE,
                cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                pointerEvents: 'auto',
                touchAction: 'none',
              }}
              onPointerDown={(event) =>
                track(
                  event,
                  size,
                  (dx, dy) => previewItem(item.id, (now) => ({ ...now, box: resizeFrom(box, corner, dx, dy) })),
                  (dx, dy, moved) => {
                    if (!moved) return;
                    const next = resizeFrom(box, corner, dx, dy);
                    changeItem(item.id, words.RESIZE_LAID, (now) => ({ ...now, box: next }), words.resizedTo(next.w, next.h));
                  },
                )
              }
            />
          ))
        : ends.map((end, index) => (
            <button
              key={index}
              type="button"
              aria-label={index === 0 ? words.MOVE_START : words.MOVE_END}
              data-laid-end={index === 0 ? 'start' : 'end'}
              className="absolute rounded-full border border-chrome-accent bg-white"
              style={{
                left: end.x * size.width - HANDLE / 2,
                top: end.y * size.height - HANDLE / 2,
                width: HANDLE,
                height: HANDLE,
                cursor: 'crosshair',
                pointerEvents: 'auto',
                touchAction: 'none',
              }}
              onPointerDown={(event) => {
                const lineTo = (dx: number, dy: number) => {
                  const moved: LaidXY = { x: end.x + dx, y: end.y + dy };
                  const other = ends[1 - index]!;
                  return index === 0 ? laidLineFrom(moved, other) : laidLineFrom(other, moved);
                };
                track(
                  event,
                  size,
                  (dx, dy) => previewItem(item.id, (now) => ({ ...now, ...lineTo(dx, dy) })),
                  (dx, dy, moved) => {
                    if (moved) changeItem(item.id, words.RESIZE_LAID, (now) => ({ ...now, ...lineTo(dx, dy) }));
                  },
                );
              }}
            />
          ))}
    </>
  );
}

/** The boxes over the picture: pressable while paused and the page may write. */
export function LaidBoxes({ context }: { context: StageOverlayContext }): ReactElement | null {
  const record = useLaidRecord();
  const parts = useLaidParts();
  const time = usePlayback((s) => s.time);
  const playing = usePlayback((s) => s.playing);
  const selected = useLaidUi((s) => s.selected);
  const inPanel = useLaidUi((s) => s.inPanel);
  const room = useLaidPanelRoom();
  const writable = useWorking((s) => s.readOnlyReason === null);
  const commenting = useComments((s) => s.on);
  if (playing || !writable || commenting || record.items.length === 0) return null;
  const size = { width: context.box.width, height: context.box.height };
  const picked = laidItem(record, selected);
  const shown = record.items.filter((item) => item.kind !== 'sound' && item.id !== selected && shownAt(item, parts, time));
  return (
    <div className="absolute inset-0" style={{ pointerEvents: 'none' }} data-laid-boxes="">
      {shown.reverse().map((item) => {
        const box = item.box ?? { x: 0, y: 0, w: 1, h: 1 };
        return (
          <button
            key={item.id}
            type="button"
            aria-label={words.select(nameOf(item))}
            data-laid-pick={item.id}
            className="absolute outline-1 outline-transparent hover:outline-chrome-accent/70 hover:outline-dashed focus-visible:outline-chrome-accent"
            style={{ left: box.x * size.width, top: box.y * size.height, width: box.w * size.width, height: box.h * size.height, pointerEvents: 'auto' }}
            onClick={(event) => {
              event.stopPropagation();
              selectLaid(item.id);
            }}
          />
        );
      })}
      {picked !== undefined && picked.kind !== 'sound' && shownAt(picked, parts, time) ? <SelectedFrame key={picked.id} item={picked} size={size} /> : null}
      {picked !== undefined && !(inPanel && room) ? <LaidCard item={picked} size={size} /> : null}
    </div>
  );
}
