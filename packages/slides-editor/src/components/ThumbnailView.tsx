/** A static preview reads the outline, the stylesheet, and the slides up to the one it shows. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createLoadReader } from '@openartifactsai/editor-kit';
import { DECK_PATH, DECK_STYLESHEET_PATH, SLIDE_HEIGHT, SLIDE_WIDTH, parseBackground, parseDeckIndex, resolveOrder, slideIdFromPath, slidePath, type Slide } from '@openartifactsai/slides-core';
import { sheetWithDesignColors } from '../services/design-colors.ts';
import { startSession, resolveSrc } from '../services/session.ts';
import { configureDeck, deckFaces, readSlide } from '../state/deck.ts';
import { chooseCoverSlide } from '../lib/cover.ts';
import { linkedSlide, readSlideLink } from '../lib/slide-link.ts';
import { withoutScenes } from '../lib/without-scenes.ts';
import { SLIDE_CLASS, installSlideStyles } from '../render/css.ts';
import { needsDecode } from '../lib/thumbnail-images.ts';
import { fontsReady, syncDeckFonts } from '../render/fonts.ts';
import { useElementSize } from '../render/SlideView.tsx';
import { ViewedSlide } from './InlineView.tsx';

/** What a preview shows: a slide, or the deck's title when no slide has anything to show. */
interface Preview {
  slide: Slide | null;
  title: string;
}

async function loadPreview(): Promise<Preview | null> {
  const { artifact } = await startSession();
  const reader = createLoadReader();
  const listing = await reader.run('list', () => artifact.list());
  const read = (path: string) => reader.run(path, () => artifact.readText(path));
  const [outline, css] = await Promise.all([
    listing[DECK_PATH] ? read(DECK_PATH) : undefined,
    listing[DECK_STYLESHEET_PATH] ? read(DECK_STYLESHEET_PATH) : undefined,
  ]);
  const { index } = parseDeckIndex(outline);
  const ids = Object.keys(listing).map(slideIdFromPath).filter((id): id is string => !!id);
  const order = resolveOrder(index.order, ids);
  const requested = readSlideLink(location.hash);
  const linked = requested ? linkedSlide(requested, order) : null;
  syncDeckFonts(index.faces, resolveSrc);
  const sheet = await sheetWithDesignColors(css, index, (path) => artifact.readText(path));
  const files: string[] = [];
  const open = async (id: string): Promise<Slide | null> => {
    const text = await read(slidePath(id));
    files.push(text);
    configureDeck(index, sheet, ids, files);
    const result = readSlide(id, text, deckFaces(index));
    return result.held ? null : result.slide;
  };
  const title = index.title.trim() || document.title;
  if (linked) {
    const slide = await open(linked);
    return slide && { slide: withoutScenes(slide), title };
  }
  const cover = await chooseCoverSlide(order, index.cover, open);
  return { slide: cover && withoutScenes(cover), title };
}

/** What shows around the slide in a box of another shape: the slide's own background color. */
function surround(slide: Slide | null): string {
  const background = parseBackground(slide?.style.background ?? '');
  return (background.ok ? background.value.color : undefined) ?? '#fff';
}

/** A deck with nothing on its slides yet: its title, on an empty slide. */
function TitleCover({ title, scale }: { title: string; scale: number }): ReactNode {
  installSlideStyles();
  return (
    <div className="absolute left-1/2 top-1/2 overflow-hidden" style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale, translate: '-50% -50%' }}>
      <div className={SLIDE_CLASS} style={{ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, display: 'grid', placeItems: 'center', padding: 160, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
        <h1 className="line-clamp-3 max-w-full text-center" style={{ overflowWrap: 'anywhere' }}>
          {title}
        </h1>
      </div>
    </div>
  );
}

function imageLoaded(image: HTMLImageElement, signal: AbortSignal): Promise<void> {
  if (image.complete) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => resolve();
    image.addEventListener('load', done, { signal, once: true });
    image.addEventListener('error', done, { signal, once: true });
  });
}

async function waitForImage(image: HTMLImageElement, signal: AbortSignal): Promise<void> {
  image.loading = 'eager';
  await imageLoaded(image, signal);
  if (signal.aborted) return;
  const decode = needsDecode({
    visible: image.checkVisibility?.({ visibilityProperty: true }) !== false,
    width: image.getBoundingClientRect().width,
    dpr: window.devicePixelRatio || 1,
    naturalWidth: image.naturalWidth,
    skip: image.hasAttribute('data-skip-decode'),
    capture: document.documentElement.hasAttribute('data-frame-capture'),
  });
  if (decode) await image.decode().catch(() => undefined);
}

let preview: Promise<Preview | null> | undefined;
export function ThumbnailView(): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const [shown, setShown] = useState<Preview | null>();
  const slide = shown?.slide;
  const scale = size ? Math.min(size.w / SLIDE_WIDTH, size.h / SLIDE_HEIGHT) : 0;
  useEffect(() => {
    let live = true;
    preview ??= loadPreview().catch(() => null);
    void preview.then(result => { if (live) setShown(result); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const parent = box.current;
    if (!parent || shown === undefined || scale <= 0) return;
    const controller = new AbortController();
    const root = document.documentElement;
    const finish = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      root.toggleAttribute('data-thumb-blank', !shown);
      if (slide) root.dataset.thumbPlace = JSON.stringify({ slide: slide.id });
      root.setAttribute('data-thumb-ready', '');
    };
    const timeout = setTimeout(finish, 6000);
    const frame = requestAnimationFrame(() => {
      const pictures = Array.from(parent.querySelectorAll('img'), item => waitForImage(item, controller.signal));
      void Promise.allSettled([fontsReady(), ...pictures]).then(() => {
        clearTimeout(timeout);
        requestAnimationFrame(finish);
      });
    });
    return () => {
      controller.abort();
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
    };
  }, [scale, shown, slide]);
  return (
    <div ref={box} data-open-artifacts-thumbnail="" className="relative h-full overflow-hidden" style={shown ? { backgroundColor: surround(shown.slide) } : undefined} inert>
      {shown && scale > 0 ? slide ? <ViewedSlide slide={slide} scale={scale} capture /> : <TitleCover title={shown.title} scale={scale} /> : null}
    </div>
  );
}
