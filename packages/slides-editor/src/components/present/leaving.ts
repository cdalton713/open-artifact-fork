/**
 * The slide on its way out is drawn anew under the one coming in. What a
 * fresh copy would start over is taken from the slide as it was left:
 * animations keep the look they had reached, count-ups their number, and
 * embedded pages are pictures instead of pages loading again.
 */

import { useEffect, useRef, type RefObject } from 'react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, pathKey, readPx, walkNodes, type EmbedNode, type Slide } from '@openartifactsai/slides-core';
import { embedState } from '../../render/embed-state.ts';
import { embedPicture } from '../../render/embed-still.ts';

/** Pictures of a slide's embeds, by path key: an address, or a copy of what a code frame had drawn. */
export type EmbedPictures = ReadonlyMap<string, string | HTMLCanvasElement>;

export interface LeavingLook {
  /** Inline styles that hold each animated element where it was, by path key ('' for the slide itself). */
  held: ReadonlyMap<string, string>;
  /** Numbers still counting. */
  counting: ReadonlyMap<string, string>;
  embeds: EmbedPictures;
}

/** What a style sheet's animation can have changed without moving the layout. */
const HELD = ['opacity', 'transform', 'color', 'filter', 'clip-path'];

/** An embed's picture is taken once its slide has settled. */
const SETTLE_MS = 300;

const drawn = (root: HTMLElement, key: string): HTMLElement | null =>
  key === '' ? root.closest<HTMLElement>('[data-open-artifacts-slide]') ?? root : root.querySelector<HTMLElement>(`[data-open-artifacts-path="${key}"]`);

const embedsOf = (slide: Slide): Array<[string, EmbedNode]> => {
  const out: Array<[string, EmbedNode]> = [];
  walkNodes(slide, (node, path) => {
    if (node.kind === 'embed') out.push([pathKey(path), node]);
  });
  return out;
};

const fillsSlide = ({ style }: EmbedNode): boolean => (readPx(style.width) ?? 0) >= SLIDE_WIDTH && (readPx(style.height) ?? 0) >= SLIDE_HEIGHT;

/** A code frame's picture stays through a transition that keeps the slide whole; one that fills the slide always does. */
export function keepsCodeFrame(node: EmbedNode, { magic, finished }: { magic: boolean; finished: boolean }): boolean {
  return fillsSlide(node) || (finished && !magic);
}

/** Takes the look of `slide`, shown in `root`, before it is replaced. */
export function leavingLook(root: HTMLElement, slide: Slide, embeds: ReadonlyMap<string, string>, how: { magic: boolean; finished: boolean }): LeavingLook {
  const held = new Map<string, string>();
  const counting = new Map<string, string>();
  if (slide.motion) {
    for (const { effect } of root.getAnimations({ subtree: true })) {
      const target = effect && 'target' in effect ? (effect.target as HTMLElement | null) : null;
      // Builds are classes; only the slide's own animations are set on the element.
      if (!target?.style?.animationName) continue;
      const key = target.dataset.openArtifactsPath ?? '';
      if (held.has(key)) continue;
      const now = getComputedStyle(target);
      held.set(key, HELD.map((property) => `${property}:${now.getPropertyValue(property)}`).join(';'));
      if (target.childElementCount === 0 && target.textContent) counting.set(key, target.textContent);
    }
  }
  const pictures = new Map<string, string | HTMLCanvasElement>(embeds);
  for (const [key, node] of embedsOf(slide)) {
    if (!node.scene) continue;
    const canvas = keepsCodeFrame(node, how) ? drawn(root, key)?.querySelector('canvas') : null;
    const copy = canvas && copyCanvas(canvas);
    if (copy) pictures.set(key, copy);
  }
  return { held, counting, embeds: pictures };
}

function copyCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const copy = canvas.ownerDocument.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  try {
    copy.getContext('2d')?.drawImage(canvas, 0, 0);
    return copy;
  } catch {
    // Nothing has been drawn on it yet.
    return null;
  }
}

/** Gives the copy on its way out the look taken from the slide. */
export function applyLeavingLook(root: HTMLElement, look: LeavingLook): void {
  for (const [key, css] of look.held) {
    const element = drawn(root, key);
    if (element) element.style.cssText += `;${css}`;
  }
  for (const [key, text] of look.counting) {
    const element = drawn(root, key);
    if (element && element.childElementCount === 0) element.textContent = text;
  }
}

/** Pictures of the embedded pages on the slide shown, as they are at `step`, taken ahead so they are there when it is left. */
export function useEmbedPictures(root: RefObject<HTMLElement | null>, slide: Slide | undefined, step: number, on: boolean): RefObject<ReadonlyMap<string, string>> {
  const pictures = useRef(new Map<string, string>());
  const outgoing = useRef<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!on || !slide) return;
    const taken = new Map<string, string>();
    pictures.current = taken;
    return () => {
      // The slide on its way out still shows them.
      for (const url of outgoing.current.values()) URL.revokeObjectURL(url);
      outgoing.current = taken;
    };
  }, [slide, on]);
  const heard = slide && embedsOf(slide).some(([, node]) => embedState(node, step, undefined)?.step !== undefined) ? step : undefined;
  useEffect(() => {
    if (!on || !slide) return;
    const taken = pictures.current;
    let live = true;
    const timer = setTimeout(() => {
      for (const [key, node] of embedsOf(slide)) {
        const element = node.scene || !root.current ? null : drawn(root.current, key);
        if (!element) continue;
        void embedPicture(node, element.offsetWidth, element.offsetHeight, embedState(node, step, undefined)).then((url) => {
          const old = live ? taken.get(key) : url;
          if (old) URL.revokeObjectURL(old);
          if (url && live) taken.set(key, url);
        });
      }
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [root, slide, heard, on]);
  useEffect(() => () => {
    for (const url of outgoing.current.values()) URL.revokeObjectURL(url);
  }, []);
  return pictures;
}
