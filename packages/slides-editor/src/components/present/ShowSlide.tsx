/** One slide of a show, scaled into its place: the stage's current and leaving slides, and the speaker views' previews. */

import { memo, useEffectEvent, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from '@openartifactsai/slides-core';
import { CrashBoundary, cn } from '@openartifactsai/ui';
import type { SceneArrival } from '../../code-frames/arrival.ts';
import { buildTransform } from '../../render/css.ts';
import { SlideView, type RenderOptions } from '../../render/SlideView.tsx';
import { createSlideBleed, type BleedRoom, type BleedTravel } from '../../services/bleed.ts';
import { objectBuilds, ownAnimations } from '../../services/builds.ts';
import { ownStepsDone, playOrder, type Firing } from '../../services/click-triggers.ts';
import { buildPhases, buildSteps, hiddenFragments, type BuildStep } from '../../services/present.ts';
import type { WalkedDeck } from '../../services/deck-walk.ts';
import { resolveSrc } from '../../services/session.ts';
import type { EmbedPictures } from './leaving.ts';
import { useSlideMotion } from './motion.ts';
import { armLinks, type ShowLink } from './link-elements.ts';
import { armTriggers } from './trigger-elements.ts';

/** Lets a slide's edge-to-edge backgrounds fill the room around it. */
export const showBleed = createSlideBleed();
const NO_ROOM: BleedRoom = { x: 0, y: 0 };

/** Builds of a slide's objects, as the transforms they start or end at. */
function buildTravel(root: HTMLElement, slide: Slide): BleedTravel[] {
  const travel: BleedTravel[] = [];
  slide.children.forEach((node, i) => {
    const el = root.querySelector(`[data-open-artifacts-path="${i}"]`);
    if (!el) return;
    const builds = objectBuilds(node, ownAnimations(slide, node));
    for (const build of [builds.in, builds.out]) {
      const transform = buildTransform(build?.effect);
      if (transform !== 'none') travel.push([el, transform]);
    }
  });
  return travel;
}

/** What a step brings in or takes away, as drawn: whole objects, lines and a box's children. */
function movedBy(root: HTMLElement, { enter, exit, pieces = [] }: BuildStep): Element[] {
  const drawn = (path: string): string => `[data-open-artifacts-path="${path}"]`;
  const selectors = [
    ...[...enter, ...exit].map((child) => drawn(`${child}`)),
    ...pieces.map(([child, piece]) => `${drawn(`${child}.${piece}`)}, ${drawn(`${child}`)} [data-open-artifacts-piece="${piece}"]`),
  ];
  return selectors.flatMap((selector) => [...root.querySelectorAll(selector)]);
}

/** Props of {@link ShowSlide}. */
export interface ShowSlideProps {
  slide: Slide;
  /** Steps played: of the slide's own order, after `firings`. */
  done: number;
  animate: boolean;
  scale: number;
  /** Clicks on the elements that play builds; without them every build is a step of the slide. */
  firings?: readonly Firing[];
  /** One of those elements was clicked. */
  onTrigger?: (id: string) => void;
  rootRef?: RefObject<HTMLDivElement | null>;
  arrival?: SceneArrival;
  startedClips?: ReadonlySet<string>;
  onStartClip?: (key: string) => void;
  /** Where a link leads; without it links are inert. */
  aboutLink?: (href: string) => ShowLink;
  onLink?: (href: string) => void;
  className?: string;
  /** Play the slide's motion as it appears (the slide shown, not the one leaving). */
  motion?: boolean;
  /** The show came back to the slide: what ends on it has ended. */
  seen?: boolean;
  /** Pictures that stand in for the slide's embeds. */
  embedPictures?: EmbedPictures;
  paused?: boolean;
  /** A picture of the show beside the notes: clips, embeds and scenes stay still, links are inert. */
  preview?: boolean;
  /** The slide on its way out: nothing on it can be reached. */
  leaving?: boolean;
  /** The slide after the one on screen, out of sight: its live artifacts open, and nothing else is drawn. */
  ahead?: boolean;
  walkedDeck?: WalkedDeck;
  /** Drawn in a show window of its own (links inert, embeds still). */
  showWindow?: boolean;
  /** Spare room around the slide that its edge-to-edge backgrounds may fill. */
  room?: BleedRoom;
}

/** One slide scaled into its place; a slide that cannot be drawn leaves it empty until the show moves on. */
export const ShowSlide = memo(function ShowSlide(props: ShowSlideProps): ReactNode {
  return (
    <CrashBoundary key={props.slide.id} fallback={null}>
      <DrawnSlide {...props} />
    </CrashBoundary>
  );
});

function DrawnSlide({
  slide,
  done,
  animate,
  scale,
  firings,
  onTrigger,
  rootRef,
  arrival,
  startedClips,
  onStartClip,
  aboutLink,
  onLink,
  className,
  motion = false,
  seen = false,
  embedPictures,
  paused = false,
  preview = false,
  leaving = false,
  ahead = false,
  walkedDeck,
  showWindow = false,
  room = NO_ROOM,
}: ShowSlideProps): ReactNode {
  const { steps, at, step } = useMemo(() => {
    if (!firings) return { steps: buildSteps(slide), at: done, step: done };
    const order = playOrder(slide, firings);
    return { steps: [...order.past, ...order.steps], at: order.past.length + done, step: ownStepsDone(order, done) };
  }, [slide, firings, done]);
  const builds = useMemo(() => buildPhases(slide, steps, at, animate), [slide, steps, at, animate]);
  const hidden = useMemo(() => hiddenFragments(slide, steps, at), [slide, steps, at]);
  const options = useMemo<RenderOptions>(
    () => ({
      mode: preview ? 'thumb' : 'present',
      resolveSrc,
      slideId: slide.id,
      sceneArrival: arrival,
      scenePaused: paused,
      builds,
      step,
      startedClips,
      onStartClip,
      showWindow,
      showPart: ahead ? 'ahead' : leaving ? 'leaving' : undefined,
      walkedDeck,
      embedPictures,
    }),
    [preview, slide.id, builds, step, startedClips, onStartClip, showWindow, ahead, leaving, walkedDeck, arrival, paused, embedPictures],
  );
  const box = useRef<HTMLDivElement>(null);
  const still = useMemo<Slide>(() => ({ ...slide, motion: undefined }), [slide]);
  useSlideMotion(box, ahead ? still : slide, { steps, done: at, hidden, play: motion, seen });

  // A click trigger with one group plays it again each time: its elements enter without leaving first.
  useLayoutEffect(() => {
    const step = steps[at - 1];
    if (!animate || !step || step !== steps[at - 2] || !box.current) return;
    for (const animation of movedBy(box.current, step).flatMap((element) => element.getAnimations())) {
      animation.currentTime = 0;
      animation.play();
    }
  }, [steps, at, animate]);

  useLayoutEffect(() => {
    if (!motion || !paused || !box.current) return;
    const loops = box.current.getAnimations({ subtree: true }).filter(a =>
      a.playState === 'running' && a.effect?.getTiming().iterations === Infinity);
    for (const animation of loops) animation.pause();
    const sounds = [...box.current.querySelectorAll('audio')].filter((sound) => !sound.paused);
    for (const sound of sounds) sound.pause();
    return () => {
      for (const animation of loops) if (animation.playState === 'paused') animation.play();
      for (const sound of sounds) if (sound.isConnected) void sound.play().catch(() => undefined);
    };
  }, [slide, motion, paused]);

  const fire = useEffectEvent((id: string) => onTrigger?.(id));
  const armed = onTrigger !== undefined;
  useLayoutEffect(() => {
    if (armed && box.current) return armTriggers(box.current, slide, (id) => fire(id));
  }, [slide, armed]);

  const follow = useEffectEvent((href: string) => onLink?.(href));
  useLayoutEffect(() => {
    if (aboutLink && !showWindow && box.current) return armLinks(box.current, slide, aboutLink, (href) => follow(href));
  }, [slide, aboutLink, showWindow]);

  const bleeds = room.x + room.y > 0;
  useLayoutEffect(() => {
    const surface = box.current?.querySelector<HTMLElement>('.open-artifacts-slide');
    if (!surface || !bleeds) return;
    return showBleed.apply(surface, room, buildTravel(surface, slide));
  }, [slide, bleeds, room.x, room.y]);
  const place: CSSProperties & { '--show-ring': string } = {
    width: SLIDE_WIDTH * scale,
    height: SLIDE_HEIGHT * scale,
    translate: '-50% -50%',
    '--show-ring': `${Math.max(2, 3 / scale)}px`,
  };
  return (
    <div ref={box} aria-hidden={leaving || ahead || undefined} inert={leaving || ahead} className={cn('absolute left-1/2 top-1/2', className)} style={place}>
      <div className={cn('origin-top-left', !bleeds && 'overflow-hidden')} style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, transform: `scale(${scale})` }}>
        <SlideView slide={slide} options={options} rootRef={rootRef} />
      </div>
    </div>
  );
}
