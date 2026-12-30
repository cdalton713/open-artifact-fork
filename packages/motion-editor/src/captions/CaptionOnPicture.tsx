/**
 * The caption shown on the picture, changed right there: while the picture holds still, a press on the caption opens
 * a field over it with the caret at the end. Enter or leaving keeps the words, Escape drops them; focus then goes
 * back to Play. Where the caption is drawn comes from the stage's text report.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { create } from 'zustand';
import type { StageCaption, StageToHost } from '@openartifactsai/motion-stage';
import { isComposingKey } from '@openartifactsai/ui';
import { MAX_CAPTION_FIELD_LENGTH, activeCaptionLine, captionInset, movedCaption, placedCaption, clearOfSpans, heardTakeAt, rowCaptionsKey, takeCaptionsKey, takeHushSpans, visibleCaptionIndices } from '@openartifactsai/motion-core';
import { useLaidParts, useLaidRecord, useLaidSaid } from '../laid/state.ts';
import { useVoiceover } from '../voiceover/store.ts';
import { undo, redo } from '../engine/undo.ts';
import { historyKey } from './position.ts';
import { filmEngine } from '../engine/engine-context.ts';
import type { StageOverlayContext } from '../player/overlays.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { editingShown, useWorking } from '../stores/working.ts';
import { useComments } from '../comments/comments.ts';
import { useFilmDocuments } from '../clips/scene-clip.ts';
import { keepCaptionWords } from './CaptionsSection.tsx';
import { CaptionPosition } from './CaptionPosition.tsx';
import { useKeepOnLeave } from '../clips/keep-on-leave.ts';
import { rowCaptionList, sceneCaptions, takeCaptionList } from './scene-captions.ts';
import { captionWords, inSource, onTimeline } from './timing.ts';
import * as words from './words.ts';
import { playButton } from '../transport/focus-play.ts';

/** Where the stage last drew a caption, in film pixels; `null` when none shows. */
export const useCaptionBox = create<{ box: StageCaption | null }>()(() => ({ box: null }));

/** Keeps {@link useCaptionBox} to what the stage reports, and forgets it once the picture moves. */
export function watchCaptionBox(): () => void {
  const hear = (message: StageToHost): void => {
    if (message.type === 'texts') useCaptionBox.setState({ box: message.caption ?? null });
  };
  const stopHearing = filmEngine()?.onStageMessage(hear) ?? (() => undefined);
  const stopPlaying = usePlayback.subscribe((state, before) => {
    if (state.playing && !before.playing) useCaptionBox.setState({ box: null });
  });
  const stopMeta = useFilm.subscribe((state, before) => {
    if (state.meta !== before.meta) useCaptionBox.setState({ box: null });
  });
  return () => {
    stopHearing();
    stopPlaying();
    stopMeta();
    useCaptionBox.setState({ box: null });
  };
}

const percent = (fraction: number): string => `${fraction * 100}%`;

function focusPlay(): void {
  const play = playButton();
  play?.focus({ preventScroll: true });
}

export function CaptionOnPicture({ filmWidth, filmHeight, scale }: StageOverlayContext): ReactElement | null {
  const box = useCaptionBox((s) => s.box);
  const time = usePlayback((s) => s.time);
  const playing = usePlayback((s) => s.playing);
  const parts = useFilm((s) => s.clock?.parts ?? null);
  const partAt = useFilm((s) => s.clock?.partAtPlay(time) ?? -1);
  const documents = useFilmDocuments();
  const writable = useWorking(editingShown);
  const busy = useWorking((s) => s.activity === 'working');
  const commenting = useComments((s) => s.on);
  const [editing, setEditing] = useState<{ sceneId: string; index: number } | null>(null);
  const record = useLaidRecord();
  const laidParts = useLaidParts();
  const part = parts?.[partAt];
  const laidSaid = useLaidSaid();
  const voiced = useVoiceover((s) => s.lines);
  const covers = (line: { at: number; dur: number }): boolean => line.at <= time && time < line.at + line.dur;
  // A take's line, when one shows, is drawn over the scene's: then it is the take's words that are edited here.
  const take = laidSaid.some((line) => line.take === true && covers(line)) ? heardTakeAt(record, laidParts, time) : null;
  let scene = take !== null ? takeCaptionList(takeCaptionsKey(take.item.id), record, laidParts) : sceneCaptions(part?.key ?? null, part, documents);
  let sceneNow = scene === null ? -1 : activeCaptionLine(scene.lines, inSource(scene.clock, time));
  const sceneLine = scene?.lines[sceneNow];
  const first = sceneLine && scene ? onTimeline(scene.clock, sceneLine.at) : -Infinity;
  const overlay = laidSaid.filter((line) => line.laid && covers(line) && line.at >= first).sort((a, b) => b.at - a.at)[0];
  const agentOver = clearOfSpans(voiced ?? [], takeHushSpans(record, laidParts)).some(covers);
  if (!take && overlay) {
    scene = null;
    for (const item of record.items) {
      if (item.kind !== 'video' || item.hidden || !item.said) continue;
      const row = rowCaptionList(rowCaptionsKey(item.id), record, laidParts);
      if (!row) continue;
      const index = activeCaptionLine(row.lines, inSource(row.clock, time));
      const cue = row.lines[index];
      if (cue?.text !== overlay.text || Math.abs(onTimeline(row.clock, cue.at) - overlay.at) > 0.001) continue;
      scene = row;
      sceneNow = index;
      break;
    }
  }
  const now = take === null && agentOver ? -1 : sceneNow;
  useEffect(() => {
    if (playing || !writable || commenting) setEditing(null);
  }, [playing, writable, commenting]);
  if (box === null || !(filmWidth > 0) || !(filmHeight > 0) || playing || !writable || commenting) return null;
  const editable = scene?.lines[now];
  if (editing === null || !scene || editing.sceneId !== scene.sceneId) {
    if (busy) return null;
    const sceneId = scene?.sceneId;
    return (
      <CaptionPosition
        box={box}
        text={editable?.text ?? box.text}
        width={filmWidth}
        height={filmHeight}
        edit={sceneId && editable ? () => setEditing({ sceneId, index: now }) : undefined}
      />
    );
  }
  const open = editing.index;
  const line = scene.lines[open];
  if (line === undefined) return null;
  const number = visibleCaptionIndices(scene.lines, scene.clock.span).indexOf(open) + 1;
  const picture = { width: filmWidth, height: filmHeight };
  const placed = record.captionsAt ? placedCaption(record.captionsAt, box, picture) : box;
  const { x, y } = movedCaption(placed, picture);
  const edge = captionInset(picture);
  const width = percent(placed.w / (filmWidth - 2 * edge));
  const frame: CSSProperties = {
    insetInline: percent(edge / filmWidth),
    ...(y < 0.5 ? { top: percent(placed.y / filmHeight) } : { bottom: percent(1 - (placed.y + placed.h) / filmHeight) }),
    maxHeight: percent(Math.min(0.8, Math.max(filmHeight - placed.y, placed.y + placed.h) / filmHeight)),
  };
  const field: CSSProperties = {
    left: percent(x),
    translate: percent(-x),
    minHeight: placed.h * scale,
    ...(record.captionsAt?.wide ? { width } : { minWidth: width }),
    fontSize: Math.max(14, 0.042 * Math.min(filmWidth, filmHeight) * scale * (record.captionsAt?.size ?? 1)),
  };
  return (
    <PictureField
      key={`${scene.sceneId}:${open}`}
      text={line.text}
      label={words.captionOnPicture(Math.max(1, number))}
      frame={frame}
      style={field}
      onKeep={(text) => keepCaptionWords(scene.sceneId, line, Math.max(1, number), text)}
      onDone={() => setEditing(null)}
    />
  );
}

interface FieldProps {
  text: string;
  label: string;
  frame: CSSProperties;
  style: CSSProperties;
  onKeep: (text: string) => boolean;
  onDone: () => void;
}

function PictureField({ text, label, frame, style, onKeep, onDone }: FieldProps): ReactElement {
  const [draft, setDraft] = useState(text);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const closed = useRef(false);
  const busy = useWorking((s) => s.activity === 'working' || !editingShown(s));
  const changed = captionWords(draft) !== captionWords(text);
  const { handled } = useKeepOnLeave(() => {
    if (!closed.current && onKeep(draft)) {
      handled();
      onDone();
    }
  }, busy, changed);
  useLayoutEffect(() => {
    const element = field.current;
    if (element === null) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  const close = (keep: boolean, back = true): void => {
    if (closed.current) return;
    if (keep && changed && !onKeep(draft)) return;
    handled();
    closed.current = true;
    onDone();
    if (back) focusPlay();
  };
  return (
    <div className="pointer-events-none absolute z-[7] flex" style={frame}>
      <textarea
        ref={field}
        aria-label={label}
        dir="auto"
        rows={1}
        value={draft}
        cols={1}
        data-caption-on-picture=""
        className="pointer-events-auto relative max-w-full resize-none content-center rounded-[0.3em] bg-[#141413] px-[0.6em] py-[0.2em] text-center leading-snug text-white outline-2 outline-chrome-accent [field-sizing:content] read-only:text-neutral-400"
        style={style}
        maxLength={Math.max(MAX_CAPTION_FIELD_LENGTH, text.length)}
        readOnly={busy}
        aria-disabled={busy || undefined}
        title={busy ? words.BUSY : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => close(true, false)}
        onPointerMove={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (isComposingKey(event.nativeEvent)) return event.stopPropagation();
          if (!changed && historyKey(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) (event.shiftKey || event.key.toLowerCase() === 'y' ? redo : undo)();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            if (!event.repeat) close(true);
          } else if (event.key === 'Escape' && !document.fullscreenElement) {
            event.preventDefault();
            event.stopPropagation();
            close(false);
          }
        }}
      />
    </div>
  );
}
