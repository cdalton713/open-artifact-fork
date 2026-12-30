/**
 * A sticker drawn from marks, as an SVG on the die-cut rim every sticker
 * has: one that carries its own picture (lines or beads), or an icon
 * sticker (`PictureSticker` draws both).
 *
 * It can play once: `arrive` draws it in (lines stroke by stroke, beads row
 * by row) and then moves it; `move` only moves it. A pixel sticker with a
 * pose shows that frame while it moves. Nothing plays when people ask for
 * reduced motion.
 *
 * On the board (`gazeAt`) one with eyes that can be told looks at the
 * pointer: its eyes are drawn last, in a group `services/sticker-gaze.ts`
 * moves.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StickerDrawing } from '@openartifactsai/whiteboard-core';
import { betweenEyes } from '../lib/sticker-eyes.ts';
import { drawnStickerMove, markPathData, stickerPicture, type PictureMark, type StickerPicture } from '../lib/sticker-picture.ts';
import { createGazer, gazeStill, watchGaze, type GazePlace, type Gazer } from '../services/sticker-gaze.ts';

/** How long a drawing takes to draw itself in, and to move, in ms. */
export const DRAW_IN_MS = 900;
export const MOVE_MS = 900;

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** When and how a sticker drawn from marks plays. */
export interface PicturePlayProps {
  /** Size in CSS pixels. */
  size: number;
  /** Plays once when set: draws in then moves, or only moves. A new `playKey` plays it again. */
  play?: 'arrive' | 'move' | undefined;
  playKey?: number;
  /** Moves while the pointer comes over it (the picker). */
  hoverMove?: boolean;
  /** It finished playing (or there was nothing to play). */
  onPlayed?: (() => void) | undefined;
  /** Where it is on the board, when its eyes should look at the pointer. */
  gazeAt?: GazePlace | undefined;
  className?: string | undefined;
}

/** Props of {@link DrawnSticker}. */
export interface DrawnStickerProps extends PicturePlayProps {
  drawing: StickerDrawing;
  /** A sketch still being drawn: lines stay where the agent put them instead of filling the box. */
  sketch?: boolean;
}

/** Props of {@link PictureSticker}. */
export interface PictureStickerProps extends PicturePlayProps {
  picture: StickerPicture;
  /** The move it makes when it plays. */
  move: string;
  /** The lucide name of an icon sticker (absent: a sticker with a picture of its own). */
  icon?: string;
}

type Phase = 'still' | 'arrive' | 'move';

/** The marks of a picture as SVG paths, in order. */
export function Marks({ marks, arriving = false }: { marks: readonly PictureMark[]; arriving?: boolean }) {
  const lines = marks.filter((mark) => mark.kind === 'line').length;
  let line = 0;
  return marks.map((mark, index) => {
    const d = markPathData(mark);
    if (mark.kind === 'line') {
      const order = line++;
      const style = arriving ? { animationDelay: `${Math.round((order / Math.max(1, lines)) * DRAW_IN_MS * 0.8)}ms` } : undefined;
      return <path key={index} d={d} fill="none" stroke={mark.color} strokeWidth={mark.width} strokeLinecap="round" strokeLinejoin="round" pathLength={1} data-ink="" style={style} />;
    }
    return <path key={index} d={d} fill={mark.color} data-fill="" />;
  });
}

/** Where the twinkles of a sparkle show, in the 100-unit box: x, y and arm length. */
const TWINKLES: readonly (readonly [number, number, number])[] = [
  [84, 14, 7],
  [12, 30, 5],
  [90, 62, 4],
];

/** Draws one sticker that carries its own picture. */
export function DrawnSticker({ drawing, sketch = false, ...rest }: DrawnStickerProps) {
  return <PictureSticker picture={stickerPicture(drawing, !sketch)} move={drawnStickerMove(drawing)} {...rest} />;
}

/** Draws the marks of one sticker, and plays them. */
export function PictureSticker({ picture, move, icon, size, play, playKey = 0, hoverMove = false, onPlayed, gazeAt, className }: PictureStickerProps) {
  const [phase, setPhase] = useState<Phase>('still');
  const [hoverRound, setHoverRound] = useState(0);
  const played = useRef(onPlayed);
  played.current = onPlayed;

  useEffect(() => {
    if (play === undefined) return undefined;
    if (reducedMotion()) {
      played.current?.();
      return undefined;
    }
    const timers: ReturnType<typeof setTimeout>[] = [];
    const moveThen = (): void => {
      setPhase('move');
      timers.push(
        setTimeout(() => {
          setPhase('still');
          played.current?.();
        }, MOVE_MS),
      );
    };
    if (play === 'arrive') {
      setPhase('arrive');
      timers.push(setTimeout(moveThen, DRAW_IN_MS));
    } else moveThen();
    return () => timers.forEach(clearTimeout);
  }, [play, playKey]);

  useEffect(() => {
    if (hoverRound === 0 || phase !== 'still') return undefined;
    setPhase('move');
    const timer = setTimeout(() => setPhase('still'), MOVE_MS);
    return () => clearTimeout(timer);
    // A new hover round starts one move; the phase it sets must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverRound]);

  // A picture of the board, and a viewer who asked for less motion, get the picture as it is drawn.
  const [lively] = useState(() => typeof document !== 'undefined' && !document.documentElement.hasAttribute('data-frame-capture') && !gazeStill());
  const gaze = gazeAt !== undefined && lively ? picture.gaze : undefined;
  const where = gaze?.where;
  const gazer = useRef<Gazer | null>(null);
  const eyesNode = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    if (gazeAt === undefined || where === undefined) gazer.current = null;
    else if (gazer.current?.eyes !== where) gazer.current = createGazer(gazeAt, where);
    else gazer.current.place = gazeAt;
  }, [gazeAt, where]);
  useLayoutEffect(() => {
    if (where === undefined || gazer.current === null || eyesNode.current === null) return undefined;
    return watchGaze(gazer.current, eyesNode.current);
  }, [where]);
  const between = where ? betweenEyes(where) : undefined;

  const hover = hoverMove ? { onPointerEnter: () => !reducedMotion() && setHoverRound((round) => round + 1) } : {};
  const arriving = phase === 'arrive';
  return (
    <span
      className={`wb-sticker-art wb-sticker-picture ${icon === undefined ? 'wb-sticker-drawn' : 'wb-sticker-icon'} ${className ?? ''}`}
      style={{ fontSize: size, width: size, height: size }}
      aria-hidden="true"
      data-kind={picture.kind}
      data-phase={phase}
      data-move={move}
      {...(icon !== undefined ? { 'data-icon': icon } : {})}
      {...hover}
    >
      <svg viewBox="0 0 100 100">
        <g className="wb-drawn-frame">
          <Marks marks={gaze?.rest ?? picture.marks} arriving={arriving} />
          {gaze && between ? (
            <g ref={eyesNode} className="wb-picture-eyes">
              <g style={{ transformOrigin: `${between.x}px ${between.y}px` }}>
                <Marks marks={gaze.eyes} arriving={arriving} />
              </g>
            </g>
          ) : null}
        </g>
        {picture.pose ? (
          <g className="wb-drawn-pose">
            <Marks marks={picture.pose} arriving={false} />
          </g>
        ) : null}
        {move === 'sparkle' && phase === 'move' ? (
          <g className="wb-drawn-twinkles">
            {TWINKLES.map(([x, y, r], i) => (
              <path key={i} d={`M${x} ${y - r}V${y + r}M${x - r} ${y}H${x + r}`} style={{ transformOrigin: `${x}px ${y}px`, animationDelay: `${i * 140}ms` }} />
            ))}
          </g>
        ) : null}
      </svg>
    </span>
  );
}
