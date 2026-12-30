import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input, type InputAudioTrack } from 'mediabunny';

interface PacketStamp {
  timestamp: number;
  seconds: number;
}

interface Break {
  index: number;
  seconds: number;
}

interface Rest {
  /** Time in concatenated PCM, with the missing samples not yet inserted. */
  at: number;
  seconds: number;
}

export interface SoundClock {
  first: number;
  length: number;
  rests: Rest[];
  priming: number;
}

/** Decoders that deliver adjacent packets need the missing time added back. An observed jump means the decoder did that itself. */
export function sampleClock(clock: SoundClock | null, origin = 0): (timestamp: number, duration: number) => number {
  let offset = 0;
  let next = 0;
  let end: number | undefined;
  return (timestamp, duration) => {
    if (!clock?.rests.length) return timestamp;
    if (end !== undefined && Math.abs(timestamp - end) > JITTER) {
      clock = null;
      return timestamp;
    }
    end = timestamp + duration;
    const elapsed = timestamp + origin - clock.first;
    while (next < clock.rests.length && elapsed + 0.0001 >= clock.rests[next]!.at) {
      offset += clock.rests[next++]!.seconds;
    }
    return timestamp + offset;
  };
}

const JITTER = 0.05;
const CHECK_AFTER_END = 4000;

/** Walk backwards so a timestamp jump counts only if every later packet stays ahead. */
export function packetBreaks(stamps: readonly PacketStamp[]): Break[] {
  if (stamps.length < 2) return [];
  const origin = stamps[0]!.timestamp;
  const lead: number[] = [];
  let duration = 0;
  for (const { timestamp, seconds } of stamps) {
    duration += seconds;
    lead.push(timestamp - origin - duration + seconds);
  }
  const steps: Array<{ index: number; before: number; after: number }> = [];
  let low = lead.at(-1)!;
  for (let i = lead.length - 2; i >= 0; i--) {
    const before = lead[i]!;
    if (low - before > JITTER) steps.push({ index: i + 1, before, after: low });
    low = Math.min(low, before);
  }
  let used = 0;
  const breaks: Break[] = [];
  for (const { index, before, after } of steps.reverse()) {
    const seconds = after - Math.max(used, before);
    if (seconds <= JITTER) continue;
    used = after;
    breaks.push({ index, seconds });
  }
  return breaks;
}

type AudioFormat = Pick<InputAudioTrack, 'codec' | 'sampleRate' | 'numberOfChannels'>;

/** Packet durations in a container may include a missing interval. Count samples from the codec instead. */
export function payloadSeconds(format: AudioFormat, bytes: Uint8Array): number | null {
  const { codec, sampleRate: hz, numberOfChannels: channels } = format;
  if (!codec || !(hz > 0) || !(channels > 0)) return null;
  switch (codec) {
    case 'aac': return 1024 / hz;
    case 'mp3': return (hz >= 32_000 ? 1152 : 576) / hz;
    case 'alaw':
    case 'ulaw': return bytes.length / channels / hz;
    case 'opus': {
      if (!bytes.length) return null;
      const info = bytes[0]!;
      const mode = info >>> 3;
      const milliseconds = mode >= 16 ? 2.5 * (1 << (mode & 3))
        : mode >= 12 ? 10 * (1 << (mode & 1))
        : Math.min(60, 10 * (1 << (mode & 3)));
      const count = (info & 3) === 3 ? (bytes[1] ?? 0) & 63 : (info & 3) === 0 ? 1 : 2;
      return count * milliseconds / 1000;
    }
    default: {
      const bits = /^pcm-\w(\d+)/.exec(codec)?.[1];
      return bits ? bytes.length * 8 / Number(bits) / channels / hz : null;
    }
  }
}

async function decoderLead(track: InputAudioTrack): Promise<number> {
  if (track.codec === 'aac') return Math.max(0.07, 2112 / track.sampleRate);
  if (track.codec !== 'opus') return 0.07;
  const bytes = (await track.getDecoderConfig())?.description;
  if (!bytes || bytes.byteLength < 12) return 0.07;
  const data = ArrayBuffer.isView(bytes) ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);
  return Math.max(0.07, data.getUint16(10, true) / 48_000);
}

export async function soundClock(track: InputAudioTrack, from = 0, end = Infinity, active?: () => boolean): Promise<SoundClock | null> {
  const reader = new EncodedPacketSink(track);
  const head = from > 0 ? await reader.getPacket(from) : null;
  const stamps: PacketStamp[] = [];
  const at: number[] = [];
  let length = 0;
  let after = 0;
  const metadataOnly = track.codec === 'aac' || track.codec === 'mp3';
  for await (const packet of reader.packets(head ?? undefined, undefined, { metadataOnly })) {
    if (active && !active()) return null;
    if (packet.timestamp >= end && (packet.timestamp >= end + 10 || ++after > CHECK_AFTER_END)) break;
    const seconds = payloadSeconds(track, packet.data);
    if (!seconds || stamps.length >= 1_000_000) return null;
    stamps.push({ timestamp: packet.timestamp, seconds });
    at.push(length);
    if (packet.timestamp < end) length += seconds;
  }
  if (!stamps.length) return null;
  let first = stamps[0]!.timestamp;
  const rests: Rest[] = [];
  for (const pause of packetBreaks(stamps)) {
    if (stamps[pause.index]!.timestamp >= end) continue;
    const skip = pause.index === 1 ? Math.min(pause.seconds, Math.max(0, from - first - at[1]!)) : 0;
    first += skip;
    rests.push({ at: at[pause.index]!, seconds: pause.seconds - skip });
  }
  return { rests, first, length, priming: await decoderLead(track) };
}

type MakeBuffer = (options: AudioBufferOptions) => AudioBuffer;

/** Some decoders supply their own silence. Only pad PCM whose length agrees with the compressed payload. */
export function padSound(buffer: AudioBuffer, clock: SoundClock, make: MakeBuffer = (options) => new AudioBuffer(options)): AudioBuffer {
  const lead = clock.length - buffer.duration;
  if (!clock.rests.length || lead < -0.001 || lead > clock.priming + 0.001) return buffer;
  const { sampleRate, numberOfChannels } = buffer;
  const gaps = clock.rests.map(({ at, seconds }) => ({
    frame: Math.max(0, Math.min(buffer.length, Math.round((at - lead) * sampleRate))),
    frames: Math.round(seconds * sampleRate),
  }));
  const length = gaps.reduce((sum, gap) => sum + gap.frames, buffer.length);
  if (length <= buffer.length || length > 1800 * sampleRate || !Number.isSafeInteger(length)) return buffer;
  const out = make({ length, sampleRate, numberOfChannels });
  let read = 0;
  let skip = 0;
  function copy(stop: number): void {
    for (let ch = 0; ch < numberOfChannels; ch++) {
      out.getChannelData(ch).set(buffer.getChannelData(ch).subarray(read, stop), read + skip);
    }
    read = stop;
  }
  for (const gap of gaps) {
    copy(gap.frame);
    skip += gap.frames;
  }
  copy(buffer.length);
  return out;
}

export async function alignClipAudio(bytes: ArrayBuffer, buffer: AudioBuffer): Promise<AudioBuffer> {
  const media = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  try {
    const track = await media.getPrimaryAudioTrack();
    const clock = track && await soundClock(track);
    return clock ? padSound(buffer, clock) : buffer;
  } catch {
    return buffer;
  } finally {
    media.dispose();
  }
}
