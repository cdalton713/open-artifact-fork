/** Reading a sound a presentation carries: an MP3's frames without its tags, and any other sound decoded to a small wave file. */

import { AudioSampleSink, BufferSource, EncodedPacketSink, Input, MP3, MP4, WAVE, type InputAudioTrack } from 'mediabunny';
import { fittingRate, MonoTake, monoWave } from '../lib/plain-wave.ts';

const MOST_RATE = 24_000;
const LEAST_RATE = 8_000;

async function withTrack<T>(bytes: Uint8Array, work: (track: InputAudioTrack) => Promise<T>): Promise<T | null> {
  const input = new Input({ source: new BufferSource(bytes), formats: [MP3, WAVE, MP4] });
  try {
    const track = await input.getPrimaryAudioTrack();
    return track && (await work(track));
  } finally {
    input.dispose();
  }
}

/** The frames of an MP3 one after another, without the title, cover picture and other tags around them. */
export function mp3Frames(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
  return withTrack(bytes, async (track) => {
    const frames: Uint8Array[] = [];
    let length = 0;
    for await (const { data } of new EncodedPacketSink(track).packets()) {
      frames.push(data);
      length += data.length;
    }
    if (!length) return null;
    const out = new Uint8Array(length);
    let at = 0;
    for (const frame of frames) {
      out.set(frame, at);
      at += frame.length;
    }
    return out;
  });
}

/** A mono 16-bit wave of the sound that fits in `most` bytes; null when it is too long for that or cannot be read. */
export function smallWave(bytes: Uint8Array, most: number): Promise<Uint8Array<ArrayBuffer> | null> {
  return withTrack(bytes, async (track) => {
    const seconds = await track.computeDuration();
    if (!(seconds > 0) || seconds > most / 2 / LEAST_RATE) return null;
    const rate = fittingRate(seconds, most, LEAST_RATE, MOST_RATE);
    if (!(await track.canDecode())) {
      if (typeof OfflineAudioContext === 'undefined') return null;
      const context = new OfflineAudioContext(1, 1, rate);
      const read = await context.decodeAudioData(bytes.slice().buffer);
      const mono = new OfflineAudioContext(1, Math.max(1, read.length), rate);
      const source = new AudioBufferSourceNode(mono, { buffer: read });
      source.connect(mono.destination);
      source.start();
      return monoWave((await mono.startRendering()).getChannelData(0), rate);
    }
    const take = new MonoTake(rate, seconds);
    for await (const sample of new AudioSampleSink(track).samples()) {
      const channels = Array.from({ length: sample.numberOfChannels }, (_unused, planeIndex) => {
        const plane = new Float32Array(sample.numberOfFrames);
        sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
        return plane;
      });
      const { sampleRate } = sample;
      sample.close();
      if (!take.add(channels, sampleRate)) return null;
    }
    return take.wave();
  });
}
