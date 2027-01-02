import {
  AudioSample,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  WEBM,
  WebMOutputFormat,
  type EncodedPacket,
  type InputAudioTrack,
} from 'mediabunny-shrink';
import { playedSpans, type PlayedPart } from '../video-codecs/edit-list.ts';
import { SOUND_COPY_MAX_BYTES, type ShrinkCodec } from './plan.ts';

export const samplesForEdits = (parts: PlayedPart[]) => (sample: AudioSample): AudioSample[] => {
  const { timestamp, duration, numberOfChannels, sampleRate } = sample;
  const channels = Math.min(numberOfChannels, 2);
  const output: AudioSample[] = [];
  for (const span of playedSpans(parts, timestamp, timestamp + duration)) {
    const first = Math.round(sampleRate * (span.start - timestamp));
    const count = Math.round(sampleRate * (span.end - timestamp)) - first;
    if (count <= 0) continue;
    if (!first && count === sample.numberOfFrames && channels === numberOfChannels) {
      const whole = sample.clone();
      whole.setTimestamp(span.at);
      output.push(whole);
      continue;
    }
    const data = new Float32Array(count * channels);
    const format = 'f32-planar';
    for (let planeIndex = 0; planeIndex < channels; planeIndex++) {
      const plane = data.subarray(planeIndex * count, planeIndex * count + count);
      sample.copyTo(plane, { planeIndex, format, frameOffset: first, frameCount: count });
    }
    output.push(new AudioSample({ data, format, numberOfChannels: channels, sampleRate, timestamp: span.at }));
  }
  return output;
};

/** A packet can only be copied whole. Its first sample decides whether it belongs in the cut. */
export function atPlaybackTime(parts: readonly PlayedPart[], time: number): number | null {
  const part = parts.find(item => item.from <= time && time < item.from + item.length);
  return part ? part.at + (time - part.from) : null;
}

async function* selectedPackets(track: InputAudioTrack, parts: PlayedPart[]): AsyncGenerator<EncodedPacket> {
  const end = parts.reduce((last, part) => Math.max(last, part.from + part.length), 0);
  for await (const packet of new EncodedPacketSink(track).packets()) {
    if (packet.timestamp >= end) break;
    const timestamp = atPlaybackTime(parts, packet.timestamp);
    if (timestamp !== null) yield timestamp === packet.timestamp ? packet : packet.clone({ timestamp });
  }
}

/** The browser cannot encode sound. Interleave the retained packets with the
 * finished picture, keeping the picture alone if the mux fails or grows too large. */
export async function attachSound(picture: ArrayBuffer, sound: InputAudioTrack, parts: PlayedPart[], codec: ShrinkCodec): Promise<ArrayBuffer | null> {
  const input = new Input({ source: new BufferSource(picture), formats: [MP4, WEBM] });
  const format = codec === 'avc' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat();
  const output = new Output({ format, target: new BufferTarget() });
  const packets = selectedPackets(sound, parts);
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video?.codec || sound.codec !== (codec === 'avc' ? 'aac' : 'opus')) return null;
    const [videoConfig, audioConfig] = await Promise.all([video.getDecoderConfig(), sound.getDecoderConfig()]);
    if (!videoConfig || !audioConfig) return null;
    const images = new EncodedVideoPacketSource(video.codec);
    const audio = new EncodedAudioPacketSource(sound.codec);
    output.addVideoTrack(images);
    output.addAudioTrack(audio);
    await output.start();

    let imageHeader: EncodedVideoChunkMetadata | undefined = { decoderConfig: videoConfig };
    let soundHeader: EncodedAudioChunkMetadata | undefined = { decoderConfig: audioConfig };
    let remaining = SOUND_COPY_MAX_BYTES - picture.byteLength;
    let next = await packets.next();
    const before = async (until: number): Promise<void> => {
      while (!next.done && next.value.timestamp < until) {
        remaining -= next.value.byteLength;
        if (remaining < 0) throw new Error('The combined video is too large.');
        await audio.add(next.value, soundHeader);
        soundHeader = undefined;
        next = await packets.next();
      }
    };
    for await (const frame of new EncodedPacketSink(video).packets()) {
      await before(frame.timestamp);
      await images.add(frame, imageHeader);
      imageHeader = undefined;
    }
    await before(Infinity);
    await output.finalize();
    return output.target.buffer;
  } catch {
    return null;
  } finally {
    if (output.state === 'started') void output.cancel().catch(() => undefined);
    await packets.return(undefined);
    input.dispose();
  }
}
