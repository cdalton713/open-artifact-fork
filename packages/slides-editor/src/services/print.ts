/**
 * Printing the deck: every slide that is not skipped, at full size, one to a
 * page, through the browser's print dialog. Only the slides print; the editor
 * around them does not, whether the dialog was opened from here or from the
 * browser's own menu.
 */

import { uiText } from '../i18n/locale.ts';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { SLIDE_HEIGHT, SLIDE_WIDTH, withoutStarterWords, type Slide } from '@openartifactsai/slides-core';
import { deckOrder, useDeck } from '../state/deck.ts';
import { assertMayExport, mayExportHere } from '@openartifactsai/editor-kit';
import { holdsLiveArtifact, takeForPrint, withKeptPictures } from './live-pictures.ts';
import { maybeSession, resolveSrc } from './session.ts';
import { fontsReady } from '../render/fonts.ts';
import { drawingsReady } from '../render/drawn-picture.ts';
import { embedStillsReady } from '../render/embed-still.ts';
import { withStillPictures } from '../render/still-pictures.ts';
import { paperStyles } from '../lib/print-papers.ts';
import { useView } from '../state/view.ts';
import { PrintDeck } from '../components/PrintDeck.tsx';

export const PRINT_LOADING = uiText('This is still loading. You can print when it\u2019s done.');
export const PRINT_NOTHING = uiText('This can\u2019t be printed as it is. You may be able to export a PDF instead.');

const ROOT_ID = 'open-artifacts-print';
/** How long after the person asked the dialog opens at the latest, with what has loaded: browsers refuse one asked for much earlier. */
const DIALOG_WAIT_MS = 3500;
const DIALOG_WAIT_LIVE_MS = 4200;
/** What is left of that for drawing the pictures of live artifacts that came in time. */
const DRAW_MS = 300;
/** Most slides drawn on the spot when the browser starts to print by itself. */
const ON_THE_SPOT_MAX = 400;

// The deck's aspect ratio is applied after the module loads.
const printStyles = (): string =>
  `#${ROOT_ID}{position:fixed;left:-100000px;top:0;pointer-events:none}` +
  `@media print{@page{size:${SLIDE_WIDTH}px ${SLIDE_HEIGHT}px;margin:0}` +
  `html,body{margin:0!important;padding:0!important;background:#fff!important;overflow:visible!important;height:auto!important}` +
  `body>:not(#${ROOT_ID}){display:none!important}` +
  `#${ROOT_ID}{position:static!important;left:auto!important}` +
  `#${ROOT_ID}>[data-print-slide]{print-color-adjust:exact;-webkit-print-color-adjust:exact}}` +
  paperStyles(SLIDE_WIDTH, SLIDE_HEIGHT, `#${ROOT_ID}>[data-print-slide]`);

/** Why the deck can't be printed now, or null when it can. */
export function printRefusal(): string | null {
  const deck = useDeck.getState();
  if (deck.status !== 'ready') return PRINT_LOADING;
  if (typeof window.print !== 'function') return uiText('This browser cannot print slides. Download the deck as a PDF instead.');
  return printableSlides().length === 0 ? PRINT_NOTHING : null;
}

/** The slides that print, in order. */
function printableSlides(): { id: string; slide: Slide }[] {
  const deck = useDeck.getState();
  return deckOrder(deck).flatMap((id) => {
    const entry = deck.slides[id];
    return entry && !entry.held && !entry.slide.hidden ? [{ id, slide: withoutStarterWords(entry.slide) }] : [];
  });
}

const frames = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Waits until the pictures in `root` have loaded (or failed). */
async function picturesLoaded(root: HTMLElement): Promise<void> {
  await Promise.all([...root.querySelectorAll('img')].map(async (img) => {
    if (!img.complete) await new Promise<void>((done) => {
      img.addEventListener('load', () => done(), { once: true });
      img.addEventListener('error', () => done(), { once: true });
    });
    await img.decode?.().catch(() => {});
  }));
}

/** Waits for `work`, but no longer than until `end` (by `performance.now()`). */
async function until(end: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<void>((done) => { timer = setTimeout(done, Math.max(0, end - performance.now())); })]);
  } finally {
    clearTimeout(timer);
  }
}

let printing = false;

/** Puts what prints into the page: out of sight on screen, alone on paper. */
function mountSheet(): { host: HTMLElement; draw(slides: ReturnType<typeof printableSlides>): void; remove(): void } {
  const style = document.createElement('style');
  style.textContent = printStyles();
  const host = document.createElement('div');
  host.id = ROOT_ID;
  host.setAttribute('aria-hidden', 'true');
  document.head.append(style);
  document.body.append(host);
  const root = createRoot(host);
  return {
    host,
    draw: (slides) => root.render(createElement(PrintDeck, { slides })),
    remove() {
      root.unmount();
      host.remove();
      style.remove();
    },
  };
}

/** Opens the print dialog with the deck's slides. Returns the reason when it can't. */
export async function printDeck(): Promise<string | null> {
  const refusal = printRefusal();
  if (printing) return uiText('A print job is already in progress.');
  if (refusal !== null) return refusal;
  printing = true;
  const asked = performance.now();
  const { host, draw, remove } = mountSheet();
  let stopped = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const done = (): void => {
    if (stopped) return;
    stopped = true;
    clearTimeout(fallback);
    window.removeEventListener('afterprint', done);
    window.removeEventListener('pagehide', done);
    remove();
    printing = false;
  };
  try {
    await assertMayExport(maybeSession()?.downloads);
    const slides = printableSlides();
    const end = asked + (slides.some(holdsLiveArtifact) ? DIALOG_WAIT_LIVE_MS : DIALOG_WAIT_MS);
    const loaded = async (): Promise<void> => {
      await Promise.all(slides.map(({ slide }) => withStillPictures(slide, resolveSrc)));
      if (stopped) return;
      draw(withKeptPictures(slides));
      await frames();
      await Promise.all([fontsReady(), embedStillsReady(host)]);
      await picturesLoaded(host);
      await drawingsReady();
      await picturesLoaded(host);
    };
    await until(end - DRAW_MS, Promise.all([loaded(), takeForPrint(slides)]));
    draw(withKeptPictures(slides));
    await frames();
    await until(end, picturesLoaded(host));
    await frames();
    await assertMayExport(maybeSession()?.downloads);
    window.addEventListener('afterprint', done, { once: true });
    window.addEventListener('pagehide', done, { once: true });
    window.print();
    // A dismissed dialog need not send afterprint. Each attempt owns just its own surface.
    if (!stopped) fallback = setTimeout(done, 1500);
    return null;
  } catch (error) {
    done();
    throw error;
  }
}

/**
 * Whether the browser's own printing gives the slides too. Not during a show,
 * and not where the deck may not be exported.
 */
export function printsSlides(): boolean {
  const here = maybeSession();
  return !!here && mayExportHere(here.viewer.role, here.downloads) && !useView.getState().presenting && printRefusal() === null;
}

/** Until the returned function is called, printing from the browser's menu gives the slides instead of the editor. */
export function watchPrinting(): () => void {
  const watch = new AbortController();
  let sheet: ReturnType<typeof mountSheet> | undefined;
  const clear = (): void => {
    sheet?.remove();
    sheet = undefined;
  };
  const { signal } = watch;
  window.addEventListener('beforeprint', () => {
    if (sheet || printing || !printsSlides()) return;
    const slides = printableSlides();
    if (slides.length > ON_THE_SPOT_MAX) return;
    const made = sheet = mountSheet();
    // The page is copied for the printer as soon as this returns.
    flushSync(() => made.draw(withKeptPictures(slides)));
  }, { signal });
  // Not every browser says when printing is over: the next thing the person does here does.
  for (const over of ['afterprint', 'pointerdown', 'keydown', 'wheel']) {
    window.addEventListener(over, clear, { capture: true, passive: true, signal });
  }
  return () => {
    watch.abort();
    clear();
  };
}
