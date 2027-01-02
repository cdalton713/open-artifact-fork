import { drawScaled } from '@openartifactsai/export-kit';
import type { EmbedNode } from '@openartifactsai/slides-core';
import { betterPhoto, createEmbedPhotos, type EmbedPhotos, type OpenPage, type Photo } from '../lib/embed-photos.ts';
import { createKeptStills, KEPT_QUALITY, KEPT_SCALE, oneColor, STAND_IN_MS, type EmbedPlace, type KeptStill } from '../lib/kept-stills.ts';
import { createStillQueue } from '../lib/still-queue.ts';
import type { EmbedState } from './embed-state.ts';
import { stillScripts } from './still-page.ts';

/** The CSP every embed page runs under: no network, inline code only. */
export const EMBED_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/**
 * For a person who asks for reduced motion: animations run once and are at
 * their end from the start. In a layer, before anything the page itself has.
 */
const REDUCED_MOTION_STYLE =
  '@layer{@media (prefers-reduced-motion:reduce){*,::before,::after{animation-timing-function:step-start!important;animation-iteration-count:1!important}}}';

/** Runs in the embedded page: its scripts can read on the root element whether to hold still. */
function markReducedMotion(): void {
  const query = matchMedia('(prefers-reduced-motion: reduce)');
  const mark = (): void => { document.documentElement.toggleAttribute('data-reduced-motion', query.matches); };
  mark();
  query.onchange = mark;
}

/** The document an embed's iframe loads. `live`: someone watches it; without, it is only there to be photographed. */
export function embedDocument(html: string, { live = false }: { live?: boolean } = {}): string {
  const still = live ? `<style>${REDUCED_MOTION_STYLE}</style><script>(${markReducedMotion.toString()})()<\/script>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EMBED_CSP}">${still}<style>html,body{margin:0;background:transparent}</style></head><body>${html}</body></html>`;
}

/** On the frame of a page that is only there to be photographed. */
export const STILL_FRAME = 'data-open-artifacts-still-frame';
/** What a loaded page has to draw itself, ms. Counted out here: a browser is slow with the timers of a page it has just opened. */
const DRAWS_MS = 250;
/** The longest one picture may take, ms: its page loads, and its fonts and pictures. */
const SHOT_MS = 6000;
/** The longest a page is open for its pictures, ms. */
const PAGE_MS = 8000;
/** How long a picture may take when it is tried again with nothing else drawing. */
const RETAKE_MS = 10_000;
const MAX_STILL_BYTES = 16 * 1024 * 1024;

/** Keeps a page from taking the focus by itself, in browsers that know it. */
const FOCUS_POLICY = 'focus-without-user-activation';
const knowsFocusPolicy = (): boolean => (document as Document & { featurePolicy?: { features(): string[] } }).featurePolicy?.features().includes(FOCUS_POLICY) ?? false;

/** Opens the page at layout size, so responsive embeds match their on-stage appearance. */
function openPage(html: string, width: number, height: number, state: EmbedState | undefined, patient: boolean): OpenPage<Blob> {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  if (knowsFocusPolicy()) frame.allow = `${FOCUS_POLICY} 'none'`;
  frame.setAttribute(STILL_FRAME, '');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Within the window, though unseen: a browser all but stops the timers and frames of a sandboxed page outside it.
  Object.assign(frame.style, { position: 'fixed', left: '0', top: '0', border: '0', opacity: '0', pointerEvents: 'none', width: width + 'px', height: height + 'px' });
  const channel = new MessageChannel();
  let answer: (picture: Blob | null) => void = () => undefined;
  channel.port1.onmessage = (event) => {
    const blob: unknown = event.data;
    answer(blob instanceof Blob && blob.type === 'image/png' && blob.size <= MAX_STILL_BYTES ? blob : null);
  };
  const drawn = new Promise<void>((resolve) => {
    frame.onload = () => {
      frame.onload = null;
      if (state) frame.contentWindow?.postMessage(state, '*');
      frame.contentWindow?.postMessage('capture', '*', [channel.port2]);
      setTimeout(resolve, DRAWS_MS);
    };
  });
  const close = (): void => {
    clearTimeout(timer);
    answer(null);
    channel.port1.close();
    channel.port2.close();
    frame.remove();
  };
  const timer = setTimeout(close, patient ? PAGE_MS + RETAKE_MS : PAGE_MS);
  frame.srcdoc = embedDocument(`${stillScripts()}${html}`);
  document.body.append(frame);
  // A tab out of sight lays nothing out until it is asked to: the page would be of no size.
  void frame.offsetWidth;
  return {
    async shoot(atRest) {
      const late = setTimeout(() => answer(null), patient ? RETAKE_MS : SHOT_MS);
      const picture = await new Promise<Blob | null>((resolve) => {
        answer = resolve;
        if (frame.isConnected) void drawn.then(() => channel.port1.postMessage(atRest));
        else resolve(null);
      });
      clearTimeout(late);
      return picture;
    },
    close,
  };
}

const LOOK_QUERIES = ['(prefers-color-scheme: dark)', '(forced-colors: active)', '(prefers-reduced-motion: reduce)'];
const lookWatchers = new Set<() => void>();
let stopLooks = (): void => undefined;

/** What a page can see of the screen and the person's settings. */
function pageLook(): string {
  return [devicePixelRatio, ...LOOK_QUERIES.map((query) => matchMedia(query).matches)].join(' ');
}

function watchLook(changed: () => void): () => void {
  if (lookWatchers.size === 0) {
    const tell = (): void => lookWatchers.forEach((watcher) => watcher());
    const queries = LOOK_QUERIES.map((query) => matchMedia(query));
    queries.forEach((query) => query.addEventListener('change', tell));
    window.addEventListener('resize', tell);
    stopLooks = () => {
      queries.forEach((query) => query.removeEventListener('change', tell));
      window.removeEventListener('resize', tell);
    };
  }
  lookWatchers.add(changed);
  return () => {
    if (lookWatchers.delete(changed) && lookWatchers.size === 0) stopLooks();
  };
}

let held = (): boolean => document.visibilityState === 'hidden';

/** Says when no still is begun that nothing waits for. */
export function holdStills(when: () => boolean): void {
  held = when;
}

const queue = createStillQueue({
  now: () => performance.now(),
  later(run, ms) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  held: () => held(),
  working: () => navigator.userActivation?.isActive === true,
});

type EmbedSizes = Map<string, EmbedPhotos<Blob>>;
const taken = new WeakMap<EmbedNode, EmbedSizes>();
/** Stills kept of one embed: the sizes and steps it was last drawn at. */
const STILLS_PER_EMBED = 12;
/** An edit of a slide makes all its embeds anew: one whose page is the same goes on with the stills it had. */
const lastOf = new Map<string, WeakRef<EmbedNode>>();
const MAX_LAST = 50;

function sizesOf(node: EmbedNode): EmbedSizes {
  const known = taken.get(node);
  if (known) return known;
  const before = lastOf.get(node.html)?.deref();
  const sizes: EmbedSizes = (before && taken.get(before)) ?? new Map();
  taken.set(node, sizes);
  if (lastOf.size >= MAX_LAST) for (const [html, ref] of lastOf) if (!ref.deref()) lastOf.delete(html);
  lastOf.set(node.html, new WeakRef(node));
  return sizes;
}

function photosOf(node: EmbedNode, width: number, height: number, state: EmbedState | undefined): EmbedPhotos<Blob> {
  const sizes = sizesOf(node);
  const key = [width, height, state?.scene, state?.step].join(' ');
  const known = sizes.get(key);
  if (known) return known;
  const photos = createEmbedPhotos<Blob>({
    open: (patient) => openPage(node.html, width, height, state, patient),
    queue,
    look: pageLook,
    rest: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  sizes.set(key, photos);
  if (sizes.size > STILLS_PER_EMBED) sizes.delete(sizes.keys().next().value!);
  return photos;
}

/** The still's address, decoded and ready to draw at once. The caller lets go of it. */
export async function embedPicture(node: EmbedNode, width: number, height: number, state: EmbedState | undefined): Promise<string | null> {
  const blob = await photosOf(node, width, height, state).now();
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  await image.decode().catch(() => undefined);
  return url;
}

const kept = createKeptStills();
const smallCopies = new WeakMap<Blob, Promise<string | null>>();

async function drawSmall(blob: Blob, width: number, height: number): Promise<string | null> {
  const bitmap = await createImageBitmap(blob);
  const canvas = drawScaled(bitmap, width, height, KEPT_SCALE, { smoothing: 'high' });
  bitmap.close();
  const context = canvas?.getContext('2d');
  if (!canvas || !context) return null;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  if (oneColor(data)) return null;
  const url = canvas.toDataURL('image/webp', KEPT_QUALITY);
  // A browser that writes no WebP answers with a PNG.
  if (url.startsWith('data:image/webp') || data.some((value, i) => i % 4 === 3 && value < 255)) return url;
  return canvas.toDataURL('image/jpeg', KEPT_QUALITY);
}

function smallCopy(blob: Blob, width: number, height: number): Promise<string | null> {
  const copy = smallCopies.get(blob) ?? drawSmall(blob, width, height).catch(() => null);
  smallCopies.set(blob, copy);
  return copy;
}

const restListeners = new Set<(slideId: string) => void>();

/** Hears of each slide with an embed that looks different at rest than it did just after it had opened. */
export function onStillAtRest(listener: (slideId: string) => void): () => void {
  restListeners.add(listener);
  return () => restListeners.delete(listener);
}

function placeOf(holder: HTMLElement, slideId: string): EmbedPlace {
  const embeds = Array.from(holder.closest('[data-open-artifacts-slide]')?.querySelectorAll('[data-open-artifacts-kind="embed"]') ?? [holder]);
  return { slideId, index: embeds.indexOf(holder), count: embeds.length };
}

/** A mounted still. The picture on show stays until the one of the next state is ready. */
export interface EmbedStill {
  show(state: EmbedState | undefined): void;
  stop(): void;
}

/** Whether the still of each holder is there, asked for by a print, an export or a snapshot. */
const pending = new WeakMap<HTMLElement, () => Promise<boolean>>();
/** Draws the still of a holder once more. */
const retakes = new WeakMap<HTMLElement, () => void>();

/**
 * A thumbnail and an export share the same still at the same layout size. `slideId`, for a thumbnail that stays on
 * show while the deck is edited: its stills take turns, the page is photographed at rest too, and until then the old
 * picture of a changed page stays.
 */
export function mountEmbedStill(holder: HTMLElement, node: EmbedNode, state: EmbedState | undefined, slideId?: string): EmbedStill {
  let image: HTMLImageElement | undefined;
  let request = 0;
  let width = -1, height = -1;
  let photos: EmbedPhotos<Blob> | undefined;
  let standIn: KeptStill | null = null;
  let stopWaiting: () => void = () => undefined;
  let stopWatching: () => void = () => undefined;
  function update(): void {
    if (width === holder.offsetWidth && height === holder.offsetHeight) return;
    width = holder.offsetWidth;
    height = holder.offsetHeight;
    draw();
  }
  function display(url: string): void {
    if (!image) {
      image = new Image();
      image.alt = '';
      image.style.cssText = 'width:100%;height:100%;display:block';
      holder.append(image);
    } else URL.revokeObjectURL(image.src);
    image.src = url;
    holder.classList.remove('open-artifacts-embed-still');
  }
  function clear(): void {
    if (image) { URL.revokeObjectURL(image.src); image.remove(); }
    image = undefined;
    holder.classList.add('open-artifacts-embed-still');
  }
  function draw(patient = false): void {
    const current = ++request;
    stopWatching();
    if (!width || !height) return void pending.set(holder, async () => false);
    photos = photosOf(node, width, height, state);
    if (slideId !== undefined) return drawInTurn(photos, slideId);
    const shown = photos.now(patient).then(blob => {
      if (current !== request || !blob) return false;
      display(URL.createObjectURL(blob));
      return true;
    });
    pending.set(holder, () => shown);
  }
  function drawInTurn(from: EmbedPhotos<Blob>, slide: string): void {
    const current = request;
    const place = placeOf(holder, slide);
    let shown: Blob | undefined;
    const show = (photo: Photo<Blob>): void => {
      if (standIn?.html === node.html && !betterPhoto(photo, standIn)) return;
      standIn = null;
      stopWaiting();
      shown = photo.picture;
      display(URL.createObjectURL(shown));
      const { atRest, look } = photo;
      void smallCopy(shown, width, height).then(url => {
        if (url && current === request) kept.keep(place, { url, html: node.html, atRest, look });
      });
    };
    const best = from.best();
    if (best) show(best);
    else if (!image && (standIn = kept.standIn(place, node.html))) {
      display(standIn.url);
      if (standIn.html !== node.html) {
        const old = standIn;
        const timer = setTimeout(() => {
          kept.drop(place, old);
          if (standIn === old) clear();
          standIn = null;
        }, STAND_IN_MS);
        stopWaiting = () => clearTimeout(timer);
      }
    }
    stopWatching = from.watch(photo => {
      const before = shown && smallCopy(shown, width, height);
      show(photo);
      if (!photo.atRest) return;
      void Promise.all([before, smallCopy(photo.picture, width, height)]).then(([was, is]) => {
        // A picture of one color has no small copy: two of them may differ.
        if (was !== is || is === null) restListeners.forEach(listener => listener(slide));
      });
    });
    pending.set(holder, async () => (await from.now()) !== null);
  }
  update();
  retakes.set(holder, () => draw(true));
  const observer = new (holder.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver)(update);
  observer.observe(holder);
  const stopLook = slideId === undefined ? undefined : watchLook(() => photos?.review());
  return {
    show(next) {
      if (next?.step === state?.step && next?.scene === state?.scene) return;
      state = next;
      draw();
    },
    stop() {
      request++;
      observer.disconnect();
      stopLook?.();
      stopWaiting();
      stopWatching();
      clear();
      pending.delete(holder);
      retakes.delete(holder);
    },
  };
}

/** Let the same print and export barrier wait for the code frame's actual pixels. */
export function mountFrameStill(holder: HTMLElement, capture: Promise<string | null>, alt: string): () => void {
  const image = holder.ownerDocument.createElement('img');
  image.alt = alt;
  image.style.cssText = 'width:100%;height:100%;display:block;object-fit:fill';
  let active = true;
  const shown = capture.then(async url => {
    if (!active || !url) return false;
    image.src = url;
    await image.decode();
    if (active) holder.append(image);
    return active;
  }).catch(() => false);
  pending.set(holder, () => shown);
  return () => {
    active = false;
    image.remove();
    pending.delete(holder);
  };
}

/** HTML keeps regular embeds live. Code frames still need their captured image. */
export async function embedStillsReady(root: HTMLElement, requireAll = true): Promise<boolean[]> {
  const holders = root.querySelectorAll<HTMLElement>('[data-open-artifacts-kind="embed"]');
  return Promise.all(Array.from(holders, holder => pending.get(holder)?.() ?? !requireAll));
}

/**
 * Tries the stills that could not be taken once more, one at a time: a page that was late among others often draws
 * alone. The place of one that still cannot be taken is left empty. True when none is missing.
 */
export async function retakeStills(root: HTMLElement, signal?: AbortSignal): Promise<boolean> {
  let complete = true;
  for (const holder of root.querySelectorAll<HTMLElement>('[data-open-artifacts-kind="embed"]')) {
    if (await (pending.get(holder)?.() ?? true)) continue;
    if (!signal?.aborted) retakes.get(holder)?.();
    if (await pending.get(holder)?.()) continue;
    holder.classList.remove('open-artifacts-embed-still');
    complete = false;
  }
  return complete;
}
