import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { HOME_CAPTION, captionValue, placedCaption, placeCaptions, type CaptionPlace } from '@openartifactsai/motion-core';
import type { StageCaption } from '@openartifactsai/motion-stage';
import { cn } from '@openartifactsai/ui';
import { togglePlay } from '../engine/actions.ts';
import { nudgeOf } from '../group/picks.ts';
import { changeLaid, laidNow, previewLaid, useLaidRecord } from '../laid/state.ts';
import type { Point } from '../snap/geometry.ts';
import { hideGuides, pictureGuides, showGuides, snapOff } from '../snap/guides.ts';
import { playButton } from '../transport/focus-play.ts';
import { CaptionMenu } from './CaptionMenu.tsx';
import { useDelayedCaption } from './use-delayed-caption.ts';
import { captionOpensMenu, dragCaption, relativeBox, type CaptionGrab, type Grip } from './position.ts';
import * as words from './words.ts';

interface Picture {
  width: number;
  height: number;
  box: StageCaption;
  edit?: () => void;
  text: string;
}

interface Drag extends CaptionGrab {
  frame: DOMRect;
  id: number;
  slop: number;
  preview?: CaptionPlace;
}

function savePlace(next: CaptionPlace): void {
  const was = laidNow().captionsAt ?? HOME_CAPTION;
  const moved = was.size === next.size && was.wide === next.wide;
  changeLaid(
    moved ? words.MOVE_CAPTIONS : words.RESIZE_CAPTIONS,
    (record) => placeCaptions(record, next),
    moved ? words.positionMessage(next.x, next.y) : words.RESIZED,
    moved ? words.positionMessage(was.x, was.y) : words.RESIZED,
  );
}

function corners(): ReactElement {
  return (
    <>
      {['nw', 'ne', 'se', 'sw'].map((corner) => (
        <span
          key={corner}
          data-size-handle="corner"
          className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-chrome-accent bg-white before:absolute before:-inset-1"
          style={{
            left: corner.endsWith('e') ? '100%' : 0,
            top: corner.startsWith('s') ? '100%' : 0,
            cursor: corner + '-resize',
          }}
        />
      ))}
      {['w', 'e'].map((side) => (
        <span
          key={side}
          data-size-handle={side}
          className="absolute top-1/2 h-3 w-2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-sm border border-chrome-accent bg-white before:absolute before:-inset-1"
          style={{ left: side === 'e' ? '100%' : 0 }}
        />
      ))}
    </>
  );
}

export function CaptionPosition({ box, width, height, edit, text }: Picture): ReactElement {
  const hint = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<Point | null>(null);
  const [held, setHeld] = useState(false);
  const [over, setOver] = useState(false);
  const active = useRef<Drag | null>(null);
  const touch = useRef(false);
  const suppress = useRef(false);
  const keys = useDelayedCaption(savePlace);
  const given = useLaidRecord().captionsAt;
  const place = given ?? HOME_CAPTION;
  const shown = given ? placedCaption(given, box, { width, height }) : box;
  useLayoutEffect(() => {
    const target = button.current;
    return () => {
      if (active.current?.preview) {
        hideGuides();
        previewLaid(null);
      }
      if (target && (target === document.activeElement || target.getAttribute('aria-expanded') === 'true')) {
        queueMicrotask(() => {
          if (document.activeElement === document.body && document.hasFocus()) playButton()?.focus({ preventScroll: true });
        });
      }
    };
  }, []);
  const open = (point?: Point): void => {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    keys.flush();
    setMenu(point ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  };
  const press = (event: PointerEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    touch.current = event.pointerType === 'touch';
    suppress.current = false;
    const element = event.currentTarget;
    const frame = element.parentElement?.getBoundingClientRect();
    if (event.button !== 0 || !event.isPrimary || !frame?.width) return;
    keys.flush();
    const grip = event.target instanceof HTMLElement ? event.target.dataset.sizeHandle as Grip | undefined : undefined;
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    active.current = {
      grip: grip ?? 'move', frame, width, height, place, box: shown,
      id: event.pointerId,
      scale: frame.width / width,
      slop: event.pointerType === 'mouse' ? 4 : 10,
      start: { x: event.clientX - frame.x, y: event.clientY - frame.y },
    };
  };
  const move = (event: PointerEvent<HTMLButtonElement>): void => {
    const drag = active.current;
    if (!drag || event.pointerId !== drag.id) return;
    const frame = drag.frame;
    const pointer = { x: event.clientX - frame.x, y: event.clientY - frame.y };
    if (!drag.preview && Math.hypot(pointer.x - drag.start.x, pointer.y - drag.start.y) < drag.slop) return;
    const guides = snapOff(event) ? [] : pictureGuides({}, frame.width, frame.height, width);
    const next = dragCaption(drag, pointer, guides);
    showGuides(next.hits, relativeBox(placedCaption(next.place, drag.box, drag), drag.scale), frame.width, frame.height);
    suppress.current = true;
    drag.preview = next.place;
    previewLaid(placeCaptions(laidNow(), next.place));
  };
  const end = (id: number, accept: boolean): void => {
    const drag = active.current;
    if (!drag || drag.id !== id) return;
    active.current = null;
    hideGuides();
    if (drag.grip !== 'move') suppress.current = true;
    if (!drag.preview) return;
    if (accept) savePlace(drag.preview);
    else previewLaid(null);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const delta = nudgeOf(event.key, event.shiftKey, 0.01);
    const context = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!delta && !context && event.key !== 'Escape' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (context) return open();
    if (event.key === 'Escape') {
      if (active.current) end(active.current.id, false);
      playButton()?.focus({ preventScroll: true });
    } else if (delta) {
      const from = keys.current() ?? place;
      const next = { ...from, x: captionValue('x', from.x + delta[0]), y: captionValue('y', from.y + delta[1]) };
      previewLaid(placeCaptions(laidNow(), next));
      keys.put(next);
    } else if (!event.repeat) {
      keys.flush();
      togglePlay();
    }
  };
  return (
    <div data-caption-room="" className="pointer-events-none absolute inset-0 z-[7]">
      <span className="sr-only" id={hint}>{words.MOVE_HINT}</span>
      <button
        type="button"
        ref={button}
        data-caption-handle=""
        data-caption-spot={edit ? '' : undefined}
        aria-label={words.moveLabel(text)}
        aria-describedby={hint}
        aria-keyshortcuts="Shift+F10"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        className={cn('pointer-events-auto absolute touch-none cursor-move rounded-sm outline-offset-2 hover:outline-2 hover:outline-chrome-accent/70', (held || menu) && 'outline-2 outline-chrome-accent')}
        style={{ left: shown.x * 100 / width + '%', top: shown.y * 100 / height + '%', width: shown.w * 100 / width + '%', height: shown.h * 100 / height + '%' }}
        onFocus={() => setHeld(true)}
        onBlur={() => { keys.flush(); setHeld(false); }}
        onPointerEnter={(event) => setOver(event.pointerType !== 'touch')}
        onPointerLeave={() => setOver(false)}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={(event) => { event.stopPropagation(); end(event.pointerId, true); }}
        onPointerCancel={(event) => end(event.pointerId, false)}
        onLostPointerCapture={(event) => end(event.pointerId, false)}
        onKeyDown={key}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          open({ x: event.clientX, y: event.clientY });
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (suppress.current && event.nativeEvent.detail) return;
          if (!edit || captionOpensMenu(event.nativeEvent, touch.current)) return open();
          keys.flush();
          edit();
        }}
        onDoubleClick={(event) => {
          if (place.wide !== undefined && event.target instanceof HTMLElement && event.target.dataset.sizeHandle) {
            savePlace({ ...place, wide: undefined });
          }
        }}
      >
        {(held || menu || over) && corners()}
      </button>
      {menu && (
        <CaptionMenu
          at={menu}
          place={place}
          edit={edit}
          choose={savePlace}
          close={() => {
            setMenu(null);
            requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
          }}
        />
      )}
    </div>
  );
}
