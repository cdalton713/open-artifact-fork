/**
 * Comment mode from the keyboard: a focusable target over the slide on stage
 * and one over each element on it, in that order for Tab. Enter, or Space as
 * it comes up, starts the same comment a click there would, at the target's
 * top-right corner. A target covers what shows of its element on the slide
 * between the stage's toolbars, and is gone while nothing does. The targets
 * let the pointer through to the click layer.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { pathKey, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { COMMENT_TARGET as COMMENT_RING } from '@openartifactsai/editor-kit/react';
import { announce } from '@openartifactsai/editor-kit';
import { anchorLabel, canComment, elementAnchor, pointAnchor, slidePage, useComments } from '../../services/comments.ts';
import { selectableElements } from '../../services/commands.ts';
import { COMMENT_TARGET, targetInstructions, targetKeyDown, targetKeyUp, targetPoint, type TargetKey } from '../../lib/comment-targets.ts';
import { clipTarget } from '../../lib/comment-place.ts';
import { useView } from '../../state/view.ts';
import { CHROME_CARD, CHROME_INSET } from '../StageChrome.tsx';
import { elementOf, measure } from '../stage/geometry.ts';
import type { StageContext } from '../stage/gestures.ts';
import { useStageGesture } from '../stage/store.ts';

/** Said when Tab takes focus out of the targets while comment mode stays on. */
const COMMENT_MODE_PAUSED = uiText('Comment mode paused');

interface Target {
  key: string;
  path: NodePath | null;
  /** In slide coordinates. */
  box: Rect;
  /** The slide is scrolled out of view: nothing can be commented on here. */
  away?: boolean;
}

/** The scroller a slide is shown in. */
const stageAround = (ctx: StageContext): HTMLElement | null => ctx.root.closest<HTMLElement>('[data-open-artifacts-stage]');

/** The stretch of the stage between its toolbars, in slide coordinates. */
function openStage(ctx: StageContext): Rect | null {
  const stage = stageAround(ctx);
  if (!stage) return null;
  const around = stage.getBoundingClientRect();
  const slide = ctx.root.getBoundingClientRect();
  const bar = CHROME_INSET + CHROME_CARD;
  const top = around.top + bar + useView.getState().topExtra;
  return {
    x: (around.left - slide.left) / ctx.scale,
    y: (top - slide.top) / ctx.scale,
    w: stage.clientWidth / ctx.scale,
    h: Math.max(0, around.top + stage.clientHeight - bar - top) / ctx.scale,
  };
}

function readKey(event: ReactKeyboardEvent<HTMLElement>): TargetKey {
  return {
    key: event.key,
    code: event.code,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    repeat: event.repeat,
    defaultPrevented: event.defaultPrevented,
    composing: event.nativeEvent.isComposing || event.keyCode === 229,
    own: event.target === event.currentTarget,
  };
}

/** The keyboard targets of comment mode for the slide on stage. */
export function CommentTargets({ ctx, slide }: { ctx: StageContext; slide: Slide }): ReactNode {
  const on = useComments((s) => s.on);
  const tick = useStageGesture((s) => s.layoutTick);
  const topExtra = useView((s) => s.topExtra);
  const [targets, setTargets] = useState<Target[]>([]);
  /** Counts the scrolls the targets were measured again after. */
  const [scrolled, setScrolled] = useState(0);
  /** The target Space went down on. */
  const spaceOn = useRef<HTMLElement | null>(null);
  const describedBy = useId();
  const layer = useRef<HTMLDivElement | null>(null);
  /** The last key on a target was Tab: focus leaving the layer now pauses comment mode. */
  const tabbing = useRef(false);

  useLayoutEffect(() => {
    if (!on) return;
    const page = slidePage();
    const view = openStage(ctx);
    const pageShown = clipTarget(page, page, view);
    const next: Target[] = [{ key: 'slide', path: null, box: pageShown ?? page, away: pageShown === null }];
    for (const path of selectableElements(slide)) {
      const el = elementOf(ctx.root, path);
      const box = el && clipTarget(measure(ctx.root, el, ctx.scale), page, view);
      if (box) next.push({ key: pathKey(path), path, box });
    }
    setTargets(next);
  }, [on, ctx, slide, tick, topExtra, scrolled]);

  useEffect(() => {
    const stage = on ? stageAround(ctx) : null;
    if (!stage) return;
    let frame = 0;
    const measureSoon = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setScrolled((n) => n + 1));
    };
    const resized = new ResizeObserver(measureSoon);
    resized.observe(stage);
    stage.addEventListener('scroll', measureSoon, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      stage.removeEventListener('scroll', measureSoon);
    };
  }, [on, ctx]);

  if (!on || !canComment()) return null;
  const comment = (target: Target): void => {
    if (!target.away) useComments.getState().setDraft(pointAnchor(ctx, slide, target.path, targetPoint(target.box)));
  };
  const hasElements = targets.length > 1;
  const slideAway = targets[0]?.away === true;

  return (
    <div
      ref={layer}
      className="pointer-events-none absolute inset-0 z-[2]"
      onKeyDown={(event) => {
        tabbing.current = event.key === 'Tab';
      }}
      onPointerDown={() => {
        tabbing.current = false;
      }}
    >
      <span id={`${describedBy}-slide`} hidden>
        {targetInstructions(slideAway ? 'away' : 'slide', hasElements)}
      </span>
      <span id={`${describedBy}-element`} hidden>
        {targetInstructions('element', false)}
      </span>
      {targets.map((target) => (
        <div
          key={target.key}
          role="button"
          tabIndex={0}
          {...{ [COMMENT_TARGET]: '' }}
          aria-label={uiFormat`Comment on ${anchorLabel(elementAnchor(slide, target.path))}`}
          aria-disabled={target.away || undefined}
          aria-describedby={`${describedBy}-${target.path ? 'element' : 'slide'}`}
          className="group pointer-events-none absolute outline-none"
          style={{ left: target.box.x * ctx.scale, top: target.box.y * ctx.scale, width: target.box.w * ctx.scale, height: target.box.h * ctx.scale }}
          onKeyDown={(event) => {
            const step = targetKeyDown(readKey(event));
            if (step === null) return;
            event.preventDefault();
            if (step === 'comment') comment(target);
            if (step === 'space') spaceOn.current = event.currentTarget;
          }}
          onKeyUp={(event) => {
            const here = spaceOn.current === event.currentTarget;
            if (here && (event.code === 'Space' || event.key === ' ')) spaceOn.current = null;
            if (!targetKeyUp(readKey(event), here)) return;
            event.preventDefault();
            comment(target);
          }}
          onBlur={(event) => {
            if (spaceOn.current === event.currentTarget) spaceOn.current = null;
            const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
            if (tabbing.current && !layer.current?.contains(next)) {
              tabbing.current = false;
              if (useComments.getState().on) announce(COMMENT_MODE_PAUSED);
            }
          }}
        >
          <span className="absolute inset-0 hidden rounded group-focus-visible:block" style={{ border: `1.5px solid ${COMMENT_RING}` }} />
        </div>
      ))}
    </div>
  );
}
