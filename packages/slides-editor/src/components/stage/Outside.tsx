/**
 * The stage around the slide: objects may lie past the slide's edges, where
 * the show and the exports cut them off. The stage dims that area, except
 * for what lies wholly outside, and scrolls as far as they reach.
 */

import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, toRgba, type Rect, type Slide } from '@openartifactsai/slides-core';
import { BLOCK_CORNER, blockColor, clearing, dropBelow, type OutsideBox } from '../../lib/outside.ts';
import { unionRect } from './geometry.ts';
import { useStageGesture } from './store.ts';

/** Slide px the dimming reaches past the slide: farther than any object lies. */
const DIM_REACH = 8192;

const WORDS = ['text', 'list', 'textbox'].map((kind) => `[data-open-artifacts-kind="${kind}"]`).join();
const BARE = `${WORDS}, [data-open-artifacts-cell], [data-open-artifacts-kind="icon"], [data-open-artifacts-kind="connector"], [data-open-artifacts-kind="shape"] > line`;

/** The box of an object's words, which may be narrower than the object. */
function wordsBox(el: Element): DOMRect | null {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  const box = range.getBoundingClientRect();
  return box.width > 0 ? box : null;
}

/** The objects whose center lies past the slide's edges, as they are drawn now. */
function measureOutside(root: HTMLElement): OutsideBox[] {
  const slide = root.getBoundingClientRect();
  const scale = slide.width / SLIDE_WIDTH;
  const found: OutsideBox[] = [];
  for (const el of root.querySelectorAll(':scope > [data-open-artifacts-kind], [data-open-artifacts-kind][style*="translate"]')) {
    const style = getComputedStyle(el);
    const isWords = el.matches(WORDS);
    const filled = (toRgba(style.backgroundColor)?.a ?? 0) === 1;
    const box = (isWords && !filled && wordsBox(el)) || el.getBoundingClientRect();
    const across = box.x + box.width / 2;
    const down = box.y + box.height / 2;
    const overSlide = across > slide.left && across < slide.right && down > slide.top && down < slide.bottom;
    if (box.width === 0 || overSlide) continue;
    const whole = Math.min(box.right - slide.left, slide.right - box.left, box.bottom - slide.top, slide.bottom - box.top) <= 1;
    found.push({
      x: Math.round((box.x - slide.x) / scale),
      y: Math.round((box.y - slide.y) / scale),
      w: Math.round(box.width / scale),
      h: Math.round(box.height / scale),
      whole,
      bare: whole && !filled && (el.matches(BARE) || el.querySelector(BARE) !== null),
      ink: isWords ? style.color : null,
    });
  }
  return found;
}

/** What lies outside the slide on the stage. */
export interface Outside {
  boxes: readonly OutsideBox[];
  /** All the ground the objects have covered since the slide came on stage, so the stage never scrolls back on its own. */
  reach: Rect | null;
  /** How far what sits under the slide moves down (slide px). */
  drop: number;
  /** The slide's color, for the blocks behind words. */
  ground: string;
}

const NOTHING: Outside = { boxes: [], reach: null, drop: 0, ground: '#ffffff' };

/** Measures what lies outside the slide; `below` is the height of what sits under it (slide px). */
export function useOutside(root: HTMLElement | null, slide: Slide | undefined, on: boolean, below: number): Outside {
  const move = useStageGesture((s) => s.move);
  const tick = useStageGesture((s) => s.layoutTick);
  const [state, setState] = useState<{ slideId: string; outside: Outside } | null>(null);
  const slideId = slide?.id;

  useLayoutEffect(() => {
    if (!on || !root || !slideId) {
      setState(null);
      return;
    }
    const boxes = measureOutside(root);
    const color = getComputedStyle(root).backgroundColor;
    const ground = toRgba(color)?.a === 1 ? color : NOTHING.ground;
    // The room to scroll and the notes hold still under a drag.
    const { move: moving, draft } = useStageGesture.getState();
    setState((last) => {
      const before = last?.slideId === slideId ? last.outside : NOTHING;
      const covered = before.reach ? [before.reach, ...boxes] : boxes;
      const settled = moving || draft ? { reach: before.reach, drop: before.drop } : { reach: covered.length ? unionRect(covered) : null, drop: dropBelow(boxes, below) };
      const outside: Outside = { boxes, ground, ...settled };
      return last?.slideId === slideId && JSON.stringify(last.outside) === JSON.stringify(outside) ? last : { slideId, outside };
    });
  }, [root, slide, slideId, on, below, move, tick]);

  return state && state.slideId === slideId ? state.outside : NOTHING;
}

/** The blocks behind bare words, icons, tables and lines outside the slide. Goes under the slide. */
export function OutsideBlocks({ outside: { boxes, ground }, scale }: { outside: Outside; scale: number }): ReactNode {
  return boxes
    .filter((box) => box.bare)
    .map((box, i) => {
      const block = clearing(box);
      return (
        <div
          key={i}
          className="pointer-events-none absolute forced-color-adjust-none"
          style={{
            left: block.x * scale,
            top: block.y * scale,
            width: block.w * scale,
            height: block.h * scale,
            borderRadius: BLOCK_CORNER * scale,
            background: blockColor(box.ink, ground),
          }}
        />
      );
    });
}

/** Dims the stage around the slide. Goes over the slide, whose rounded corners (`corner`, slide px) stay as they are. */
export function OutsideDim({ boxes, corner }: { boxes: readonly OutsideBox[]; corner: number }): ReactNode {
  const mask = useId();
  const area = { x: -DIM_REACH, y: -DIM_REACH, width: SLIDE_WIDTH + DIM_REACH * 2, height: SLIDE_HEIGHT + DIM_REACH * 2 };
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 [contain:layout]">
      <svg className="absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}`} preserveAspectRatio="none">
        <mask id={mask} maskUnits="userSpaceOnUse" {...area}>
          <rect {...area} fill="white" />
          <rect width={SLIDE_WIDTH} height={SLIDE_HEIGHT} rx={corner} />
          {boxes
            .filter((box) => box.whole)
            .map((box, i) => {
              const { x, y, w, h } = clearing(box);
              return <rect key={i} x={x} y={y} width={w} height={h} />;
            })}
        </mask>
        <rect {...area} mask={`url(#${mask})`} fill="var(--color-stage)" opacity={0.65} />
      </svg>
    </div>
  );
}

/**
 * Keeps the slide where it is on the screen when room to scroll opens before
 * it. Another slide shown at fit starts from its place at rest.
 */
export function useSteadySlide(scroller: RefObject<HTMLElement | null>, slideId: string | null, atFit: boolean, left: number, top: number): () => void {
  const rest = useRef({ slideId, x: 0, y: 0, left: 0, top: 0 });

  useLayoutEffect(() => {
    const el = scroller.current;
    const last = rest.current;
    const anotherSlide = last.slideId !== slideId;
    if (!el || (!anotherSlide && last.left === left && last.top === top)) return;
    const stays = !(anotherSlide && atFit && (last.left || last.top || left || top));
    const { x, y } = stays ? last : { x: 0, y: 0 };
    rest.current = { slideId, x, y, left, top };
    el.scrollLeft = x + left;
    el.scrollTop = y + top;
  }, [scroller, slideId, atFit, left, top]);

  return () => {
    const el = scroller.current;
    if (el) rest.current = { ...rest.current, x: el.scrollLeft - rest.current.left, y: el.scrollTop - rest.current.top };
  };
}
