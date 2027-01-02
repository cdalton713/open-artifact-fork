/** Media ingestion, placement and replacement. */
import { uiFormat, uiText } from '../i18n/locale.ts';
import { planDrop, type DroppedKind } from '../lib/drop-plan.ts';
import { SHRINKS, type Point } from '../lib/free-spot.ts';
import { placeTogether } from '../lib/insert-place.ts';
import { withoutCoordinates } from '../lib/media-privacy.ts';
import { pictureEdge, PICTURE_BYTES } from '../lib/picture-size.ts';
import { hasEmptyPictureBox } from '../lib/replace-selection.ts';
import { workSlots } from '../lib/work-slots.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { LIMITS, forNewPicture, isSoundFile, keepPictureBox, newImage, parseVideoUrl, round2, setImageSource, setVideo, setVideoLink, SLIDE_HEIGHT, SLIDE_WIDTH, type ImageNode, type NodePath, type Rect, type ShownPicture, type Slide, type VideoSpec } from '@openartifactsai/slides-core';
import { drawScaled } from '@openartifactsai/export-kit';
import { errorToast, toast } from '@openartifactsai/ui';
import { announce } from '@openartifactsai/editor-kit';
import { canChange, changeCurrent, changeSlide, centeredRect, currentSlide, editableEntry, insertPinned } from './commands.ts';
import { shownPicture } from './stage-measure.ts';
import { emptyBoxSelected, replaceLater, type ReplacedLater } from './paste-replace.ts';
import { maybeSession, resolveSrc, session } from './session.ts';
import { deliver, keepUndelivered, withheldNotice } from './export/delivery.ts';
import { exportFileName } from './export/files.ts';
import { assertMayExport } from '@openartifactsai/editor-kit';
import { dataUrlBlob, downloadBase, downloadFailedWords, mediaExtension, type MediaDownload } from '../lib/media-download.ts';
import { countElements, nodeAt, updateNodeAt, videoThumbnailUrl } from '@openartifactsai/slides-core';
import { leaveSlideList } from './clipboard-region.ts';
import { freeRect } from './free-place.ts';
import { isArtifactError } from '@openartifactsai/runtime';
import { canShrinkVideos, EncoderMissing, queueShrink, shrinkCancelled, ShrinkCancelled, ShrinkFailed, shrinkFailureMessage, setVideoLimit, setShrinkWaiting, useVideoShrink, type ShrinkTicket } from '@openartifactsai/editor-kit/video-shrink';
import {
  clipRefusalWords,
  COMPRESSED_COPY,
  couldNotAdd,
  GIF_MAX_BYTES,
  GIF_STILL,
  isClipKind,
  isQuickTime,
  KEPT_IMAGE_TYPES,
  patchyPhotoFormat,
  PICK_IMAGE,
  PICK_IMAGE_FOR_VIDEO,
  PICK_VIDEO,
  playableQuickTimeHeader,
  STILL_UPLOADING,
  unopenedPhotoWords,
  type ClipRefusal,
} from '../lib/media-words.ts';

/** Picture types the deck takes: kept as they are, or stored as a compressed copy. */
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|svg\+xml|bmp|avif|hei[cf]|tiff)$/;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|svg|bmp|avif|hei[cf]|tiff?)$/i;

/** A refusal with the words to show for it. */
export class MediaRefusal extends Error {
  constructor(
    message: string,
    readonly video: boolean,
  ) {
    super(message);
    this.name = 'MediaRefusal';
  }
}

/** Replacements still uploading, by node. */
const replacing = new Set<string>();

/** An uploaded file and its natural size. */
export interface Uploaded {
  src: string;
  width: number;
  height: number;
  /** For a clip: the uploaded poster frame. */
  poster?: string;
  /** For a clip: shrinking it lost its sound. */
  muted?: boolean;
  ticket?: ShrinkTicket;
}

/** True for a file the deck can place. */
export function isPlaceable(file: File): boolean {
  return IMAGE_TYPES.test(file.type) || IMAGE_NAME.test(file.name) || isVideoFile(file);
}

/** True for a clip. */
export function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || isClipKind(file);
}

/** Bound the wait even for an image whose decoder never finishes. */
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const fail = (): void => {
      clearTimeout(timeout);
      image.removeAttribute('src');
      reject(new Error(uiText('The picture could not be read.')));
    };
    const timeout = setTimeout(fail, 12_000);
    image.onload = () => { clearTimeout(timeout); resolve(image); };
    image.onerror = fail;
    image.src = url;
  });
}

interface Prepared { blob: Blob; width: number; height: number }

/** Draw once for each size. WebP retains transparency. Never fall back to unexamined bytes. */
async function stillCopy(image: HTMLImageElement, edge: number, bytes: number): Promise<Prepared> {
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  for (let size = Math.min(edge, Math.max(w, h)); size > 0;) {
    const canvas = drawScaled(image, w, h, size / Math.max(w, h));
    if (!canvas) break;
    for (const quality of [.92, .82, .68]) {
      const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/webp', quality));
      if (blob && blob.size <= bytes) return { blob, width: canvas.width, height: canvas.height };
      if (!blob || blob.type === 'image/png') break;
    }
    if (size <= 96) break;
    size = Math.max(96, Math.floor(size * .8));
  }
  throw new MediaRefusal(uiText('The picture could not be made small enough to upload.'), false);
}

async function preparePicture(file: File, max: number): Promise<Prepared> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const edge = pictureEdge(width, height);
    const gif = file.type === 'image/gif' || /\.gif$/i.test(file.name);
    const vector = file.type === 'image/svg+xml';
    const keep = gif ? file.size <= Math.min(max, GIF_MAX_BYTES) : vector ? file.size <= max
      : KEPT_IMAGE_TYPES.test(file.type) && file.size <= Math.min(max, PICTURE_BYTES) && Math.max(width, height) <= edge;
    if (keep) {
      try {
        return { blob: await withoutCoordinates(file), width, height };
      } catch {
        // Unknown or broken metadata: take only pixels.
      }
    }
    const prepared = await stillCopy(image, edge, Math.min(max, PICTURE_BYTES));
    toast.add({ title: gif && file.size > GIF_MAX_BYTES ? GIF_STILL : COMPRESSED_COPY });
    return prepared;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadImage(file: File): Promise<Uploaded> {
  const assets = session().assets;
  if (!assets || !canChange()) throw new MediaRefusal(uiText('Uploads aren\u2019t available in this view.'), false);
  let picture: Prepared;
  try {
    picture = await preparePicture(file, assets.maxBytes ?? 20 * 1024 * 1024);
  } catch (error) {
    const format = patchyPhotoFormat(file);
    if (format) throw new MediaRefusal(unopenedPhotoWords(format), false);
    throw error;
  }
  if (!canChange()) throw new MediaRefusal(uiText('You no longer have permission to upload pictures.'), false);
  const name = picture.blob.type === file.type ? file.name : file.name.replace(/(?:\.[^.]+)?$/, picture.blob.type === 'image/png' ? '.png' : '.webp');
  const record = await assets.upload(picture.blob, { name });
  return { src: record.url, width: picture.width, height: picture.height };
}

/** Reads a clip's size and a poster frame (as a JPEG). */
async function probeVideo(blob: Blob): Promise<{ width: number; height: number; duration: number; poster: Blob | null }> {
  const url = URL.createObjectURL(blob);
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new MediaRefusal('probe_timeout', true)), 8000);
      video.onloadeddata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new MediaRefusal('unplayable', true));
      };
    });
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    let poster: Blob | null = null;
    try {
      video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
      await new Promise<void>((resolve) => {
        video.onseeked = () => resolve();
        setTimeout(resolve, 1500);
      });
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, LIMITS.imageEdge / Math.max(width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      poster = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    } catch {
      poster = null;
    }
    return { width, height, duration: video.duration || 0, poster };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A finished transcode can still be cancelled during upload or while waiting for text editing. */
function checkTicket(ticket?: ShrinkTicket): void {
  if (ticket && shrinkCancelled(ticket.id)) throw new MediaRefusal('', false);
}

async function waitForPlacement(slideId: string, ticket?: ShrinkTicket): Promise<void> {
  const typing = () => useView.getState().textEdit?.slideId === slideId && editableEntry(slideId);
  if (typing()) {
    if (ticket) setShrinkWaiting(ticket.id, true);
    await new Promise<void>(resolve => {
      const check = () => {
        if (typing() && (!ticket || !shrinkCancelled(ticket.id))) return;
        offView(); offDeck(); offQueue();
        resolve();
      };
      const offView = useView.subscribe(check);
      const offDeck = useDeck.subscribe(check);
      const offQueue = useVideoShrink.subscribe(check);
      check();
    });
    if (ticket) setShrinkWaiting(ticket.id, false);
  }
  checkTicket(ticket);
  if (!editableEntry(slideId)) throw new MediaRefusal(uiText('The destination slide is no longer editable.'), !!ticket);
}

/** Hold a shrink ticket through placement, including any wait for the current edit to finish. */
async function uploadVideo(file: File, replacingClip = false): Promise<Uploaded> {
  const assets = session().assets;
  const limit = Math.min(LIMITS.videoBytes, assets?.maxBytes ?? Infinity);
  const refuse = (reason: ClipRefusal): MediaRefusal => new MediaRefusal(clipRefusalWords(reason, replacingClip, Math.round(limit / 1048576)), true);
  if (!assets || !canChange()) throw refuse('unavailable');
  if (!isClipKind(file)) throw refuse('unsupported_type');
  if (isQuickTime(file) && !playableQuickTimeHeader(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) throw refuse('old_quicktime');
  let probe: Awaited<ReturnType<typeof probeVideo>>;
  try {
    probe = await probeVideo(file);
  } catch (error) {
    if (error instanceof MediaRefusal) throw refuse(error.message === 'probe_timeout' ? 'probe_timeout' : 'unplayable');
    throw error;
  }
  let ticket: ShrinkTicket | undefined;
  let data: Blob = file;
  let muted = false;
  try {
    if (file.size > limit) {
      setVideoLimit(limit);
      if (!canShrinkVideos()) throw refuse('too_large');
      ticket = queueShrink(file);
      const shrunk = await ticket.result;
      data = shrunk.file;
      muted = shrunk.sound !== 'kept';
      if (shrunk.sound === 'dropped') toast.add({ title: shrinkFailureMessage('sound-dropped', { uiText, uiFormat }), timeout: 0 });
    }
    checkTicket(ticket);
    const cleaned = await withoutCoordinates(data).catch(() => { throw refuse('probe_timeout'); });
    if (!canChange()) throw refuse('unavailable');
    checkTicket(ticket);
    const record = await assets.upload(cleaned, { name: data instanceof File ? data.name : file.name });
    checkTicket(ticket);
    let poster: string | undefined;
    if (probe.poster && canChange()) {
      try {
        poster = (await assets.upload(probe.poster, { name: `${file.name}.jpg` })).url;
      } catch {
        toast.add({ title: uiText('Could not save the cover. Choose another one in Properties.') });
      }
    }
    checkTicket(ticket);
    return { src: record.url, width: probe.width, height: probe.height, poster, muted, ticket };
  } catch (error) {
    ticket?.placed();
    if (error instanceof MediaRefusal) throw error;
    if (error instanceof ShrinkCancelled) throw new MediaRefusal('', false);
    if (error instanceof ShrinkFailed) throw new MediaRefusal(shrinkFailureMessage(error.failure, { uiText, uiFormat }), true);
    if (error instanceof EncoderMissing) throw new MediaRefusal(uiText(error.message), true);
    throw refuse(uploadRefusal(error));
  }
}

/** Why an upload was refused, from the host's error. */
function uploadRefusal(error: unknown): ClipRefusal {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'quota';
  if (isArtifactError(error, 'not_granted') || isArtifactError(error, 'not_writer')) return 'unavailable';
  if (isArtifactError(error, 'invalid') && /large|size|bytes/i.test(error.message)) return 'too_large';
  return 'failed';
}

/** Fits (w, h) inside (maxW, maxH), keeping the aspect. */
function fitSize(w: number, h: number, maxW: number, maxH: number): { w: number; h: number } {
  const scale = Math.min(1, maxW / w, maxH / h);
  return { w: round2(w * scale), h: round2(h * scale) };
}

/**
 * Where the `n`th of `of` pictures and clips placed together goes: the first
 * into `box` when there is one, else around `at` or the middle. One alone goes
 * on a clear spot of the slide, smaller when that finds one.
 */
function mediaRect(slide: Slide, natural: { width: number; height: number }, at: Point | undefined, n: number, of: number, box?: Rect): Rect {
  const size = fitSize(natural.width, natural.height, 1200, 760);
  const free = at || box || of > 1 || hasEmptyPictureBox(slide) ? undefined : freeRect(size, Math.max(size.w, size.h) > 320 ? SHRINKS : [1], slide.id);
  return free ?? placeTogether(at ?? { x: SLIDE_WIDTH / 2, y: SLIDE_HEIGHT / 2 }, size, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT }, n, of, box);
}

/** A pinned picture or clip for an upload. */
function nodeFor(upload: Uploaded, video: boolean, rect: Rect): ImageNode {
  if (!video) return newImage(rect, upload.src);
  return setVideo(newImage(rect, upload.poster), placedClip(upload, true));
}

/**
 * The clip a person places: with sound (unless it has none to keep), waiting
 * for a click, played once. `fresh` is false when it replaces a clip, whose
 * start and loop stay.
 */
function placedClip(upload: Uploaded, fresh: boolean, muted = upload.muted === true): VideoSpec {
  return {
    src: upload.src,
    sound: muted ? undefined : true,
    ...(fresh ? { startOnClick: true, loop: false } : {}),
    ...(upload.poster ? { still: 'clip' } : {}),
  };
}

const droppedKind = (file: File): DroppedKind =>
  isClipKind(file) ? 'clip' : isVideoFile(file) ? 'refused' : isPlaceable(file) ? 'picture' : 'other';

/** Files read and uploaded side by side. */
const intake = workSlots(6, 20_000);

/**
 * Places files on the current slide, as many as it still holds, around `at`
 * (slide px) or on a clear spot. With `instead` the first picture (the first
 * clip when there is none) takes the place of what is there, unless that
 * changed during the upload; so does one picture without a place while an
 * empty picture box is selected.
 */
export async function placeFiles(files: readonly File[], at?: Point, alt = '', instead: ReplacedLater | null = null): Promise<void> {
  const slide = currentSlide();
  const slideId = slide?.id;
  if (!slide || !slideId || !editableEntry(slideId) || files.length === 0) return;
  // Pictures come first in what is placed, so the first one is the one that goes in instead.
  const { place: chosen, words } = planDrop(files, droppedKind, LIMITS.elementsHard - countElements(slide.children));
  if (words) toast.add({ title: words });
  if (chosen.length === 0) return;
  leaveSlideList();
  const swap = instead ?? (!at && chosen.length === 1 && !isVideoFile(chosen[0]!) && emptyBoxSelected() ? replaceLater() : null);
  const pending = toast.add({ title: chosen.length === 1 ? uiText('Uploading\u2026') : uiFormat`Uploading ${chosen.length} files\u2026`, timeout: 0 });
  const results = new Map<number, Uploaded>();
  try {
    // Completion order must not affect stacking or placement.
    await Promise.all(chosen.map((file, i) => intake(async () => {
      if (!editableEntry(slideId)) return;
      try {
        results.set(i, isVideoFile(file) ? await uploadVideo(file) : await uploadImage(file));
      } catch (error) {
        refused(file, error);
      }
    })));
    if (!results.size) return;
    const batch = [...results].sort(([a], [b]) => a - b);
    const waited = await Promise.all(batch.map(async ([, { ticket }]) => {
      try {
        await waitForPlacement(slideId, ticket);
        return true;
      } catch { return false; }
    }));
    const now = editableEntry(slideId)?.slide;
    if (!now) {
      toast.add({ title: uiText('The slide changed. The files were not placed.') });
      return;
    }
    const ready = batch.filter(([, { ticket }], n) => waited[n] && (!ticket || !shrinkCancelled(ticket.id)));
    const nodes = ready.flatMap(([i, upload]) => {
      const video = isVideoFile(chosen[i]!);
      const placed = nodeFor(upload, video, mediaRect(now, upload, at, i, chosen.length, swap?.box));
      const node = alt && !video && chosen.length === 1 ? setImageSource(placed, upload.src, alt) : placed;
      return i === 0 && swap?.put(node) ? [] : [node];
    });
    if (nodes.length) insertPinned(nodes.length === 1 ? uiText('Add picture') : uiFormat`Add ${nodes.length} pictures`, nodes, { slideId });
  } finally {
    for (const { ticket } of results.values()) ticket?.placed();
    toast.close(pending);
  }
}

/** Says why a file could not go in. */
function refused(file: File, error: unknown): void {
  // A shrink the person cancelled says nothing.
  if (error instanceof MediaRefusal && error.message === '') return;
  const video = error instanceof MediaRefusal ? error.video : isVideoFile(file);
  errorToast({ title: couldNotAdd(video), description: error instanceof Error ? error.message : String(error) });
}

export interface MediaAddress {
  id: string;
  path: NodePath;
  key: string;
  /** Set when another file is to go into the frame, whose box stays: how it showed the picture then (null: not loaded). */
  shown?: ShownPicture | null;
}

/** A file picker, a frame capture and a large upload may outlive the original selection. */
function mediaAddress(slide: Slide | null, path: NodePath): MediaAddress | null {
  const node = slide && nodeAt(slide, path);
  if (!slide || node?.kind !== 'image') return null;
  const containers = path.map((_, i) => {
    const parent = i ? nodeAt(slide, path.slice(0, i)) : slide;
    return parent && 'children' in parent ? [parent.id, parent.children.length] : undefined;
  });
  const key = JSON.stringify([containers, node.id, node.src, node.video?.src, node.video?.link]);
  return { id: slide.id, path, key };
}

function commitMedia(address: MediaAddress, title: string, apply: (node: ImageNode) => ImageNode): boolean {
  const { id, path, key } = address;
  const ok = changeSlide(id, title, slide => {
    if (mediaAddress(slide, path)?.key !== key) return null;
    const shown = address.shown === undefined ? null : shownPicture(slide, path) ?? address.shown;
    return updateNodeAt(shown ? keepPictureBox(slide, path, shown) : slide, path, node => node.kind === 'image' ? apply(node) : node);
  });
  if (!ok) toast.add({ title: uiText('The selected media changed before the replacement was ready.') });
  return ok;
}

/** Where the picture at `path` of the current slide is now, to put a new picture there later; null when it is none. */
export function pictureAddress(path: NodePath): MediaAddress | null {
  const slide = currentSlide();
  const address = mediaAddress(slide, path);
  return slide && address ? { ...address, shown: shownPicture(slide, path) } : null;
}

/**
 * Puts a picture that is already one of the deck's uploads (`/_blob/<id>`, made by a media source) in place of the
 * image `address` names, as a replacement from the picker does: its frame and alt text kept, its crop dropped. False
 * (and said) when the image changed meanwhile.
 */
export async function placeMadePicture(address: MediaAddress, src: string, title: string): Promise<boolean> {
  if (!editableEntry(address.id)) return false;
  await waitForPlacement(address.id);
  return commitMedia(address, title, current => {
    const fresh = forNewPicture(current);
    return setImageSource(setVideo(fresh, null), src, fresh.alt);
  });
}

export async function chooseReplacement(path: NodePath, kind: 'image' | 'video' | 'poster' = 'image'): Promise<void> {
  const address = mediaAddress(currentSlide(), path);
  if (!address) return;
  const [file] = await pickFiles(kind === 'video' ? VIDEO_ACCEPT : IMAGE_ACCEPT, false);
  if (!file) return;
  const latest = mediaAddress(currentSlide(), path);
  if (!latest || latest.id !== address.id || latest.key !== address.key) {
    toast.add({ title: uiText('Select the picture again to replace it.') });
    return;
  }
  if (kind === 'poster') await replacePoster(address, file);
  else await replaceImage(path, file, kind);
}

/**
 * Replaces the picture (or, from the video picker, the clip) of the image at
 * `path`, keeping its frame. A clip goes in only from the video picker of a
 * clip; a picture never from it.
 */
export async function replaceImage(path: NodePath, file: File, picker: 'image' | 'video' = 'image'): Promise<void> {
  const slide = currentSlide();
  const node = slide ? nodeAt(slide, path) : undefined;
  const address = pictureAddress(path);
  if (!address || !slide || node?.kind !== 'image' || !editableEntry(slide.id)) return;
  leaveSlideList();
  const key = `${slide.id}:${path.join('.')}`;
  if (replacing.has(key)) {
    toast.add({ title: STILL_UPLOADING });
    return;
  }
  const video = isVideoFile(file);
  if (video && (picker !== 'video' || node.video?.src === undefined)) {
    toast.add({ title: node.video?.src !== undefined && !isSoundFile(node.video.src) ? PICK_IMAGE_FOR_VIDEO : PICK_IMAGE });
    return;
  }
  if (!video && picker === 'video') {
    toast.add({ title: PICK_VIDEO });
    return;
  }
  replacing.add(key);
  let ticket: ShrinkTicket | undefined;
  try {
    const upload = video ? await uploadVideo(file, true) : await uploadImage(file);
    ticket = upload.ticket;
    await waitForPlacement(slide.id, ticket);
    const ok = commitMedia(address, video ? uiText('Replace clip') : uiText('Replace picture'), current => {
      // The picture of a sound stands for it: the sound stays.
      if (!video && isSoundFile(current.video?.src)) return setVideo(setImageSource(current, upload.src, current.alt), { still: 'custom' });
      const fresh = forNewPicture(current);
      if (!video) return setImageSource(setVideo(fresh, null), upload.src, fresh.alt);
      const was = current.video;
      const clip = placedClip(upload, !was, upload.muted === true || (was !== undefined && was.sound !== true));
      const next = setImageSource(fresh, upload.poster, fresh.alt);
      delete next.crop;
      return setVideo(next, { ...clip, link: undefined, startOnClick: was?.startOnClick, loop: was?.loop, delay: was?.delay });
    });
    if (ok) announce(video ? uiText('Video replaced') : uiText('Image replaced'));
  } catch (error) {
    refused(file, error);
  } finally {
    ticket?.placed();
    replacing.delete(key);
  }
}

async function replacePoster(address: MediaAddress, file: File): Promise<void> {
  try {
    await setPosterBlob(address, file, 'custom', uiText('Set clip cover'));
  } catch (error) {
    errorToast({ title: uiText('The cover could not be set'), description: error instanceof Error ? error.message : String(error) });
  }
}

async function setPosterBlob(address: MediaAddress, blob: Blob, still: string, label: string): Promise<void> {
  const upload = await uploadImage(blob instanceof File ? blob : new File([blob], 'cover.jpg', { type: blob.type || 'image/jpeg' }));
  await waitForPlacement(address.id);
  commitMedia(address, label, node => setVideo(setImageSource(node, upload.src, node.alt), { still }));
}

/**
 * Uses a frame of the uploaded clip at `path` as its cover: the frame at
 * `seconds` (clamped to the clip's length).
 */
export async function posterFromClip(path: NodePath, seconds = 0.5): Promise<void> {
  const slide = currentSlide();
  const node = slide ? nodeAt(slide, path) : undefined;
  const src = node?.kind === 'image' ? node.video?.src : undefined;
  const address = mediaAddress(slide, path);
  if (!src || !address) return;
  try {
    const response = await fetch(resolveSrc(src), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(uiFormat`The clip could not be read (${response.status}).`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(uiText('Timed out loading the clip.'))), 10000);
        video.onloadeddata = () => { clearTimeout(timeout); resolve(); };
        video.onerror = () => { clearTimeout(timeout); reject(new Error(uiText('The clip could not be read.'))); };
      });
      video.currentTime = Math.max(0, Math.min(seconds, (video.duration || 1) - 0.05));
      await new Promise<void>((resolve) => {
        video.onseeked = () => resolve();
        setTimeout(resolve, 1500);
      });
      const width = video.videoWidth || 1280;
      const height = video.videoHeight || 720;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, LIMITS.imageEdge / Math.max(width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
      const poster = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
      if (!poster) throw new Error(uiText('The frame could not be captured.'));
      await setPosterBlob(address, poster, 'clip', uiText('Use clip frame as cover'));
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    errorToast({ title: uiText('The cover could not be set'), description: error instanceof Error ? error.message : String(error) });
  }
}

/** Uses the hosting site's thumbnail as the cover of the linked clip at `path`. */
export async function posterFromSite(path: NodePath): Promise<void> {
  const slide = currentSlide();
  const node = slide ? nodeAt(slide, path) : undefined;
  const link = node?.kind === 'image' ? node.video?.link : undefined;
  const address = mediaAddress(slide, path);
  if (!address) return;
  const url = link ? videoThumbnailUrl(link) : null;
  if (!url) {
    toast.add({ title: uiText("This site doesn't offer a thumbnail"), description: uiText('Choose a picture for the cover instead.') });
    return;
  }
  try {
    const response = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(uiFormat`The thumbnail could not be loaded (${response.status}).`);
    await setPosterBlob(address, await response.blob(), 'site', uiText("Use site's thumbnail as cover"));
  } catch (error) {
    errorToast({ title: uiText('The thumbnail could not be loaded'), description: error instanceof Error ? error.message : uiText('Choose a picture for the cover instead.') });
  }
}

/** The clip a hosted video's link stands for, in the middle of the slide unless `rect` says where; null for any other link. */
export function linkedClip(url: string, rect: Rect = centeredRect(960, 540)): ImageNode | null {
  const link = parseVideoUrl(url.trim());
  return link ? setVideo(newImage(rect), { link }) : null;
}

/**
 * Adds a hosted clip from its link (YouTube, Vimeo, Loom, Google Drive).
 * Returns false when the link is not one of those.
 */
export function insertVideoLink(url: string, path?: NodePath): boolean {
  const link = parseVideoUrl(url.trim());
  if (!link) return false;
  if (path) {
    const slide = currentSlide();
    const node = slide ? nodeAt(slide, path) : undefined;
    if (node?.kind === 'image') {
      changeCurrent(uiText('Set video link'), (s) => updateNodeAt(s, path, (n) => (n.kind === 'image' ? setVideoLink(n, link) : n)));
      return true;
    }
  }
  const node = linkedClip(url, freeRect({ w: 960, h: 540 }, SHRINKS));
  if (node) insertPinned(uiText('Add video'), [node]);
  return true;
}

/** Opens the file picker. */
export function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** The pictures Media's Image picks. */
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,image/bmp,.heic,.heif,.tiff,.tif';

/** Accept string of the picture / clip picker. */
export const MEDIA_ACCEPT = `${IMAGE_ACCEPT},video/mp4,video/quicktime,video/webm,.mov,.m4v`;

/** The clips Media's Video picks. */
export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/webm,.mov';

/** Saves a picture or uploaded clip of the slide as a file; says so when it can't. */
export async function downloadMedia(item: MediaDownload): Promise<void> {
  try {
    await assertMayExport(maybeSession()?.downloads);
    const src = resolveSrc(item.src);
    let blob: Blob;
    if (src.startsWith('data:')) blob = dataUrlBlob(src);
    else {
      const response = await fetch(src, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(String(response.status));
      blob = await response.blob();
    }
    const extension = mediaExtension(blob.type);
    if (!extension) throw new Error('not a media file');
    const name = exportFileName(downloadBase(item), extension);
    const answer = await deliver(name, blob, maybeSession()?.downloads ?? null);
    if ('saved' in answer) return;
    const end = keepUndelivered(name, blob, answer.refusal);
    if (end.outcome === 'withheld') toast.add({ title: end.message });
  } catch (error) {
    const withheld = withheldNotice(error);
    if (withheld !== undefined) toast.add({ title: withheld });
    else errorToast({ title: downloadFailedWords(item.kind), description: uiText('Try again.') });
  }
}
