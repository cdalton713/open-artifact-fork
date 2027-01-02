/** What the stage shows right now, for commands that go by the drawn size of an element. */

import { nodeAt, rotationOf, type NodePath, type Rect, type ReplacedPlace, type ShownPicture, type Slide } from '@openartifactsai/slides-core';
import { elementOf, hostRect, measureBox } from '../components/stage/geometry.ts';
import type { ResizeMember } from '../lib/multi-resize.ts';
import type { DrawnBoxes } from '../lib/replace-selection.ts';
import { stageScale, useView } from '../state/view.ts';

/** The slide as the stage draws it. */
export function stageRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-open-artifacts-stage] [data-open-artifacts-slide]');
}

/** The slide `id` as the stage draws it; null when another slide is there. */
export function stageSlide(id: string | null): HTMLElement | null {
  const root = stageRoot();
  return root?.dataset.openArtifactsSlide === id ? root : null;
}

/** The elements at `paths` with their boxes as the stage draws them, in slide coordinates; none when one is not drawn. */
export function drawnPlaces(slide: Slide, paths: readonly NodePath[]): ResizeMember[] {
  const root = stageSlide(slide.id);
  const scale = stageScale(useView.getState());
  const places = paths.flatMap((path) => {
    const el = root && elementOf(root, path);
    const node = nodeAt(slide, path);
    if (!el || !node) return [];
    const { rotation, ...rect } = measureBox(root, el, scale, rotationOf(node));
    return [{ path, rect, rotation, host: hostRect(root, slide, path, scale) }];
  });
  return places.length === paths.length ? places : [];
}

/** The unrotated box of the element at `path`, in slide coordinates; null when it is not drawn. */
export function drawnRect(slide: Slide, path: NodePath): Rect | null {
  return drawnPlaces(slide, [path])[0]?.rect ?? null;
}

/** The box of the element at `path` as the stage draws it, in its host's coordinates. */
export function drawnBox(slide: Slide, path: NodePath): Rect | null {
  return placeInHost(slide, path)?.box ?? null;
}

function placeInHost(slide: Slide, path: NodePath): ReplacedPlace | null {
  const [drawn] = drawnPlaces(slide, [path]);
  if (!drawn?.host) return null;
  const { rect, host } = drawn;
  return { box: { x: rect.x - host.x, y: rect.y - host.y, w: rect.w, h: rect.h }, parent: { w: host.w, h: host.h } };
}

/** The size the picture at `path` is drawn at and the size of its file; null while it has not loaded. */
export function shownPicture(slide: Slide, path: NodePath): ShownPicture | null {
  const root = stageSlide(slide.id);
  const frame = root && elementOf(root, path);
  const img = frame?.querySelector('img');
  if (!frame || !img?.complete || !img.naturalWidth || !img.naturalHeight) return null;
  return { w: frame.offsetWidth, h: frame.offsetHeight, natural: { w: img.naturalWidth, h: img.naturalHeight } };
}

/** Measures elements of `slide` as the stage draws them, each in its container. */
export function drawnBoxes(slide: Slide): DrawnBoxes {
  return { place: (path) => placeInHost(slide, path), picture: (path) => shownPicture(slide, path) };
}

/** Where layout puts the element at `path` in its host, before any shift or turn. */
export function laidOutBox(root: HTMLElement | null, path: NodePath): Rect | null {
  const el = root && elementOf(root, path);
  return el instanceof HTMLElement ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null;
}
