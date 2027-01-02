/**
 * SVG pictures that stand still: on every slide when the person asks for
 * reduced motion, and on a source slide while the show is paused. A slide
 * names its pictures by address, so what is in them is read here, once, and
 * the address of a still copy put in place of the picture's own. A picture
 * that cannot be stilled without losing part of its drawing goes on moving,
 * except on a source slide.
 */

import { useEffect, useMemo, useState } from 'react';
import type { Slide } from '@openartifactsai/slides-core';
import { BLANK_SVG, stillSvgFileUrl } from '@openartifactsai/editor-kit';
import { useReducedMotion } from '@openartifactsai/editor-kit/react';
import { isSourceSlide, loopsForever, pictureObjects, svgCandidates, svgInPlace } from '../lib/slide-pictures.ts';

type Resolve = (src: string) => string;
type Endless = 'whole' | 'none';

/** How many still copies are kept. */
const STILLS_MAX = 128;

/** A picture's still copy: `address` is null when the picture is shown as it is, and unset until it has been read. */
interface Still {
  ready: Promise<void>;
  address?: string | null;
}

const drawings = new Map<string, Promise<string | null>>();
const stills = new Map<string, Still>();

/** What the SVG at `url` holds; null for any other picture, and for one that cannot be read. */
async function readSvg(url: string): Promise<string | null> {
  const written = svgInPlace(url);
  if (written !== null) return written;
  let reading = drawings.get(url);
  if (!reading) {
    reading = fetch(url).then((response) => {
      if (response.ok && response.headers.get('content-type')?.includes('svg')) return response.text();
      void response.body?.cancel();
      return null;
    }).catch(() => {
      drawings.delete(url);
      return null;
    });
    drawings.set(url, reading);
  }
  return reading;
}

/** Also fit for a `url()` written without quotes. */
const cssSafe = (address: string): string => address.replace(/['()]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);

function stillOf(url: string, endless: Endless): Still {
  const key = `${endless} ${url}`;
  let still = stills.get(key);
  if (!still) {
    const made: Still = {
      ready: readSvg(url).then((svg) => {
        const copy = svg && stillSvgFileUrl(svg, '', { endless });
        made.address = copy ? cssSafe(copy) : null;
      }),
    };
    still = made;
  }
  // The one asked for last is dropped last.
  stills.delete(key);
  stills.set(key, still);
  if (stills.size > STILLS_MAX) stills.delete(stills.keys().next().value!);
  return still;
}

const endlessOf = (slide: Slide | undefined): Endless => (slide && isSourceSlide(slide) ? 'none' : 'whole');

/** `resolve`, with still copies in place of the pictures that have one. A design system's drawing not read yet shows as nothing. */
function stilled(resolve: Resolve, endless: Endless): Resolve {
  return (src) => {
    const url = resolve(src);
    const still = stills.get(`${endless} ${url}`);
    return still?.address ?? (still && still.address === undefined && /\.svg$/i.test(src) ? BLANK_SVG : url);
  };
}

/** For a slide drawn once, to be kept as a picture or printed: `resolve` with the still copies already in. */
export async function withStillPictures(slide: Slide, resolve: Resolve): Promise<Resolve> {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) return resolve;
  const copies = svgCandidates(slide).map((src) => stillOf(resolve(src), endlessOf(slide)));
  if (copies.length === 0) return resolve;
  await Promise.all(copies.map((copy) => copy.ready));
  return stilled(resolve, endlessOf(slide));
}

/** `resolve`, giving still copies of `sources` (one to a line); a picture still being read follows when it is ready. */
function useStillCopies(sources: string, endless: Endless, resolve: Resolve): Resolve {
  const [read, setRead] = useState(0);
  const copies = useMemo(() => (sources ? sources.split('\n').map((src) => stillOf(resolve(src), endless)) : []), [sources, endless, resolve]);
  useEffect(() => {
    if (copies.every((copy) => copy.address !== undefined)) return;
    let live = true;
    void Promise.all(copies.map((copy) => copy.ready)).then(() => {
      if (live) setRead((times) => times + 1);
    });
    return () => {
      live = false;
    };
  }, [copies]);
  // `read` is not looked at: each picture read gives another function, so what draws with it draws again.
  return useMemo(() => (sources ? stilled(resolve, endless) : resolve), [sources, endless, resolve, read]);
}

/** How a slide on screen turns its picture references into addresses. `held`: the show is paused on it. */
export function useSlidePictures(slide: Slide, resolve: Resolve, { off = false, held = false }: { off?: boolean; held?: boolean } = {}): Resolve {
  const reduce = useReducedMotion();
  const on = !off && (reduce || (held && isSourceSlide(slide)));
  const sources = useMemo(() => (on ? svgCandidates(slide).join('\n') : ''), [on, slide]);
  return useStillCopies(sources, endlessOf(slide), resolve);
}

/** The address of one picture of `slide` shown in the editor around it. */
export function useShownPicture(src: string | undefined, slide: Slide | undefined, resolve: Resolve): string | undefined {
  const reduce = useReducedMotion();
  const shown = useStillCopies(reduce && src ? src : '', endlessOf(slide), resolve);
  return src && shown(src);
}

/** The pictures that never stop by themselves on the source slides of a show. */
export function useEndlessPictures(slides: readonly Slide[], resolve: Resolve): ReadonlySet<string> {
  const [endless, setEndless] = useState<ReadonlySet<string>>(new Set());
  const sources = useMemo(() => [...new Set(slides.filter(isSourceSlide).flatMap(pictureObjects))].join('\n'), [slides]);
  useEffect(() => {
    if (!sources) return;
    let live = true;
    const found = sources.split('\n').map(async (src) => {
      const svg = await readSvg(resolve(src));
      return svg && loopsForever(svg) ? [src] : [];
    });
    void Promise.all(found).then((each) => {
      if (live) setEndless(new Set(each.flat()));
    });
    return () => {
      live = false;
    };
  }, [sources, resolve]);
  return endless;
}
