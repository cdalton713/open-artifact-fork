/**
 * Clips that play inside a PowerPoint file. A clip goes in under its cover
 * when it would look and sound there as it does in the show, and while the
 * file still fits the download; every other clip stays the picture of its
 * cover.
 */

import { isSoundFile, type ImageNode } from '@openartifactsai/slides-core';
import { fetchRetrying } from './retrying-fetch.ts';
import { noteStill, type ExportJob } from './job.ts';
import { writePptx, type PictureElement, type PptxDeck, type PptxMedia } from './ooxml.ts';

/** The most bytes of clips in one file. */
export const CLIPS_MAX = 128 * 1024 * 1024;
/** Kept free for what the package says about the clips it holds. */
const PACKAGE_ROOM = 65_536;
/** How long an export waits for its clips, ms. */
const CLIPS_WAIT = 27_500;
/** How long a clip may take to tell its size, ms. */
const MEASURE_WAIT = 8000;
/** How far the shapes of a clip and its cover may differ. */
const SHAPE_TOLERANCE = 0.02;
/** The kinds of MP4 that PowerPoint plays, as the file itself names them. */
const PLAYED = new Set(['isom', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `iso${n}`), 'mp41', 'mp42', 'avc1', 'M4V ', 'M4VH', 'M4VP']);

export interface PictureSize {
  w: number;
  h: number;
}

/** A clip's cover, placed in the file as a picture. */
export interface ClipCover {
  picture: PictureElement;
  node: ImageNode;
  /** The clip's address. */
  src: string;
  /** The cover file's own size, px. */
  size: PictureSize;
  /** The slide it is on. */
  slide: number;
}

/** Where clips are read from. */
export interface ClipFiles {
  /** The clip at `src`; null when it cannot be read or is larger than `most` bytes. */
  read(src: string, most: number, signal: AbortSignal): Promise<Blob | null>;
  /** The size of its picture, px; null when this browser cannot tell. */
  measure(clip: Blob, signal: AbortSignal): Promise<PictureSize | null>;
}

/** The clip of a video frame when it plays with sound and from end to end. PowerPoint would play any other one differently. */
export function wholeClip(node: ImageNode): string | undefined {
  const video = node.video;
  if (!video?.src || isSoundFile(video.src)) return undefined;
  return video.sound && !video.trim && video.after === undefined ? video.src : undefined;
}

/** Whether a file that starts with `head` is an MP4 that PowerPoint plays. */
export function playsInOffice(head: Uint8Array): boolean {
  const text = String.fromCharCode(...head.subarray(4, 12));
  return text.startsWith('ftyp') && PLAYED.has(text.slice(4));
}

/** Whether a clip fills its cover without bars or stretching. */
export function sameShape(cover: PictureSize, clip: PictureSize): boolean {
  return Math.abs((cover.w * clip.h) / (cover.h * clip.w) - 1) < SHAPE_TOLERANCE;
}

/** Bytes of clips that fit a file of `size` bytes without them, when it may grow to `limit`. */
export function clipRoom(size: number, limit: number): number {
  return Math.min(CLIPS_MAX, limit - size - PACKAGE_ROOM);
}

/** The bytes for each cover whose clip goes in: clips are taken in the order of the slides, passing over one too large for what is left. */
export async function clipsThatFit(covers: readonly ClipCover[], room: number, files: ClipFiles, signal: AbortSignal): Promise<Map<ClipCover, Uint8Array>> {
  const taken = new Map<ClipCover, Uint8Array>();
  let left = room;
  for (const src of new Set(covers.map((cover) => cover.src))) {
    if (left <= 0 || signal.aborted) break;
    const clip = await files.read(src, left, signal).catch(() => null);
    if (!clip?.size || clip.size > left || !playsInOffice(new Uint8Array(await clip.slice(0, 12).arrayBuffer()))) continue;
    const size = await files.measure(clip, signal);
    if (signal.aborted) break;
    const uses = covers.filter((cover) => cover.src === src && (!size || sameShape(cover.size, size)));
    if (uses.length === 0) continue;
    left -= clip.size;
    const bytes = new Uint8Array(await clip.arrayBuffer());
    for (const cover of uses) taken.set(cover, bytes);
  }
  return taken;
}

const browserFiles = (job: ExportJob): ClipFiles => ({
  async read(src, most, signal) {
    const response = await fetchRetrying(job.capture.assets.url(src), { credentials: 'same-origin', signal });
    if (response.ok && Number(response.headers.get('content-length') ?? 0) <= most) return response.blob();
    void response.body?.cancel();
    return null;
  },
  async measure(clip, signal) {
    const url = URL.createObjectURL(clip);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    try {
      return await new Promise((resolve) => {
        AbortSignal.any([signal, AbortSignal.timeout(MEASURE_WAIT)]).onabort = () => resolve(null);
        video.onerror = () => resolve(null);
        video.onloadedmetadata = () => resolve(video.videoWidth && video.videoHeight ? { w: video.videoWidth, h: video.videoHeight } : null);
        video.src = url;
      });
    } finally {
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
    }
  },
});

/**
 * Writes a deck as a `.pptx`, and once more with the clips there is room for.
 * Notes each clip that stays a picture.
 */
export async function writeWithClips(deck: PptxDeck, covers: readonly ClipCover[], job: ExportJob, files: ClipFiles = browserFiles(job)): Promise<Uint8Array> {
  const still = await writePptx(deck);
  if (covers.length === 0) return still;
  let clips = new Map<ClipCover, Uint8Array>();
  try {
    const late = AbortSignal.timeout(CLIPS_WAIT);
    const signal = job.signal ? AbortSignal.any([job.signal, late]) : late;
    clips = await clipsThatFit(covers, clipRoom(still.length, job.sizeLimit(still.length)), files, signal);
  } catch {
    // The file is whole without its clips.
  }
  // Throws when the export was cancelled while clips were read.
  job.progress(job.slides.length);
  const media: PptxMedia[] = [...deck.media];
  const keys = new Map<string, string>();
  for (const cover of covers) {
    const data = clips.get(cover);
    if (!data) {
      noteStill(job.notes, cover.slide, cover.node, true);
      continue;
    }
    let key = keys.get(cover.src);
    if (!key) {
      key = `clip${keys.size + 1}`;
      keys.set(cover.src, key);
      media.push({ key, data, type: 'mp4' });
    }
    cover.picture.video = key;
  }
  return keys.size ? writePptx({ ...deck, media }) : still;
}
