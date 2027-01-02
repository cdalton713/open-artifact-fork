/** The live artifacts of a show: which slides keep theirs open, and which of them the show walks step by step. */

import type { Slide } from '@openartifactsai/slides-core';
import { WALKED_PARAM } from '@openartifactsai/editor-kit/show-steps';
import { bareAddress, cardAt, previewAllowed, wholeSlideArtifact } from './cards.ts';

/** Whether an object of the slide shows an artifact live. */
export const hasLiveFrame = (slide: Slide): boolean => previewAllowed(slide) && slide.children.some((_, i) => cardAt(slide, [i])?.artifact.live);

/** The slide whose live artifacts open while the one at `index` is still on screen. */
export function slideAhead(slides: readonly Slide[], index: number, repeats: boolean): Slide | undefined {
  const [now, next] = [slides[index], slides[index + 1] ?? (repeats ? slides[0] : undefined)];
  return now && next && next.id !== now.id && previewAllowed(now) && hasLiveFrame(next) ? next : undefined;
}

/**
 * Whether the show walks a deck that fills the slide at `index`, which has `steps` of its own. Not when it has any, or a
 * time, nor beside a slide that shows the same deck: a deck laid out over several slides, one of its places on each.
 */
export function walksDeck(slides: readonly Slide[], index: number, steps: number): boolean {
  const slide = slides[index];
  const card = slide && wholeSlideArtifact(slide);
  if (!card || slide.advance || steps > 0) return false;
  return [index - 1, index + 1].every((at) => {
    const beside = slides[at] && wholeSlideArtifact(slides[at]);
    return !beside || bareAddress(beside.href) !== bareAddress(card.href);
  });
}

/** The address of a deck the show walks: its page listens to the page around it. */
export function walkedAddress(frame: string): string {
  const url = new URL(frame);
  url.searchParams.set(WALKED_PARAM, '1');
  return url.href;
}

/** What a slide in the page is there for: on its way out, on screen, or opening ahead of its turn. */
export type ShowPart = 'leaving' | 'current' | 'ahead';
export interface MountedSlide { slide: Slide; part: ShowPart; key: string }

/**
 * The slides to mount, in the order they stand in. A frame loads again when its element is replaced or moved, so a slide
 * with live artifacts is one element from the time it opens ahead until it has left, in the deck's order. Any other
 * slide leaves as a copy of its own, and so does one with motion: the copy is drawn the way it was left.
 */
export function mountedSlides(slides: readonly Slide[], current: Slide, { leaving, ahead }: { leaving?: Slide; ahead?: Slide }): MountedSlide[] {
  const place = new Map(slides.map((slide, i) => [slide.id, i]));
  const keeps = leaving && hasLiveFrame(leaving) && !leaving.motion && leaving.id !== current.id;
  const kept: MountedSlide[] = [{ slide: current, part: 'current', key: current.id }];
  if (keeps) kept.push({ slide: leaving, part: 'leaving', key: leaving.id });
  if (!leaving && ahead && ahead.id !== current.id) kept.push({ slide: ahead, part: 'ahead', key: ahead.id });
  kept.sort((a, b) => (place.get(a.key) ?? -1) - (place.get(b.key) ?? -1));
  return leaving && !keeps ? [{ slide: leaving, part: 'leaving', key: `leaving ${leaving.id}` }, ...kept] : kept;
}
