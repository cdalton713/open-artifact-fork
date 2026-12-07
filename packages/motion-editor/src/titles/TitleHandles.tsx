import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { cn } from '@openartifactsai/ui';
import { keepTitleInFrame, snapToMiddle, type HandTitle } from '@openartifactsai/motion-core';
import type { TitleBox } from '@openartifactsai/motion-stage';
import { useComments } from '../comments/comments.ts';
import type { StageOverlayContext } from '../player/overlays.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import { TWEAKS_PANEL } from '../tweaks/panel-id.ts';
import { pickTitle, previewTitle, removeTitle, setTitle, settleTitle } from './actions.ts';
import { useSceneTitles, useTitles } from './store.ts';
import { focusAddTitle } from './TitlesSection.tsx';
import * as words from './words.ts';

/** A press moves a title once the pointer went this far (CSS pixels): a mouse, then a finger or pen. */
const DRAG_SLOP = { mouse: 4, other: 10 } as const;
/** An arrow key moves a title by this much of the frame; with Shift, five times as far. */
const NUDGE = 0.01;
/** A click this soon after a drag is the drag's end, not a click. */
const CLICK_AFTER_DRAG_MS = 400;

const percent = (fraction: number): string => `${fraction * 100}%`;
const placeSaid = (at: { x: number; y: number }): string => words.titlePlace(Math.round(at.x * 100), Math.round(at.y * 100));

interface Guides {
  x: boolean;
  y: boolean;
}

function TitleHandle({ title, box, frame, moves, hint, onGuide }: { title: HandTitle; box: TitleBox; frame: { width: number; height: number }; moves: boolean; hint: string; onGuide: (guides: Guides | null) => void }): ReactElement {
  const picked = useTitles((s) => s.picked === title.id);
  const button = useRef<HTMLButtonElement>(null);
  const draggedAt = useRef(0);
  const endDrag = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      endDrag.current();
      if (node !== null && document.activeElement === node) queueMicrotask(() => document.activeElement === document.body && document.hasFocus() && focusAddTitle());
    };
  }, []);
  const at = keepTitleInFrame(title, box, frame);

  const press = (event: PointerEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    const target = event.currentTarget;
    if (!moves || !event.isPrimary || event.button !== 0) return;
    const area = target.parentElement?.getBoundingClientRect();
    if (!area || !(area.width > 0)) return;
    const slop = DRAG_SLOP[event.pointerType === 'mouse' ? 'mouse' : 'other'];
    const start = { x: event.clientX, y: event.clientY };
    target.setPointerCapture(event.pointerId);
    let moved: { x: number; y: number } | null = null;
    const stop = new AbortController();
    const end = (keep: boolean): void => {
      stop.abort();
      endDrag.current = () => undefined;
      onGuide(null);
      if (moved === null) return;
      draggedAt.current = Date.now();
      if (keep) setTitle(title.id, moved, placeSaid(moved));
      else previewTitle(title.id, null);
    };
    endDrag.current = () => end(false);
    target.addEventListener(
      'pointermove',
      (move: globalThis.PointerEvent) => {
        if (moved === null && Math.hypot(move.clientX - start.x, move.clientY - start.y) < slop) return;
        if (moved === null) pickTitle(title.id);
        moved = keepTitleInFrame(
          {
            x: snapToMiddle(at.x + (move.clientX - start.x) / area.width, area.width),
            y: snapToMiddle(at.y + (move.clientY - start.y) / area.height, area.height),
          },
          box,
          frame,
        );
        onGuide({ x: moved.x === 0.5, y: moved.y === 0.5 });
        previewTitle(title.id, moved);
      },
      { signal: stop.signal },
    );
    target.addEventListener('pointerup', () => end(true), { signal: stop.signal });
    target.addEventListener('pointercancel', () => end(false), { signal: stop.signal });
    window.addEventListener(
      'keydown',
      (key) => {
        if (key.key !== 'Escape') return;
        key.preventDefault();
        key.stopPropagation();
        end(false);
        draggedAt.current = Number.POSITIVE_INFINITY;
      },
      { capture: true, signal: stop.signal },
    );
  };

  const nudge = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (!event.repeat) removeTitle(title.id);
      return;
    }
    const step = event.shiftKey ? NUDGE * 5 : NUDGE;
    const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = by[event.key];
    if (move === undefined) return;
    event.preventDefault();
    const next = keepTitleInFrame({ x: at.x + move[0], y: at.y + move[1] }, box, frame);
    setTitle(title.id, next, placeSaid(next), true);
  };

  return (
    <button
      ref={button}
      type="button"
      tabIndex={moves ? 0 : -1}
      aria-label={words.moveTitle(title.text)}
      aria-describedby={moves ? hint : undefined}
      title={moves ? words.MOVE_TITLE_HINT : undefined}
      data-title-handle={title.id}
      className={cn(
        'pointer-events-auto absolute min-h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 cursor-text bg-transparent outline-none',
        "after:pointer-events-none after:absolute after:-inset-[3px] after:rounded-[5px] after:border-[1.5px] after:border-chrome-accent after:opacity-50 after:shadow-[0_0_0_1px_#ffffffbf,inset_0_0_0_1px_#ffffffbf] after:content-['']",
        'focus-visible:after:-inset-[5px] focus-visible:after:border-[3px] focus-visible:after:opacity-100',
        moves && 'cursor-move touch-none',
        moves && picked && 'after:opacity-100',
      )}
      style={{ left: percent(at.x), top: percent(at.y), width: percent(box.w / frame.width), height: percent(box.h / frame.height) }}
      onPointerDown={press}
      onPointerUp={(event) => event.stopPropagation()}
      onFocus={() => {
        if (moves) pickTitle(title.id);
      }}
      onBlur={settleTitle}
      onKeyDown={moves ? nudge : undefined}
      onClick={(event) => {
        event.stopPropagation();
        const afterDrag = Date.now() - draggedAt.current < CLICK_AFTER_DRAG_MS;
        draggedAt.current = 0;
        if (afterDrag && event.detail !== 0) return;
        if (useUi.getState().panel !== TWEAKS_PANEL) useUi.getState().openPanel(TWEAKS_PANEL);
        pickTitle(title.id, true);
      }}
    />
  );
}

/**
 * A handle over each title of the scene on show, while the picture holds still: with Tweaks open it moves the title
 * (drag, or the arrow keys; it snaps to the middle) and Delete removes it; a click opens Tweaks at its words.
 */
export function TitleHandles({ filmWidth, filmHeight }: StageOverlayContext): ReactElement | null {
  const hint = useId();
  const [guides, setGuides] = useState<Guides | null>(null);
  const { on, mine } = useSceneTitles();
  const boxes = useTitles((s) => s.boxes);
  const playing = usePlayback((s) => s.playing);
  const commenting = useComments((s) => s.on);
  const moves = useUi((s) => s.panel === TWEAKS_PANEL);
  if (!on || playing || commenting || !(filmWidth > 0) || !(filmHeight > 0)) return null;
  const frame = { width: filmWidth, height: filmHeight };
  return (
    // Inline, so the overlay's rule that its children take presses does not make this whole layer catch them.
    <div className="absolute inset-0" style={{ pointerEvents: 'none' }} data-title-handles="">
      <span id={hint} hidden>
        {words.MOVE_TITLE_HINT}
      </span>
      {guides?.x === true ? <div className="absolute inset-y-0 left-1/2 w-px bg-chrome-accent shadow-[0_0_0_0.5px_#ffffffbf]" /> : null}
      {guides?.y === true ? <div className="absolute inset-x-0 top-1/2 h-px bg-chrome-accent shadow-[0_0_0_0.5px_#ffffffbf]" /> : null}
      {mine.map((title) => {
        const box = boxes.get(title.id);
        return box === undefined ? null : <TitleHandle key={title.id} title={title} box={box} frame={frame} moves={moves} hint={hint} onGuide={setGuides} />;
      })}
    </div>
  );
}
