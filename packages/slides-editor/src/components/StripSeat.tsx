/**
 * Where the format strip sits on screen. It goes where `lib/floating.ts` puts
 * it; when that is over the selection, the slide around it is looked at once
 * per selection, and the strip goes under the selection instead if over it it
 * would hide other words or a picture and under it it would not.
 */

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cn } from '@openartifactsai/ui';
import { noteToolbarFocus } from '../lib/popup-focus.ts';
import { clearerSide, sideFits, underSelection, type ScreenBox } from '../lib/floating.ts';
import { stageRoot } from '../services/stage-measure.ts';
import { lineBoxes } from './strip-subject.ts';

/** The room a strip has, client px. */
export interface StripRoom {
  /** The selection, with the reflection under a picture. */
  selection: ScreenBox;
  /** The visible band of the stage. */
  band: ScreenBox;
  /** The strip's height. */
  height: number;
}

export interface StripSeatProps {
  strip: RefObject<HTMLDivElement | null>;
  left: number;
  /** The widest the strip gets. */
  limit: number;
  /** Where the strip goes by itself, and on which side of the selection. */
  top: number;
  placed: 'above' | 'below';
  /** How far the strip gives way to the menu Android puts on selected words (down is positive). */
  shift: number;
  /** The room to look for a clearer side in; null: the strip stays where it is put. */
  room: StripRoom | null;
  /** What the side is chosen for: it is looked at again only when this changes. */
  sideKey: string;
  /** Stay where it is, whatever moves under it. */
  still: boolean;
  aside: boolean;
  measuring: boolean;
  children(placed: 'above' | 'below'): ReactNode;
}

export function StripSeat({ strip, left, limit, top, placed, shift, room, sideKey, still, aside, measuring, children }: StripSeatProps): ReactNode {
  const [chosen, setChosen] = useState<{ key: string; side: 'above' | 'below' } | null>(null);
  const kept = useRef<{ top: number; side: 'above' | 'below' } | null>(null);

  useLayoutEffect(() => {
    const root = stageRoot();
    if (!room || !root || !strip.current || chosen?.key === sideKey) return;
    const side = clearerSide({
      // The strip rests over the selection now, its gap included.
      over: { ...room.selection, top: underSelection(top + room.height) },
      band: room.band,
      width: strip.current.offsetWidth,
      height: room.height,
      words: lineBoxes(root),
      pictures: Array.from(root.querySelectorAll('.open-artifacts-img'), (picture) => picture.getBoundingClientRect()),
    });
    kept.current = null;
    setChosen({ key: sideKey, side });
  });

  const below = room && chosen?.key === sideKey && chosen.side === 'below' && sideFits(room.selection.bottom, room.height, room.band);
  const now = below ? { top: underSelection(room.selection.bottom), side: 'below' as const } : { top, side: placed };
  if (!still) kept.current = null;
  const seat = still ? (kept.current ??= now) : now;
  const moved = still ? 0 : shift;

  return (
    <div
      ref={strip}
      data-open-artifacts-format-bar
      onFocus={(event) => noteToolbarFocus(event.target)}
      data-measuring={measuring || undefined}
      className={cn('pointer-events-none fixed z-30 flex', aside && 'opacity-0 **:pointer-events-none!')}
      style={{ left, top: seat.top + moved, maxWidth: limit }}
    >
      {children(moved === 0 ? seat.side : moved < 0 ? 'above' : 'below')}
    </div>
  );
}
