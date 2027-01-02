/**
 * Video files put on the canvas: dropped or pasted on it (a video note each,
 * its cover a frame taken from the video), dropped into an artboard (a
 * `<video>` element), or replacing a video note's video. Files are checked
 * by name, header and size before the browser reads them.
 */

import { afterParagraph, type TextDestination } from './insert-place.ts';
import { create } from 'zustand';
import { escapeAttribute } from '@openartifactsai/dc';
import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { isLockedObject } from '@openartifactsai/design-core';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { session } from './session.ts';
import { edit } from './commands.ts';
import { canAddNotes } from './canvas-room.ts';
import { announce } from './announce.ts';
import { refuseLocked } from './locks.ts';
import {
  coverFrameTime,
  coverSize,
  DARK_FRAME,
  isMp4Container,
  meanLuminance,
  uploadRefusal,
  VIDEO_MESSAGES,
  VIDEO_READ_MS,
  videoKindOf,
  videoNoteSize,
  videoRefusalMessage,
  videoRow,
  videoTitle,
  type VideoRefusal,
} from '../lib/video-files.ts';
import {
  canShrinkVideos,
  EncoderMissing,
  prepareVideoWorker,
  queueShrink,
  setShrinkWaiting,
  ShrinkCancelled,
  shrinkCancelled,
  ShrinkFailed,
  shrinkFailureMessage,
  videoLimit,
  type ShrinkTicket,
} from '@openartifactsai/editor-kit/video-shrink';
import { sizeInBoard, stackedSpot } from '../lib/drop-layout.ts';
import { inMediaQueue } from './media-queue.ts';
import { busyEditing, whenIdle } from './when-idle.ts';

/** A video refused, with why. */
export class VideoRefused extends Error {
  constructor(readonly reason: VideoRefusal) {
    super(reason);
  }
}

/** Boxes on the canvas standing in for files being uploaded (world coordinates); `preview` shows the picture. */
export const useVideoUploads = create<{ boxes: { id: string; x: number; y: number; w: number; h: number; preview?: string }[] }>(() => ({ boxes: [] }));

/** Refuses a file that is not a video this takes: by name, then (a `.mov`) its header, then its size. */
export async function checkVideoFile(file: File): Promise<VideoRefusal | null> {
  const kind = videoKindOf(file);
  if (!kind) return 'format';
  if (kind === 'mov') {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (!isMp4Container(head)) return 'quicktime';
  }
  return file.size > videoLimit() ? 'size' : null;
}

/** What the browser reads from a video: its pixel size and length, and a cover frame as JPEG. */
export interface ReadVideo {
  w: number;
  h: number;
  duration: number;
  cover: Blob;
}

function waitFor(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new VideoRefused('unreadable')), VIDEO_READ_MS);
    const ok = (): void => done(null);
    const failed = (): void => done(new VideoRefused(video.error?.code === 4 ? 'unplayable' : 'unreadable'));
    const done = (error: VideoRefused | null): void => {
      clearTimeout(timer);
      video.removeEventListener(event, ok);
      video.removeEventListener('error', failed);
      if (error) reject(error);
      else resolve();
    };
    video.addEventListener(event, ok, { once: true });
    video.addEventListener('error', failed, { once: true });
  });
}

/** Reads a video file in a muted `<video>`: its size and length, and a cover frame (a darker one is taken again later). */
export async function readVideo(file: Blob): Promise<ReadVideo> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const loaded = waitFor(video, 'loadeddata');
    video.src = url;
    await loaded;
    if (!video.videoWidth || !video.videoHeight) throw new VideoRefused('unplayable');
    const duration = video.duration;
    const size = coverSize(video.videoWidth, video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = size.w;
    canvas.height = size.h;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new VideoRefused('unreadable');
    // A video that doesn't say how long it is (a recording) may not seek: its first frame is the cover.
    const grab = async (at: number): Promise<number> => {
      if (Number.isFinite(duration) && Math.abs(video.currentTime - at) > 0.001) {
        const seeked = waitFor(video, 'seeked');
        video.currentTime = at;
        await seeked;
      }
      context.drawImage(video, 0, 0, size.w, size.h);
      // Brightness from a small sample is enough.
      const step = Math.max(1, Math.floor(Math.min(size.w, size.h) / 32));
      const sample = context.getImageData(0, 0, size.w, size.h).data.filter((_, i) => Math.floor(i / 4) % step === 0);
      return meanLuminance(sample);
    };
    if ((await grab(coverFrameTime(duration))) < DARK_FRAME) await grab(coverFrameTime(duration, true));
    const cover = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!cover) throw new VideoRefused('unreadable');
    return { w: video.videoWidth, h: video.videoHeight, duration, cover };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** Uploads a file; a failure becomes a refusal (full storage, or anything else). */
async function upload(data: Blob, name: string): Promise<string> {
  const { assets } = session();
  if (!assets) throw new VideoRefused('no-uploads');
  try {
    return (await assets.upload(data, { name })).url;
  } catch (error) {
    throw new VideoRefused(uploadRefusal(error));
  }
}

/** A checked, read and uploaded video: its cover and video addresses, its name and pixel size. */
export interface UploadedVideo {
  src: string;
  video: string;
  alt: string;
  w: number;
  h: number;
  /** Set when it was shrunk to fit: call `placed()` once it is on the canvas or given up. */
  shrink?: ShrinkTicket;
  /** It was shrunk to fit without its sound. */
  soundDropped?: boolean;
}

/** The file to upload: `file` itself, or a smaller copy when it is over the limit and this browser can shrink it. */
async function prepareVideo(file: File): Promise<{ file: File; shrink?: ShrinkTicket; soundDropped?: boolean }> {
  const refused = await checkVideoFile(file);
  if (refused === 'size' && canShrinkVideos()) {
    const direct = document.documentElement.hasAttribute('data-worker-files') && !!document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce;
    await prepareVideoWorker(direct);
    const shrink = queueShrink(file);
    try {
      const shrunk = await shrink.result;
      return { file: shrunk.file, shrink, soundDropped: shrunk.sound === 'dropped' };
    } catch (error) {
      shrink.placed();
      throw error;
    }
  }
  if (refused) throw new VideoRefused(refused);
  return { file };
}

/**
 * Checks, reads and uploads one video (cover first), shrinking it first when
 * it is over the limit. A cover that can't be stored refuses it as `cover`.
 */
export async function uploadVideo(original: File): Promise<UploadedVideo> {
  const { file, shrink, soundDropped } = await prepareVideo(original);
  const checkActive = () => {
    if (shrink && shrinkCancelled(shrink.id)) throw new ShrinkCancelled();
  };
  try {
    checkActive();
    const read = await inMediaQueue(() => readVideo(file));
    checkActive();
    const alt = videoTitle(original.name);
    let src: string;
    try {
      src = await upload(read.cover, `${alt}.jpg`);
    } catch (error) {
      throw error instanceof VideoRefused && error.reason === 'no-uploads' ? error : new CoverNotStored();
    }
    checkActive();
    const video = await upload(file, file.name);
    checkActive();
    return { src, video, alt, w: read.w, h: read.h, ...(shrink ? { shrink } : {}), ...(soundDropped ? { soundDropped } : {}) };
  } catch (error) {
    const cancelled = shrink && shrinkCancelled(shrink.id);
    shrink?.placed();
    throw cancelled ? new ShrinkCancelled() : error;
  }
}

/** What to say when a video could not be made ready (null: nothing, it was cancelled). */
export function preparationMessage(error: unknown): string | null {
  if (error instanceof ShrinkCancelled) return null;
  if (error instanceof ShrinkFailed) return shrinkFailureMessage(error.failure);
  if (error instanceof EncoderMissing) return error.message;
  return null;
}

/** The cover frame could not be uploaded. */
export class CoverNotStored extends Error {}

/** Takes a new cover frame from a note's uploaded video and uploads it. */
export async function captureCover(videoUrl: string, name: string): Promise<string> {
  const response = await fetch(videoUrl);
  if (!response.ok) throw new VideoRefused('unreadable');
  const read = await readVideo(await response.blob());
  return upload(read.cover, `${videoTitle(name)}.jpg`);
}

const tellRefusal = (error: unknown, how: 'dropped' | 'pasted'): void => {
  if (error instanceof ShrinkCancelled) return;
  const prepared = preparationMessage(error);
  if (prepared) toast.add({ title: prepared });
  else if (error instanceof CoverNotStored) toast.add({ title: VIDEO_MESSAGES.noCover(how) });
  else toast.add({ title: videoRefusalMessage(error instanceof VideoRefused ? error.reason : 'unreadable') });
};

/** Puts dropped or pasted video files on the canvas around `at`, or into the artboard `board` as `<video>` elements. */
export async function placeVideos(files: readonly File[], at: { x: number; y: number }, how: 'dropped' | 'pasted', board?: string, paragraph?: TextDestination): Promise<void> {
  const doc = useDocument.getState();
  if (!files.length) return;
  if (doc.readOnly) {
    toast.add({ title: VIDEO_MESSAGES.readOnly });
    return;
  }
  if (!session().assets) {
    toast.add({ title: videoRefusalMessage('no-uploads') });
    return;
  }
  if (board && isLockedObject(doc.canvas.boards[board])) {
    refuseLocked();
    return;
  }
  if (!board && !canAddNotes(doc.canvas, files.length)) return;
  const start = useView.getState();
  const pending = videoRow(files.map(() => ({ w: 320, h: 180 })), at).map((place, i) => ({ id: board ? `upload-${Date.now()}-${i}` : doc.reserveUpload(uiText('New image')), ...place, w: 320, h: 180 }));
  if (!board) useVideoUploads.setState({ boxes: [...useVideoUploads.getState().boxes, ...pending] });
  announce(VIDEO_MESSAGES.uploading(files.length));
  const done: DroppedVideo[] = [];
  try {
    for (const [i, file] of files.entries()) {
      const id = pending[i]!.id;
      try {
        done.push({ ...await uploadVideo(file), id });
      } catch (error) {
        if (!board) doc.finishUpload(id, null);
        tellRefusal(error, how);
      }
    }
  } finally {
    const ids = new Set(pending.map((box) => box.id));
    useVideoUploads.setState({ boxes: useVideoUploads.getState().boxes.filter((box) => !ids.has(box.id)) });
  }
  const shrinks = done.flatMap((video) => (video.shrink ? [video.shrink] : []));
  try {
    if (busyEditing()) {
      for (const shrink of shrinks) setShrinkWaiting(shrink.id, true);
      await whenIdle(() => shrinks.length === done.length && shrinks.every((shrink) => shrinkCancelled(shrink.id)));
      for (const shrink of shrinks) setShrinkWaiting(shrink.id, false);
    }
    const kept = done.filter((video) => !video.shrink || !shrinkCancelled(video.shrink.id));
    putVideos(kept, at, how, board, start, paragraph);
  } finally {
    if (!board) for (const { id } of pending) doc.finishUpload(id, null);
    for (const shrink of shrinks) shrink.placed();
  }
  if (done.some((video) => video.soundDropped)) toast.add({ title: shrinkFailureMessage('sound-dropped') });
}

interface DroppedVideo extends UploadedVideo {
  id: string;
}

/** Puts uploaded videos into the artboard `board`, or on the canvas as video notes. */
function putVideos(done: readonly DroppedVideo[], at: { x: number; y: number }, how: 'dropped' | 'pasted', board: string | undefined, start: ReturnType<typeof useView.getState>, paragraph?: TextDestination): void {
  if (!done.length) return;
  const sizes = done.map((video) => videoNoteSize(video.w, video.h));
  const places = videoRow(sizes, at);
  const entry = board ? useDocument.getState().canvas.boards[board] : undefined;
  if (board && !entry) {
    for (let i = 0; i < done.length; i++) toast.add({ title: VIDEO_MESSAGES.boardGone(how) });
    return;
  }
  if (board && entry) {
    const siblings: string[] = [];
    for (const [i, video] of done.entries()) {
      const { w, h } = sizeInBoard(video, entry.w);
      const { x, y } = stackedSpot({ x: at.x - entry.x, y: at.y - entry.y }, { w, h }, entry, i, done.length);
      const position = paragraph ? '' : `position:absolute;left:${x}px;top:${y}px;`;
      const html = `<video src="${escapeAttribute(video.video)}" poster="${escapeAttribute(video.src)}" aria-label="${escapeAttribute(video.alt)}" autoplay loop muted playsinline style="${position}width:${w}px;height:${h}px;object-fit:contain"></video>`;
      if (paragraph) siblings.push(html);
      else edit(board, { kind: 'insert', target: null, position: 'last-child', html }, { selectCreated: true });
    }
    if (paragraph && siblings.length) {
      const html = siblings.join('\n');
      const where = afterParagraph(paragraph, html);
      if (where) edit(board, { kind: 'insert', ...where, html }, { selectCreated: true });
      else toast.add({ title: VIDEO_MESSAGES.boardGone(how) });
    }
    return;
  }
  const current = useDocument.getState();
  if (current.readOnly || current.canvasError) {
    for (let i = 0; i < done.length; i++) toast.add({ title: VIDEO_MESSAGES.noNote(how) });
    return;
  }
  const page = start.page && start.page !== current.canvas.pages[0]?.id ? start.page : undefined;
  const ids: string[] = [];
  done.forEach(({ id, src, video, alt }, i) => {
    const result = current.finishUpload(id, {
      kind: 'image', ...places[i]!, ...sizes[i]!, src, video, alt, ...(page ? { page } : {}),
    });
    if (result === 'placed') ids.push(id);
  });
  const view = useView.getState();
  if (ids.length && view.selection === start.selection && view.page === start.page) {
    view.select({ kind: 'objects', boards: [], notes: ids });
  }
}
