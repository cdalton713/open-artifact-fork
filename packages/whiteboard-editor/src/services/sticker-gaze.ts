/**
 * Stickers with eyes look at the pointer: emoji (`lib/sticker-eyes.ts`), and
 * stickers drawn from marks whose eyes are known (`lib/sticker-picture.ts`,
 * `lib/sticker-icon-picture.ts`).
 *
 * Each such sticker in view looks at the nearest pointer over the board: this
 * person's, or another person's or the agent's whose cursor is shown. A
 * pointer that rests loses to one that moves. The eyes ease after it, each
 * sticker at a pace of its own, and go back to how they were drawn when no
 * pointer is left. Now and then, while a pointer moves, one of them blinks.
 *
 * Views hand their eyes in ({@link watchGaze}); this moves them without
 * rendering, and only while something changes. With reduced motion the eyes
 * stay as drawn.
 */

import { rotatePointAround, type StickerElement } from '@openartifactsai/whiteboard-core';
import { peersOnPage, useCollabPeers } from '../collab/peers.ts';
import { screenToBoard, type Point } from '../lib/camera.ts';
import { betweenEyes, EYE_BOX, STICKER_ART_SHARE, type StickerEyes } from '../lib/sticker-eyes.ts';
import { useBoard } from '../state/board.ts';
import { useCamera } from '../state/camera.ts';
import { usePreferences } from '../state/preferences.ts';
import { usePresence } from '../state/presence.ts';

/** A pointer counts in full for this long after it moved (ms). */
const FRESH_MS = 600;
/** Another person's cursor is looked at for this long after it moved (ms). */
const PEER_IDLE_MS = 60_000;
/** How often cursors that stopped moving are looked over (ms). */
const PEER_CHECK_MS = 5000;
/** Most stickers that look around at once. */
const MAX_GAZERS = 48;
/** Least time between two blinks, and how long one lasts (ms). */
const BLINK_EVERY_MS = 5200;
const BLINK_MS = 190;
/** Eyes nearer than this to where they go are there (units of the art's box). */
const SETTLED = 0.03;

/** A pointer over the board, in board units, and when it last moved (epoch ms). */
export interface LookPoint extends Point {
  t: number;
}

/** Where a sticker is on the board. */
export type GazePlace = Pick<StickerElement, 'x' | 'y' | 'w' | 'h' | 'turn'>;

/** One sticker's eyes: what they are, where they look now, and the element that shows them. */
export interface Gazer {
  place: GazePlace;
  eyes: StickerEyes;
  /** How far the eyes are from where they are drawn, in the art's box. */
  x: number;
  y: number;
  /** How slowly they follow (ms). */
  lag: number;
  node: HTMLElement | SVGElement | null;
}

/** True when the viewer asked for less motion. */
export function gazeStill(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Where a sticker's eyes go for `points`, from where they are drawn, in the
 * art's box: toward the nearest one, farther the farther it is. Where they
 * are drawn when there is none.
 */
export function gazeOffset(place: GazePlace, eyes: StickerEyes, points: Iterable<LookPoint>, now: number): [number, number] {
  const side = Math.min(place.w, place.h);
  const center = { x: place.x + place.w / 2, y: place.y + place.h / 2 };
  const between = betweenEyes(eyes);
  const box = eyes.box ?? EYE_BOX;
  const unit = (side * STICKER_ART_SHARE) / box;
  const from = { x: center.x + (between.x - box / 2) * unit, y: center.y + (between.y - box / 2) * unit };
  const turn = place.turn ?? 0;
  let nearest: { dx: number; dy: number; distance: number } | undefined;
  let least = Infinity;
  for (const point of points) {
    // The eyes move in the sticker's own frame, so the pointer is turned back into it.
    const at = turn === 0 ? point : rotatePointAround(point, center, -turn);
    const [dx, dy] = [at.x - from.x, at.y - from.y];
    const distance = Math.hypot(dx, dy);
    const weight = distance * (1 + Math.min(14, Math.max(0, now - point.t - FRESH_MS) / 350));
    if (weight >= least) continue;
    least = weight;
    nearest = { dx, dy, distance };
  }
  if (nearest === undefined) return [0, 0];
  const [aheadX, aheadY] = eyes.ahead ?? [0, 0];
  const pull = 1 / (nearest.distance + side * 0.5);
  return [aheadX + nearest.dx * pull * eyes.reach[0], aheadY + nearest.dy * pull * eyes.reach[1]];
}

const gazers = new Set<Gazer>();
let me: LookPoint | null = null;
let frame = 0;
let lastFrameAt = 0;
let nextBlinkAt = 0;
let made = 0;

/** A sticker's eyes, looking as they are drawn. */
export function createGazer(place: GazePlace, eyes: StickerEyes): Gazer {
  return { place, eyes, x: 0, y: 0, lag: 55 + ((made++ * 37) % 60), node: null };
}

function show({ node, x, y, eyes }: Gazer): void {
  if (node === null) return;
  const { box, step } = eyes;
  const stepped = (value: number): number => (step === undefined ? value : Math.round(value / step) * step);
  const [toX, toY] = [stepped(x), stepped(y)];
  // Art drawn here in its own SVG moves in that SVG's units; a picture laid over another by a share of its side.
  const length = (value: number): string => (box === undefined ? `${Math.round((value / EYE_BOX) * 1e4) / 100}%` : `${Math.round(value * 100) / 100}px`);
  const transform = toX === 0 && toY === 0 ? '' : `translate(${length(toX)}, ${length(toY)})`;
  if (node.style.transform !== transform) node.style.transform = transform;
}

/** The pointers stickers look at now. */
function lookPoints(now: number): LookPoint[] {
  const { othersCursors } = usePreferences.getState();
  const { following } = usePresence.getState();
  const others = peersOnPage(useCollabPeers.getState().peers, useBoard.getState().page).flatMap(({ id, pointer, movedAt }) =>
    pointer !== undefined && now - movedAt < PEER_IDLE_MS && (othersCursors || id === following) ? [{ ...pointer, t: movedAt }] : [],
  );
  return me === null ? others : [me, ...others];
}

function inView({ place }: Gazer): boolean {
  const { camera, width, height } = useCamera.getState();
  return place.x < camera.x + width / camera.zoom && place.x + place.w > camera.x && place.y < camera.y + height / camera.zoom && place.y + place.h > camera.y;
}

function maybeBlink(now: number, seen: readonly Gazer[]): void {
  if (now < nextBlinkAt) return;
  const first = nextBlinkAt === 0;
  nextBlinkAt = now + BLINK_EVERY_MS * (1 + Math.random());
  const able = seen.filter((gazer) => gazer.eyes.pupils === undefined);
  const node = able[Math.floor(Math.random() * able.length)]?.node;
  if (first || !node) return;
  node.dataset.wbShut = '';
  setTimeout(() => delete node.dataset.wbShut, BLINK_MS);
}

function tick(time: number): void {
  frame = 0;
  const elapsed = Math.min(50, time - lastFrameAt);
  lastFrameAt = time;
  const now = Date.now();
  const still = gazeStill();
  const points = still ? [] : lookPoints(now);
  const seen = [...gazers].filter(inView).slice(0, MAX_GAZERS);
  let moving = false;
  for (const gazer of seen) {
    const [x, y] = gazeOffset(gazer.place, gazer.eyes, points, now);
    const ease = 1 - Math.exp(-elapsed / gazer.lag);
    const [nextX, nextY] = [gazer.x + (x - gazer.x) * ease, gazer.y + (y - gazer.y) * ease];
    const there = still || Math.abs(x - nextX) + Math.abs(y - nextY) < SETTLED;
    [gazer.x, gazer.y] = there ? [x, y] : [nextX, nextY];
    if (!there) moving = true;
    show(gazer);
  }
  if (points.length > 0) maybeBlink(now, seen);
  if (moving) frame = requestAnimationFrame(tick);
}

function wake(): void {
  if (frame !== 0 || gazers.size === 0) return;
  // The first step after a rest is one frame long, however long the rest was.
  lastFrameAt = performance.now() - 16;
  frame = requestAnimationFrame(tick);
}

/** Moves `gazer`'s eyes, shown by `node`, until the returned function is called. */
export function watchGaze(gazer: Gazer, node: HTMLElement | SVGElement): () => void {
  gazer.node = node;
  gazers.add(gazer);
  show(gazer);
  wake();
  return () => {
    gazers.delete(gazer);
    gazer.node = null;
  };
}

/** Follows the pointers over the board. Returns a function that stops. */
export function installStickerGaze(): () => void {
  let check: ReturnType<typeof setInterval> | undefined;
  const follow = (): void => {
    const { pointer, camera } = useCamera.getState();
    me = pointer === null ? null : { ...screenToBoard(camera, pointer), t: Date.now() };
    wake();
  };
  const followPeers = (): void => {
    // A cursor that stops moving says nothing more, so it is looked over until it goes.
    const cursors = [...useCollabPeers.getState().peers.values()].some(({ pointer }) => pointer !== undefined);
    if (cursors) check ??= setInterval(wake, PEER_CHECK_MS);
    else {
      clearInterval(check);
      check = undefined;
    }
    wake();
  };
  followPeers();
  const stops = [
    useCamera.subscribe((state, previous) => {
      if (state.pointer !== previous.pointer || state.camera !== previous.camera) follow();
    }),
    useCollabPeers.subscribe(followPeers),
    usePreferences.subscribe((state, previous) => state.othersCursors !== previous.othersCursors && wake()),
  ];
  return () => {
    for (const stop of stops) stop();
    clearInterval(check);
    cancelAnimationFrame(frame);
    frame = 0;
    me = null;
  };
}
