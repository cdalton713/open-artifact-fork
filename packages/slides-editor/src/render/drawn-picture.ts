/**
 * The pictures of a slide on screen that are SVG files: the pictures such a
 * file names are written into it, since a browser would leave them out. The
 * file is read once its own picture has loaded, so a thumbnail that waits for
 * the viewport still does. What is read goes only into an `<img>`, where
 * nothing in it runs.
 */

import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { flushSync } from 'react-dom';
import { DRAWINGS_KEPT, DrawingPictures, filesNamedIn, svgDataUrl } from '@openartifactsai/editor-kit';
import { blobToDataUrl } from '@openartifactsai/export-kit';
import { artifactFile, notePictureType, svgPicture } from '../lib/svg-files.ts';

const pictures = new DrawingPictures({
  address: (name, drawing) => artifactFile(name, drawing, document.baseURI),
  async read(address) {
    const response = await fetch(address, { credentials: 'same-origin' });
    const picture = response.ok ? await response.blob() : null;
    return picture?.type.startsWith('image/') ? blobToDataUrl(picture) : null;
  },
});

/** Addresses of filled drawings, by the address of the file. */
const shown = new Map<string, string>();
/** Files that hold nothing to fill. */
const plain = new Set<string>();
const reading = new Set<Promise<void>>();

/** Whether the picture `src` names may be one of the artifact's drawings. */
function mayBeDrawing(src: string): boolean {
  return svgPicture(src) !== false && (src.startsWith('data:') || artifactFile(src, document.baseURI, document.baseURI) !== null);
}

/** The media type the picture at `address` came with, where the browser says; empty where it does not. */
function loadedType(address: string): string {
  const loads = performance.getEntriesByName(new URL(address, document.baseURI).href, 'resource');
  const last: PerformanceEntry & { contentType?: string } | undefined = loads.at(-1);
  return last?.contentType ?? '';
}

/** What the drawing `src`, shown at `address`, holds; null for a picture that is none. */
async function readDrawing(src: string, address: string): Promise<string | null> {
  // Reading a photo only to learn that it is one can download it again.
  const known = loadedType(address);
  if (known && !known.startsWith('image/svg+xml')) {
    notePictureType(src, known);
    return null;
  }
  const response = await fetch(address, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(String(response.status));
  const type = response.headers.get('content-type') ?? '';
  notePictureType(src, type);
  if (type.startsWith('image/svg+xml')) return response.text();
  void response.body?.cancel();
  return null;
}

/** The addresses of the artifact's pictures that the picture `src`, shown at `address`, names inside it. */
export async function picturesInDrawing(src: string, address: string): Promise<string[]> {
  const text = mayBeDrawing(src) ? await readDrawing(src, address).catch(() => null) : null;
  return filesNamedIn(text ?? '').flatMap((name) => artifactFile(name, src, document.baseURI) ?? []);
}

/** The drawing `src`, shown at `address`, with its pictures in; null when it stays as it is. */
async function drawn(src: string, address: string): Promise<string | null> {
  const text = await readDrawing(src, address);
  if (text === null) {
    plain.add(address);
    return null;
  }
  const { svg, complete } = await pictures.fill(text, src);
  if (svg === text) {
    if (complete) plain.add(address);
    return null;
  }
  const hash = src.startsWith('data:') ? -1 : address.indexOf('#');
  const url = svgDataUrl(svg) + (hash < 0 ? '' : address.slice(hash));
  if (complete) {
    shown.set(address, url);
    if (shown.size > DRAWINGS_KEPT) shown.delete(shown.keys().next().value!);
  }
  return url;
}

/** When every drawing being read is on screen, or after `limit` ms. */
export async function drawingsReady(limit = 5000): Promise<void> {
  if (reading.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(reading), new Promise<void>((done) => { timer = setTimeout(done, limit); })]);
  clearTimeout(timer);
}

export interface DrawnPicture {
  src: string | undefined;
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
}

/** What an `<img>` showing `src` (at `address`) takes. Off in an export, which reads the files itself. */
export function useDrawnPicture(src: string | undefined, address: string | undefined, off = false): DrawnPicture {
  const [filled, setFilled] = useState<{ of: string; url: string | null } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const onLoad = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    if (!src || !address || event.currentTarget.getAttribute('src') !== address || shown.has(address) || plain.has(address)) return;
    const read = drawn(src, address).catch(() => null).then((url) => {
      // In place by the time `drawingsReady` says so. A drawing also loses the crop it was shown with until now.
      if (live.current && (url || svgPicture(src))) flushSync(() => setFilled({ of: address, url }));
    });
    reading.add(read);
    void read.finally(() => reading.delete(read));
  }, [src, address]);
  if (off || !src || !address || !mayBeDrawing(src)) return { src: address };
  return { src: shown.get(address) ?? (filled?.of === address ? filled.url : null) ?? address, onLoad };
}
