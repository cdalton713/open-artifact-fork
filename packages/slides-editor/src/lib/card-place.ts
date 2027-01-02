/** Where an artifact put on a slide goes: the whole of an empty slide, else a frame clear of the live ones already there. */

import { nodeText, SLIDE_HEIGHT, SLIDE_WIDTH, type NodePath, type Rect, type Slide, type SlideNode } from '@openartifactsai/slides-core';

/** The sizes a new frame is tried at, largest first. */
export const FRAME_SIZES = [{ w: 1120, h: 630 }, { w: 808, h: 455 }, { w: 560, h: 420 }] as const;

/** The slide itself, whichever size the deck's slides are. */
export const wholeSlide = (): Rect => ({ x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT });

/** The least room between a frame and the edge of the slide. */
const EDGE = 40;
const GAP = 48;
/** Two frames side by side keep the slide's margins, in halves of the middle size. */
const HALF = FRAME_SIZES[1];
const LEFT_HALF = 128;
const RIGHT_HALF = 984;
const STEP = 112;

/** Something on the slide, as it is drawn. */
export interface SlideObject {
  path: NodePath;
  rect: Rect;
  /** Shows a page of its own: a live artifact, or an embed. */
  live?: 'artifact' | 'embed';
  locked?: boolean;
  /** Its height follows its content, which may still grow. */
  grows?: boolean;
}

export interface CardPlace {
  rect: Rect;
  /** The frame that makes room, and where to. */
  moved?: { path: NodePath; rect: Rect };
}

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const fillsSlide = (rect: Rect): boolean => rect.w >= SLIDE_WIDTH && rect.h >= SLIDE_HEIGHT;
const middle = (rect: Rect): number => rect.x + rect.w / 2;
const centred = ({ w, h }: { w: number; h: number }): Rect => ({ x: (SLIDE_WIDTH - w) / 2, y: (SLIDE_HEIGHT - h) / 2, w, h });

/** The room an object takes: a narrow column of text may still run on to the foot of the slide. */
function claimed({ rect, grows }: SlideObject): Rect {
  return grows && rect.y > 128 && rect.w < 640 ? { ...rect, h: Math.max(rect.h, SLIDE_HEIGHT - rect.y) } : rect;
}

/** Whether nothing is on the slide but places waiting for content. */
export function awaitsContent(slide: Slide): boolean {
  const waiting = (node: SlideNode): boolean => {
    if (node.kind === 'box') return !node.artifact && node.children.every(waiting);
    if (node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox') return !nodeText(node).trim();
    return node.kind === 'image' && !node.src && !node.video;
  };
  return slide.children.every(waiting);
}

/** Where a new frame goes among `objects`. */
export function placeFrame(objects: readonly SlideObject[]): CardPlace {
  const live = objects.filter((object) => object.live);
  const taken = objects.filter((object) => !fillsSlide(object.rect));
  const free = (rect: Rect, but?: SlideObject): boolean =>
    rect.x >= EDGE && rect.y >= EDGE && rect.x + rect.w <= SLIDE_WIDTH - EDGE && rect.y + rect.h <= SLIDE_HEIGHT - EDGE
    && taken.every((object) => object === but || !overlap(rect, claimed(object)));

  const centre = centred(FRAME_SIZES[0]);
  if (live.every((object) => !overlap(centre, object.rect))) return { rect: centre };

  const artifacts = live.filter((object) => object.live === 'artifact');
  const only = artifacts.length === 1 ? artifacts[0]! : undefined;
  const split = only && !only.locked && !fillsSlide(only.rect) && Math.abs(middle(only.rect) - SLIDE_WIDTH / 2) <= 1
    && (only.rect.w >= FRAME_SIZES[0].w || only.rect.h >= FRAME_SIZES[0].h);
  const beside = (kept: Rect): CardPlace | undefined => {
    const right = { ...HALF, x: RIGHT_HALF, y: heightFor(only!.rect.y, HALF.h) };
    return free(kept, only) && free(right, only) ? { rect: right, moved: { path: only!.path, rect: kept } } : undefined;
  };

  // A tall, narrow frame (a phone screen) only moves over: made smaller it could not be read.
  if (split && only.rect.h > only.rect.w && only.rect.w <= HALF.w) {
    const place = beside({ ...only.rect, x: LEFT_HALF + Math.round((HALF.w - only.rect.w) / 2) });
    if (place) return place;
  }
  for (const size of FRAME_SIZES) {
    for (const { rect: next } of live) {
      const y = heightFor(next.y, size.h);
      const found = [
        { ...size, x: next.x + next.w + GAP, y },
        { ...size, x: next.x - GAP - size.w, y },
        { ...size, x: next.x, y: next.y + next.h + GAP },
      ].find((rect) => free(rect));
      if (found) return { rect: found };
    }
  }
  const halves = split ? beside({ ...HALF, x: LEFT_HALF, y: heightFor(only.rect.y, HALF.h) }) : undefined;
  if (halves) return halves;

  // No room: on top of the others, a step down from any that sits in the same place.
  const inWay = artifacts.filter((object) => !fillsSlide(object.rect));
  const steps = [0, 1, 2].map((n) => n * STEP);
  const step = steps.find((by) => inWay.every((object) => Math.abs(middle(object.rect) - middle(centre) - by) >= STEP / 2)) ?? 0;
  return { rect: { ...centre, x: centre.x + step, y: centre.y + step } };
}

/** Level with the frame next to it, as far as a frame this high stays on the slide. */
function heightFor(y: number, h: number): number {
  return Math.max(EDGE, Math.min(y, SLIDE_HEIGHT - EDGE - h));
}
