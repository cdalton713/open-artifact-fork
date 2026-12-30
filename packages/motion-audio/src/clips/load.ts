import { soundStem, type ClipSoundUse } from '@openartifactsai/motion-core';
import { loudnessGain, measureIntegratedLoudness } from '../loudness.ts';
import type { PcmSource } from '../loudness.ts';
import type { TakeDecoder } from '../narration/decode.ts';
import { FOOTAGE_MOST_SECONDS, FOOTAGE_LOUDNESS, FOOTAGE_MOST_BOOST_DB, placeFootage } from './footage.ts';
import type { BufferMaker, Footage, FootageUse } from './footage.ts';

/** A clip's file larger than this is not decoded for its sound. */
export const MOST_FOOTAGE_FILE_BYTES = 64 * 1024 * 1024;
/** A clip's sound longer than this, decoded, is not played. */
export const MOST_FOOTAGE_FILE_SECONDS = 1800;
/** Scan minute-long sections until one contains sound above the noise floor. */
const MEASURE_SECONDS = 60;
const SILENT_LUFS = -55;
/** How long the decoder is given for a sound copied into another file. */
export const REWRAPPED_DECODE_MS = 15_000;

export interface FootageOptions {
  /** False once the film has moved on, so a stale decode stops early. */
  readonly isCurrent?: () => boolean;
  readonly decoder?: TakeDecoder | null;
  readonly make?: BufferMaker;
  /** Observes a decoded source or an excerpt positioned at the given source offset. */
  readonly onDecoded?: (name: string, sound: AudioBuffer, uses: readonly ClipSoundUse[], offset: number) => void;
  /** The physical source may change without a change to its film name or size. */
  readonly sourceKey?: (name: string) => string;
  /** A fresh read of just the selected interval, for video files too big for decodeAudioData. */
  readonly readPart?: (name: string, from: number, duration: number) => Promise<AudioBuffer | null> | undefined;
  /** The file or selected excerpt decoded but has no audible content. */
  readonly onSilent?: (name: string) => void;
  /** Called when the file itself is unavailable. */
  readonly onUnread?: (name: string) => void;
  /** The file's sound copied into a file the decoder may take instead (Opus from an MP4 into a WebM); null when not. */
  readonly rewrap?: (bytes: ArrayBuffer) => Promise<ArrayBuffer | null>;
  /** A container may carry discontinuities not present in the decoder's samples. */
  readonly align?: (bytes: ArrayBuffer, buffer: AudioBuffer) => Promise<AudioBuffer>;
}

/** What a decoded file's sound comes to, kept by its source and size so a reload of the same file is not decoded again. */
interface Decoded {
  readonly buffer: AudioBuffer | null;
  readonly gain: number;
}

const decodedFiles = new Map<string, Decoded>();
/** Decoded files kept, newest last. */
const FILES_KEPT = 8;
const warned = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

function defaultDecoder(): TakeDecoder | null {
  return typeof OfflineAudioContext === 'undefined' ? null : new OfflineAudioContext(1, 1, 48000);
}

/** Level the first audible section. A final second on its own is too short to retry. */
export function footageGain(buffer: PcmSource): number {
  const { sampleRate, numberOfChannels } = buffer;
  const frames = Math.max(1, Math.round(MEASURE_SECONDS * sampleRate));
  for (let start = 0; start < buffer.length; start += frames) {
    const end = Math.min(buffer.length, start + frames);
    const report = measureIntegratedLoudness({
      sampleRate,
      numberOfChannels,
      length: end - start,
      getChannelData: (channel) => buffer.getChannelData(channel).subarray(start, end),
    });
    if (report.lufs > SILENT_LUFS) return Math.min(loudnessGain(report, FOOTAGE_LOUDNESS), 10 ** (FOOTAGE_MOST_BOOST_DB / 20));
    if (buffer.length - end <= sampleRate) break;
  }
  return 0;
}

/** Decodes the sound copied into another file, giving up after {@link REWRAPPED_DECODE_MS}. */
async function decodeRewrapped(
  bytes: ArrayBuffer,
  decoder: TakeDecoder,
  rewrap: NonNullable<FootageOptions['rewrap']>,
): Promise<AudioBuffer | null> {
  const copied = await rewrap(bytes).catch((): null => null);
  if (copied === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(resolve, REWRAPPED_DECODE_MS, null)));
  try {
    return await Promise.race([decoder.decodeAudioData(copied).catch((): null => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function decodeFile(
  name: string,
  bytes: ArrayBuffer,
  decoder: TakeDecoder,
  rewrap?: FootageOptions['rewrap'],
  source = name,
  align?: FootageOptions['align'],
): Promise<Decoded> {
  const effect = soundStem(name) !== null;
  const key = `${source}\n${bytes.byteLength}\n${align !== undefined}\n${effect}`;
  const kept = decodedFiles.get(key);
  if (kept !== undefined) return kept;
  let decoded: Decoded = { buffer: null, gain: 1 };
  if (bytes.byteLength > MOST_FOOTAGE_FILE_BYTES) {
    warnOnce(`big:${name}`, `video "${name}": the file is too large to play its sound`);
  } else {
    let buffer = await decoder.decodeAudioData(bytes.slice(0)).catch((): null => null);
    if (buffer === null && rewrap !== undefined) buffer = await decodeRewrapped(bytes, decoder, rewrap);
    if (buffer && buffer.duration <= MOST_FOOTAGE_FILE_SECONDS && align) {
      const original = buffer;
      buffer = await align(bytes, buffer).catch(() => original);
    }
    if (buffer === null || buffer.length === 0) warnOnce(`none:${name}`, `video "${name}": the file has no sound to play`);
    else if (buffer.duration > MOST_FOOTAGE_FILE_SECONDS) warnOnce(`long:${name}`, `video "${name}": the file's sound is too long to play`);
    else decoded = { buffer, gain: effect ? 1 : footageGain(buffer) };
  }
  decodedFiles.set(key, decoded);
  for (const oldest of decodedFiles.keys()) {
    if (decodedFiles.size <= FILES_KEPT) break;
    decodedFiles.delete(oldest);
  }
  return decoded;
}

/**
 * Decodes the files the sounding clips name, once each, and cuts their footage. `bytesOf` gives a file's bytes by its
 * asset name, or null where there are none. Null when nothing is heard, or when the film moved on meanwhile.
 */
export async function loadFootage(
  uses: readonly ClipSoundUse[],
  bytesOf: (name: string) => Promise<ArrayBuffer | null>,
  options: FootageOptions = {},
): Promise<Footage | null> {
  if (uses.length === 0) return null;
  const decoder = options.decoder === undefined ? defaultDecoder() : options.decoder;
  if (decoder === null) return null;
  const selected: FootageUse[] = [];
  const sounds = new Map<string, AudioBuffer>();
  const gains = new Map<string, number>();
  function keep(name: string, buffer: AudioBuffer, gain: number): void {
    sounds.set(name, buffer);
    gains.set(name, gain);
  }
  // Read bounded excerpts first. Other requests for the same upload share a single decode.
  const names = new Set<string>();
  const isCurrent = options.isCurrent ?? (() => true);
  let streamed = 0;
  for (const use of uses) {
    if (!isCurrent()) return null;
    const from = use.loop ? 0 : use.second;
    const seconds = use.second - from + use.dur * use.rate;
    if (streamed + use.dur > FOOTAGE_MOST_SECONDS) continue;
    const read = options.readPart?.(use.name, from, seconds);
    if (read === undefined) {
      names.add(use.name);
      selected.push(use);
      continue;
    }
    streamed += use.dur;
    const buffer = await read.catch(() => {
      options.onUnread?.(use.name);
      return null;
    });
    if (!buffer || !isCurrent()) continue;
    const gain = soundStem(use.name) === null ? footageGain(buffer) : 1;
    if (gain === 0) {
      options.onSilent?.(use.name);
      continue;
    }
    const bufferId = '\0' + selected.length;
    const part = { ...use, second: use.second - from };
    options.onDecoded?.(use.name, buffer, [part], from);
    selected.push({ ...part, bufferId });
    keep(bufferId, buffer, gain);
  }
  for (const name of names) {
    if (!isCurrent()) return null;
    const bytes = await bytesOf(name).catch((): null => null);
    if (bytes === null) {
      options.onUnread?.(name);
      continue;
    }
    const decoded = await decodeFile(name, bytes, decoder, options.rewrap, options.sourceKey?.(name), options.align);
    if (!isCurrent()) return null;
    if (decoded.buffer === null || decoded.gain === 0) {
      options.onSilent?.(name);
      continue;
    }
    options.onDecoded?.(name, decoded.buffer, uses, 0);
    keep(name, decoded.buffer, decoded.gain);
  }
  if (!isCurrent() || sounds.size === 0) return null;
  return placeFootage(selected, sounds, { gains, ...(options.make ? { make: options.make } : {}) });
}
