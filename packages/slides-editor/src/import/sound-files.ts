/** The sounds of an imported presentation as the deck keeps them: MP3 or a wave file, each and all of them within a size. */

import { bareWave } from '../lib/plain-wave.ts';

const MOST_BYTES = 16 * 1024 * 1024;
const MOST_BYTES_TOGETHER = 200 * 1024 * 1024;
const MOST_DECODING_MS = 60_000;

export interface SoundReaders {
  mp3Frames(bytes: Uint8Array): Promise<Uint8Array | null>;
  smallWave(bytes: Uint8Array, most: number): Promise<Uint8Array | null>;
}

const readers = (): Promise<SoundReaders> => import('./sound-decode.ts');

/** The ending the deck's file of a sound of this type has. */
export const soundEnding = (mime: string): 'mp3' | 'wav' => (mime === 'audio/mpeg' ? 'mp3' : 'wav');

/**
 * Makes each sound small enough to keep. An MP3 loses its tags and a PCM wave its extra chunks; a wave that is still
 * too large, or in another coding, and an M4A are decoded to a mono wave, for up to a minute over the whole import.
 * Answers null for a sound that cannot be kept.
 */
export function soundKeeper(read: () => Promise<SoundReaders> = readers, now: () => number = () => performance.now()) {
  let room = MOST_BYTES_TOGETHER;
  let decoding = MOST_DECODING_MS;
  return async (bytes: Uint8Array, mime: string): Promise<Uint8Array | null> => {
    if (bytes.length > room) return null;
    const fits = (sound: Uint8Array | null): sound is Uint8Array => sound !== null && sound.length <= Math.min(room, MOST_BYTES);
    let sound: Uint8Array | null;
    if (soundEnding(mime) === 'mp3') sound = await (await read()).mp3Frames(bytes);
    else {
      const bare = mime === 'audio/wav' ? bareWave(bytes) : null;
      sound = bare;
      if (!bare || bare.length > MOST_BYTES) {
        if (decoding <= 0) return null;
        const { smallWave } = await read();
        const started = now();
        try {
          sound = await smallWave(bare ?? bytes, MOST_BYTES);
        } finally {
          decoding -= now() - started;
        }
      }
    }
    if (!fits(sound)) return null;
    room -= sound.length;
    return sound;
  };
}
