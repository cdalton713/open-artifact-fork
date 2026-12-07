/**
 * Adding to what is laid over the film: a shape drawn on the picture, or a photo or a video from a file, placed at
 * the playhead on the scene there. Each is one undo step.
 */

import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import {
  ASSET_MIMES,
  MAX_LAID_SECONDS,
  MAX_VIDEO_UPLOAD_BYTES,
  assetDocumentPath,
  laidHasRoom,
  newLaidId,
  placeLaidAt,
  upsertLaidItem,
  type LaidItem,
  type LaidRecord,
  type LaidShape,
} from '@openartifactsai/motion-core';
import { filmSource, writeFilmDocument } from '../host/live-film.ts';
import { maybeSession } from '../host/session.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { changeLaid, laidBlock, laidNow, laidParts, selectLaid } from './state.ts';
import { NEW_LAID_SECONDS, centredBox, nextName, shapeItem } from './model.ts';
import * as words from './words.ts';

/** Why nothing can be laid now, or `null`. */
export function addBlock(record: LaidRecord = laidNow()): string | null {
  const block = laidBlock();
  if (block !== null) return block;
  if (laidParts().length === 0) return words.NO_SCENES;
  if (!laidHasRoom(record)) return words.NO_ROOM;
  return null;
}

function aspect(): number {
  const meta = useFilm.getState().meta;
  return meta !== null && meta.height > 0 ? meta.width / meta.height : 16 / 9;
}

/** The new item placed at the playhead, on top of the others; `said` is read out in place of the "added" toast. */
function lay(make: (record: LaidRecord, id: string) => LaidItem, said?: string): string | null {
  const block = addBlock();
  if (block !== null) {
    toast.add({ title: block });
    return null;
  }
  let id = '';
  let name = '';
  const written = changeLaid(
    words.ADD_LAID,
    (record) => {
      id = newLaidId(record.items.map((item) => item.id));
      const item = placeLaidAt(make(record, id), laidParts(), usePlayback.getState().time);
      name = item.name ?? words.KIND_NAMES[item.kind];
      return upsertLaidItem(record, item);
    },
  );
  if (written === null) return null;
  selectLaid(id);
  if (said !== undefined) announce(said);
  else toast.add({ title: words.added(name) });
  return id;
}

export function addShape(shape: LaidShape): string | null {
  return lay((record, id) => shapeItem(shape, record, id, aspect()));
}

const PICTURE_MIMES = ASSET_MIMES.filter((mime) => mime.startsWith('image/'));
const VIDEO_MIMES = ['video/mp4', 'video/webm'];

/** A name for the new asset: none of the film's. */
function assetName(base: string): string {
  const documents = filmSource.documents();
  for (let n = 1; ; n += 1) {
    const name = `${base}-${n}`;
    if (!documents.has(assetDocumentPath(name))) return name;
  }
}

function pictureSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ w: image.naturalWidth, h: image.naturalHeight });
    image.onerror = () => reject(new Error('not a picture'));
    image.src = url;
  });
}

function videoFacts(url: string): Promise<{ w: number; h: number; dur: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => resolve({ w: video.videoWidth, h: video.videoHeight, dur: video.duration });
    video.onerror = () => reject(new Error('not a video'));
    video.src = url;
  });
}

/** Stores `file` as a new asset and lays it at the playhead; says why when it cannot. */
export async function addMediaFile(file: File, kind: 'photo' | 'video'): Promise<string | null> {
  const block = addBlock();
  if (block !== null) {
    toast.add({ title: block });
    return null;
  }
  const assets = maybeSession()?.assets ?? null;
  const mimes: readonly string[] = kind === 'photo' ? PICTURE_MIMES : VIDEO_MIMES;
  if (!mimes.includes(file.type) || (kind === 'video' && file.size > MAX_VIDEO_UPLOAD_BYTES)) {
    toast.add({ title: kind === 'photo' ? words.NOT_A_PICTURE : words.NOT_A_VIDEO });
    return null;
  }
  const local = URL.createObjectURL(file);
  let facts: { w: number; h: number; dur: number };
  try {
    facts = kind === 'photo' ? { ...(await pictureSize(local)), dur: NEW_LAID_SECONDS } : await videoFacts(local);
  } catch {
    toast.add({ title: kind === 'photo' ? words.NOT_A_PICTURE : words.NOT_A_VIDEO });
    return null;
  } finally {
    URL.revokeObjectURL(local);
  }
  if (assets === null) {
    toast.add({ title: words.COULDNT_STORE });
    return null;
  }
  const name = assetName(kind === 'photo' ? 'photo' : 'video');
  let url: string;
  try {
    url = (await assets.upload(file, { name })).url;
  } catch {
    toast.add({ title: words.COULDNT_STORE });
    return null;
  }
  if (!writeFilmDocument(assetDocumentPath(name), { ref: url, mime: file.type, w: facts.w, h: facts.h })) {
    toast.add({ title: words.COULDNT_STORE });
    return null;
  }
  const ratio = facts.h > 0 ? facts.w / facts.h : 1;
  const label = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 60);
  return lay((record, id) => ({
    id,
    kind,
    asset: name,
    ...(label !== '' && !/[\p{Cc}\p{Cf}]/u.test(label) ? { name: label } : { name: nextName(record, words.KIND_NAMES[kind]) }),
    scene: '',
    at: 0,
    dur: kind === 'video' && Number.isFinite(facts.dur) && facts.dur > 0.1 ? Math.min(facts.dur, 300) : NEW_LAID_SECONDS,
    box: centredBox(0.4, ratio, aspect()),
    ...(kind === 'video' ? { from: 0, level: 1 } : {}),
  }));
}

/** Lays an asset the film already has (`kind` by its mime) at the playhead; for other parts of the page to call. */
export function layAsset(asset: string, kind: 'photo' | 'video', size: { w: number; h: number }, dur?: number): string | null {
  const ratio = size.h > 0 ? size.w / size.h : 1;
  return lay((record, id) => ({
    id,
    kind,
    asset,
    name: nextName(record, words.KIND_NAMES[kind]),
    scene: '',
    at: 0,
    dur: dur !== undefined && dur > 0.1 ? Math.min(dur, 300) : NEW_LAID_SECONDS,
    box: centredBox(0.4, ratio, aspect()),
    ...(kind === 'video' ? { from: 0, level: 1 } : {}),
  }));
}

/**
 * Stores a video part another part of the page made (trimmed and converted already) and lays it on its own row at
 * the playhead, shown whole inside the picture (`fit: contain`); `said` is read out once it is in. One undo step takes
 * it off again. The new item's id, or why it could not go in.
 */
export async function layVideoPart(video: Blob, size: { w: number; h: number }, dur: number, said: string): Promise<{ id: string } | { problem: string }> {
  const block = addBlock();
  if (block !== null) return { problem: block };
  const assets = maybeSession()?.assets ?? null;
  if (assets === null) return { problem: words.COULDNT_STORE };
  const name = assetName('video');
  let url: string;
  try {
    url = (await assets.upload(video, { name })).url;
  } catch {
    return { problem: words.COULDNT_STORE };
  }
  if (!writeFilmDocument(assetDocumentPath(name), { ref: url, mime: video.type, w: size.w, h: size.h })) return { problem: words.COULDNT_STORE };
  const id = lay(
    (record, next) => ({
      id: next,
      kind: 'video',
      asset: name,
      name: nextName(record, words.KIND_NAMES.video),
      scene: '',
      at: 0,
      dur: Math.min(Math.max(dur, 0.1), MAX_LAID_SECONDS),
      fit: 'contain',
      from: 0,
      level: 1,
    }),
    said,
  );
  return id === null ? { problem: words.COULDNT_STORE } : { id };
}
