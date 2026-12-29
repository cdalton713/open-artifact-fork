import { EncodedPacketSink, type InputAudioTrack } from 'mediabunny-shrink';
import { AudioClock, packetSeconds, soundSchedule, type SoundPacket, type SoundSchedule } from './track-clock.ts';

const READ_MS = 10_000;
const LOOK_AHEAD = 500;

export interface AudioRange {
  start?: number;
  end?: number;
}

async function readSchedule(track: InputAudioTrack & { getPreRollDuration?: () => Promise<number> }, trim: AudioRange | undefined, expires: number): Promise<SoundSchedule | null> {
  const config = await track.getDecoderConfig();
  if (!config || packetSeconds(config.codec, config.sampleRate) === null) return null;
  const packets = new EncodedPacketSink(track);
  const head = await packets.getFirstPacket();
  if (!head) return null;
  const start = trim?.start ?? Math.max(0, head.timestamp);
  const first = (await packets.getPacket(start))?.timestamp ?? start;
  const rewind = await track.getPreRollDuration?.() ?? 0;
  const from = await packets.getKeyPacket(first - rewind) ?? head;
  const before = await packets.getPacket(from.timestamp - 1) ?? from;
  const list: SoundPacket[] = [];
  let tail = 0;
  for await (const packet of packets.packets(before)) {
    if (performance.now() > expires) return null;
    if (trim?.end !== undefined && packet.timestamp >= trim.end && ++tail > LOOK_AHEAD) break;
    const seconds = packetSeconds(config.codec, config.sampleRate, packet.data);
    if (seconds === null) break;
    list.push({ timestamp: packet.timestamp, seconds });
  }
  return soundSchedule(list, from.timestamp);
}

function moveSample(data: AudioData, time: number): AudioData {
  const { format, numberOfChannels, sampleRate, numberOfFrames } = data;
  if (!format || data.timestamp === time) return data;
  const planes = format.endsWith('-planar') ? numberOfChannels : 1;
  const size = data.allocationSize({ planeIndex: 0 });
  const samples = new Uint8Array(planes * size);
  for (let plane = 0; plane < planes; plane++) data.copyTo(samples.subarray(size * plane), { planeIndex: plane });
  const shifted = new AudioData({ data: samples, format, numberOfChannels, sampleRate, numberOfFrames, timestamp: time });
  data.close();
  return shifted;
}

function timedDecoder(Native: typeof AudioDecoder, schedule: SoundSchedule): typeof AudioDecoder {
  return class extends Native {
    private readonly clock: AudioClock;
    private duration: (chunk: EncodedAudioChunk) => number | null = () => null;

    constructor(options: AudioDecoderInit) {
      const clock = new AudioClock(schedule);
      super({
        error: options.error,
        output: data => options.output(moveSample(data, clock.timestamp(data.timestamp, data.numberOfFrames / data.sampleRate))),
      });
      this.clock = clock;
    }

    override configure(options: AudioDecoderConfig): void {
      super.configure(options);
      this.clock.reset();
      const { codec, sampleRate } = options;
      const fixed = packetSeconds(codec, sampleRate);
      this.duration = codec !== 'opus' ? () => fixed : chunk => {
        const payload = new Uint8Array(chunk.byteLength);
        chunk.copyTo(payload);
        return packetSeconds(codec, sampleRate, payload);
      };
    }

    override decode(input: EncodedAudioChunk): void {
      this.clock.expect(input.timestamp, this.duration(input));
      super.decode(input);
    }

    override reset(): void {
      super.reset();
      this.clock.reset();
    }

    override async flush(): Promise<void> {
      await super.flush();
      this.clock.reset();
    }
  };
}

/** Correct gaps before resampling combines packets. Only install the wrapper in
 * this worker and only during one transcode with persistent gaps in the sound. */
export async function followPacketTimes(track: InputAudioTrack, trim?: AudioRange): Promise<(() => void) | null> {
  if (typeof AudioDecoder !== 'function') return null;
  const Native = AudioDecoder;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const schedule = await Promise.race([
      readSchedule(track, trim, performance.now() + READ_MS),
      new Promise<null>(done => { timer = setTimeout(() => done(null), READ_MS); }),
    ]);
    if (!schedule || !schedule.delay.some(Boolean)) return null;
    globalThis.AudioDecoder = timedDecoder(Native, schedule);
    return () => { globalThis.AudioDecoder = Native; };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
