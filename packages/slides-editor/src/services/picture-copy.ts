/**
 * The picture that joins a copy on the clipboard, for apps that take one. The
 * words and the objects are there first; a picture that cannot be drawn whole,
 * or not in time, leaves them as they are.
 */

import { blobToDataUrl, canvasBlob } from '@openartifactsai/export-kit';
import { canWriteClipboard, writeClipboard } from '@openartifactsai/editor-kit';
import { nodeAt, type ImageNode, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { elementOf, measure } from '../components/stage/geometry.ts';
import { hasPicture, holdsLetters, isSeeThrough, looksLikeFile, pictureArea, pictureScale, pictureSlide, pictureWait, shownPart, type PictureSlide } from '../lib/copied-picture.ts';
import type { RenderOptions } from '../render/SlideView.tsx';
import { useDeck } from '../state/deck.ts';
import { mountSlide, slidePicture, type CaptureContext, type PictureOptions } from './capture.ts';
import { AssetCache } from './export/assets.ts';
import { deckFontCss, deckText } from './export/fonts.ts';
import { stageSlide } from './stage-measure.ts';
import { buildPhases, buildSteps } from './present.ts';
import { maybeSession, resolveSrc } from './session.ts';

export interface CopiedPicture {
  draw: () => Promise<Blob | null>;
  /** It is all there is to the copy: the words go into its `alt`. */
  alone?: true;
}

/** Slower typefaces are drawn with their fallbacks. */
const FONT_WAIT = 1000;
const MOST_FONT_BYTES = 32 * 1024 * 1024;

const isSlideLevel = (el: Element): boolean => el.matches('[data-open-artifacts-path]:not([data-open-artifacts-path*="."])');

function cutsOff(frame: Element, box: Element): boolean {
  const [outer, inner] = [frame.getBoundingClientRect(), box.getBoundingClientRect()];
  return Math.min(inner.left - outer.left, inner.top - outer.top, outer.right - inner.right, outer.bottom - inner.bottom) < -1;
}

/** Whether nothing from `from` up to the slide-level object it is in changes or hides part of `box`. */
function isShownPlainly(box: Element, from: Element | null): boolean {
  for (let el = from; el; el = isSlideLevel(el) ? null : el.parentElement) {
    const { filter, opacity, visibility, overflow } = getComputedStyle(el);
    if (filter !== 'none' || opacity === '0' || visibility !== 'visible') return false;
    if (overflow !== 'visible' && cutsOff(el, box)) return false;
  }
  return true;
}

/** The shown part of a picture, taken from the picture on the stage now, as it may be about to be cut. Undefined when the slide changes how it looks. */
function pictureFromStage(node: ImageNode, frame: HTMLElement): CopiedPicture | undefined {
  const image = frame.querySelector('img');
  const box = { w: frame.clientWidth, h: frame.clientHeight };
  if (!image?.complete || image.naturalWidth === 0 || box.w * box.h === 0) return undefined;
  if (!looksLikeFile(node, image.src) || !isShownPlainly(frame, frame)) return undefined;
  const { from, w, h } = shownPart(node, box, { w: image.naturalWidth, h: image.naturalHeight });
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')?.drawImage(image, from.x, from.y, from.w, from.h, 0, 0, w, h);
  return { draw: () => canvasBlob(canvas, 'image/png'), alone: true };
}

/** Hides everything drawn under `el` but `shown`. */
function hideOthers(el: Element, shown: readonly HTMLElement[]): void {
  for (const child of el.children) {
    if (!(child instanceof HTMLElement || child instanceof SVGElement)) continue;
    if (shown.some((one) => one === child)) {
      if (!child.closest('.open-artifacts-build-hidden')) child.style.setProperty('visibility', 'visible', 'important');
    } else if (shown.some((one) => child.contains(one))) {
      child.style.setProperty('visibility', 'hidden', 'important');
      hideOthers(child, shown);
    } else child.style.setProperty('opacity', '0', 'important');
  }
}

/** `el` and what it lets show past its edges. */
const drawnParts = (el: Element): Element[] => [el, ...(getComputedStyle(el).overflow === 'visible' ? [...el.children].flatMap(drawnParts) : [])];

/** Leaves only the copied objects, on the page or on nothing, and says which part of the slide they take up. */
function isolate(root: HTMLElement, { paths, paper }: PictureSlide, seeThrough: boolean): PictureOptions | null {
  const drawn = (at: readonly NodePath[]): HTMLElement[] => at.flatMap((path) => elementOf(root, path) ?? []);
  const copied = drawn(paths);
  hideOthers(root, [...copied, ...drawn(paper)]);
  if (seeThrough) root.style.setProperty('background', 'transparent', 'important');
  const area = pictureArea(copied.flatMap(drawnParts).map((el) => measure(root, el, 1)));
  return area && { area, scale: pictureScale(area) };
}

/** Draws a slide off screen the way `part` asks. Null when a picture or an embed on it cannot be read. */
async function drawSlide(slide: Slide, builds: RenderOptions['builds'], part: (root: HTMLElement) => PictureOptions | null): Promise<Blob | null> {
  const lost: string[] = [];
  const { faces } = useDeck.getState().index;
  const assets = new AssetCache(resolveSrc);
  const context: CaptureContext = {
    resolveSrc,
    assets,
    faces,
    fontCss: '',
    onMissingEmbed: () => lost.push('embed'),
    onMissingPicture: (src) => lost.push(src),
    onMissingTextPicture: (reason) => lost.push(reason),
  };
  const mounted = await mountSlide(slide, context, true, { builds, fontTimeout: FONT_WAIT });
  try {
    const options = part(mounted.root);
    if (!options || lost.length) return null;
    if (holdsLetters(slide.children)) context.fontCss = (await deckFontCss(faces, { text: deckText([slide]), assets, maxBytes: MOST_FONT_BYTES })).css;
    const { blob } = await slidePicture(mounted, context, options);
    return lost.length ? null : blob;
  } finally {
    mounted.dispose();
  }
}

/** The picture of a whole slide, as it is before anything on it is played. */
export const pictureOfSlide = (slide: Slide): CopiedPicture => ({ draw: () => drawSlide(slide, undefined, () => ({ scale: 1 })) });

/** The picture of objects of the slide on the stage, once everything on it has been played. Undefined when their words are enough. */
export function pictureOfObjects(slide: Slide, paths: readonly NodePath[]): CopiedPicture | undefined {
  const nodes = paths.flatMap((path) => nodeAt(slide, path) ?? []);
  const stage = stageSlide(slide.id);
  const [first] = nodes;
  if (first?.kind === 'image' && nodes.length === 1) {
    if (first.video) return undefined;
    const frame = stage && elementOf(stage, paths[0]!);
    const picture = frame && pictureFromStage(first, frame);
    if (picture) return picture;
  }
  if (!hasPicture(nodes)) return undefined;
  for (const path of paths) {
    if (path.length === 1) continue;
    const el = stage && elementOf(stage, path);
    if (!el || !isShownPlainly(el, el.parentElement)) return undefined;
  }
  const seeThrough = isSeeThrough(nodes, resolveSrc);
  const cut = pictureSlide(slide, paths, seeThrough);
  const steps = buildSteps(slide);
  const played = buildPhases(slide, steps, steps.length, false);
  const builds = new Map(cut.places.flatMap((place, i) => {
    const phase = played.get(place);
    return phase ? [[i, phase] as const] : [];
  }));
  return { draw: () => drawSlide(cut.slide, builds, (root) => isolate(root, cut, seeThrough)) };
}

/** The last picture asked for beside words: the next one starts when it is done, or has had its time. */
let underway: Promise<unknown> = Promise.resolve();

/** What is on the clipboard already. */
export interface CopiedWords {
  text: string;
  /** The copy as HTML that shows the picture at `src`. */
  markup: (src: string) => string;
  /** Nothing else has been copied since. */
  isLatest: () => boolean;
}

/** Puts the picture on the clipboard with a copy just written there. Call it in the copy event. */
export function addPicture(picture: CopiedPicture, { text, markup, isLatest }: CopiedWords): void {
  const shell = maybeSession()?.shell;
  if (!canWriteClipboard(shell)) return;
  const besideWords = !picture.alone;
  const begun = Date.now();
  const stillWanted = <T>(value: T | null): T => {
    if (value === null || !isLatest() || Date.now() - begun >= pictureWait(document.hasFocus(), besideWords)) throw new Error('This copy has no picture.');
    return value;
  };
  const turn = besideWords ? underway : Promise.resolve();
  const drawn = turn.then(() => stillWanted(picture).draw()).then(stillWanted);
  const page = drawn.then(blobToDataUrl).then((src) => new Blob([markup(stillWanted(src))], { type: 'text/html' }));
  const formats: Record<string, Promise<Blob>> = { 'image/png': page.then(() => drawn), 'text/html': page };
  if (besideWords) {
    underway = Promise.race([page.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, pictureWait(true, true)))]);
    if (text.trim()) formats['text/plain'] = page.then(() => new Blob([text], { type: 'text/plain' }));
  }
  const write = async (): Promise<void> => {
    try {
      await writeClipboard(formats, shell);
    } catch {
      const ready = await Promise.all(Object.entries(formats).map(async ([type, blob]) => [type, await blob] as const));
      stillWanted(ready);
      await writeClipboard(Object.fromEntries(ready), shell);
    }
  };
  const put = (): void => void write().catch(() => undefined);
  for (const format of Object.values(formats)) format.catch(() => undefined);
  if (navigator.vendor.startsWith('Apple')) setTimeout(put);
  else put();
}
