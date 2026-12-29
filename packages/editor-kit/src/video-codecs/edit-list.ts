/**
 * The edit list of an MP4 or QuickTime track: which parts of its media are played, one after the other. The reader the
 * workers use keeps to the first edit, so a track with more of them is written part by part.
 */

import type { AudioSample, VideoSample } from 'mediabunny';
import { boxesIn, readMoov, type Box } from './boxes.ts';

export interface PlayedPart {
  /** Second of the playback it starts at. */
  at: number;
  /** Second of the media it starts at, counted from where the first part starts. */
  from: number;
  length: number;
}

/** A track's played parts; null when it has several edits that cannot be played one after the other. */
export type TrackParts = PlayedPart[] | null;

const MOST_EDITS = 1000;
const NORMAL_RATE = 0x10000;
/** Seconds by which a part may start inside the one before it (times are rounded to the file's time scales). */
const OVERLAP = 0.001;
/** Seconds by which the sound may outlast the picture. */
const SOUND_OVERHANG = 0.25;

interface Edit {
  length: number;
  media: number;
  rate: number;
}

/** A 32-bit field of a box whose version 1 has longer fields before it. */
const field = (view: DataView, box: Box, short: number, long: number): number => view.getUint32(box.from + (view.getUint8(box.from) === 1 ? long : short));

function editsOf(view: DataView, list: Box, movieScale: number, mediaScale: number): Edit[] | null {
  const wide = view.getUint8(list.from) === 1;
  const count = view.getUint32(list.from + 4);
  const bytes = wide ? 20 : 12;
  const first = list.from + 8;
  if (count > MOST_EDITS || first + count * bytes > list.to || !movieScale || !mediaScale) return null;
  return Array.from({ length: count }, (_, index) => {
    const entry = first + index * bytes;
    return {
      length: (wide ? Number(view.getBigUint64(entry)) : view.getUint32(entry)) / movieScale,
      media: (wide ? Number(view.getBigInt64(entry + 8)) : view.getInt32(entry + 4)) / mediaScale,
      rate: view.getUint32(entry + bytes - 4),
    };
  });
}

function partsFrom(edits: Edit[]): TrackParts {
  const parts: PlayedPart[] = [];
  let at = 0;
  let reached = 0;
  for (const { length, media, rate } of edits) {
    if (media < 0 || rate !== NORMAL_RATE || media < reached - OVERLAP) return null;
    parts.push({ at, from: media - edits[0]!.media, length });
    at += length;
    reached = media + length;
  }
  return parts;
}

/** The parts of every track with two or more edits, by track id, from the content of a `moov` box. */
export function movieParts(moov: DataView): Map<number, TrackParts> {
  const found = new Map<number, TrackParts>();
  const child = (type: string, parent?: Box): Box | undefined => boxesIn(moov, parent?.from ?? 0, parent?.to ?? moov.byteLength).find((box) => box.type === type);
  const movie = child('mvhd');
  if (!movie) return found;
  for (const track of boxesIn(moov, 0, moov.byteLength)) {
    if (track.type !== 'trak') continue;
    const header = child('tkhd', track);
    const wrapper = child('edts', track);
    const list = wrapper && child('elst', wrapper);
    const media = child('mdia', track);
    const mediaHeader = media && child('mdhd', media);
    if (!header || !list || !mediaHeader || moov.getUint32(list.from + 4) < 2) continue;
    const id = field(moov, header, 12, 20);
    const edits = editsOf(moov, list, field(moov, movie, 12, 20), field(moov, mediaHeader, 12, 20));
    const played = edits?.filter((edit) => edit.length > 0);
    if (!played) found.set(id, null);
    else if (played.length > 1) found.set(id, partsFrom(played));
  }
  return found;
}

/** {@link movieParts} of a file; empty when it is not such a file or cannot be read. */
export async function fileParts(file: Blob): Promise<Map<number, TrackParts>> {
  try {
    const moov = await readMoov(file);
    return moov ? movieParts(moov) : new Map();
  } catch {
    return new Map();
  }
}

export const partsLength = (parts: readonly PlayedPart[]): number => parts.reduce((sum, part) => sum + part.length, 0);

/** What of a video is played when its picture has several edits. */
export interface PlayedCut {
  picture: PlayedPart[];
  /** Null when the sound is played as it is. */
  sound: PlayedPart[] | null;
  /** Seconds the video plays for. */
  length: number;
  /** Second of the media (as the first edit counts it) after which nothing is played. */
  end: number;
}

/**
 * The cut to write a video with; null when it is played as one piece, or in a way that can only be written as one.
 * `soundLength` is what the sound track says, for one that has no parts of its own.
 */
export function playedCut(parts: ReadonlyMap<number, TrackParts>, pictureId: number, soundId: number | null, soundLength: number): PlayedCut | null {
  const picture = parts.get(pictureId);
  const sound = soundId === null ? undefined : parts.get(soundId);
  if (!picture || sound === null) return null;
  const seen = partsLength(picture);
  const heard = sound ? partsLength(sound) : soundLength;
  if (heard > seen + SOUND_OVERHANG) return null;
  const ends = (sound ? [...picture, ...sound] : picture).map((part) => part.from + part.length);
  return { picture, sound: sound ?? null, length: Math.max(seen, heard), end: Math.max(heard, ...ends) };
}

interface PlayedSpan {
  /** Seconds of the media, inside the span asked for. */
  start: number;
  end: number;
  /** Second of the playback it starts at. */
  at: number;
}

/** The pieces of the media between `start` and `end` that are played. */
export function playedSpans(parts: readonly PlayedPart[], start: number, end: number): PlayedSpan[] {
  return parts.flatMap((part) => {
    const from = Math.max(start, part.from);
    const to = Math.min(end, part.from + part.length);
    return from < to ? [{ start: from, end: to, at: part.at + from - part.from }] : [];
  });
}

const TICK = 0.0001;

/** When a frame shown from `start` to `end` of the media is played, on the `fps` grid when there is one; null when it never is. */
export function framePlace(parts: readonly PlayedPart[], start: number, end: number, fps?: number): { at: number; length: number } | null {
  const spans = playedSpans(parts, start, end);
  const last = spans.at(-1);
  if (!last) return null;
  const until = last.at + last.end - last.start;
  for (const span of spans) {
    const at = fps === undefined ? span.at : Math.max(0, Math.ceil((span.at - TICK) * fps)) / fps;
    if (at < span.at + span.end - span.start - TICK) return { at, length: until - at };
  }
  return null;
}

/** Moves a frame to when it is played; null for one that is not, telling `skipped`. */
export const placeFrame =
  (parts: readonly PlayedPart[], fps: number | undefined, skipped: () => void) =>
  <F extends Pick<VideoSample, 'timestamp' | 'duration' | 'setTimestamp' | 'setDuration'>>(frame: F): F | null => {
    const place = framePlace(parts, frame.timestamp, frame.timestamp + frame.duration, fps);
    if (!place) {
      skipped();
      return null;
    }
    frame.setTimestamp(place.at);
    if (fps === undefined) frame.setDuration(place.length);
    return frame;
  };

/** Cuts a piece of sound to what of it is played, each at its time. */
export const placeSound =
  (parts: readonly PlayedPart[]) =>
  (sound: AudioSample): AudioSample[] =>
    playedSpans(parts, sound.timestamp, sound.timestamp + sound.duration).flatMap((span) => {
      const [first, last] = [span.start, span.end].map((second) => Math.round((second - sound.timestamp) * sound.sampleRate));
      if (first! >= last!) return [];
      const piece = sound.trim(first!, last!);
      piece.setTimestamp(span.at);
      return [piece];
    });
