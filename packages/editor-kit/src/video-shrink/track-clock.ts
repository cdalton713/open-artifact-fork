const MICROSECONDS = 1_000_000;
const GAP_SECONDS = 0.05;

export const RATE_SAMPLE = 120;

/** The first quartile is less sensitive to a single short frame than the shortest interval. */
export function variableRate(stamps: readonly number[], average: number): boolean {
  const sorted = [...stamps].sort((a, b) => a - b);
  const steps: number[] = [];
  for (let i = 1; i < sorted.length; i++) steps.push(sorted[i] - sorted[i - 1]);
  steps.sort((a, b) => a - b);
  return steps.length > 0 && 1 / steps[steps.length >> 2] > average * 1.1;
}

export function packetSeconds(codec: string, rate: number, bytes?: Uint8Array): number | null {
  if (codec === 'mp3') return (rate >= 32000 ? 1152 : 576) / rate;
  if (codec.startsWith('mp4a.40.')) return 1024 / rate;
  if (codec !== 'opus') return null;
  const toc = bytes?.[0] ?? 0;
  const config = toc >>> 3;
  const frames = (toc & 3) === 3 ? (bytes?.[1] ?? 0) & 63 : (toc & 3) ? 2 : 1;
  const index = config & 3;
  const ms = config >= 16 ? 2.5 * (1 << index) : config >= 12 ? 10 << (index & 1) : index === 3 ? 60 : 10 << index;
  return frames * ms / 1000;
}

export interface SoundPacket {
  timestamp: number;
  seconds: number;
}

/** All three fields are in microseconds, like the decoder's timestamps. */
export interface SoundSchedule {
  origin: number;
  times: number[];
  delay: number[];
}

export function soundSchedule(packets: readonly SoundPacket[], first: number): SoundSchedule {
  const origin = Math.round(first * MICROSECONDS);
  const times: number[] = [];
  const delay: number[] = [];
  let elapsed = 0;
  for (const packet of packets) {
    elapsed += packet.seconds;
    times.push(Math.round(packet.timestamp * MICROSECONDS));
    delay.push(packet.timestamp - packets[0].timestamp - elapsed + packet.seconds);
  }
  // A timestamp that briefly moves ahead of its neighbours is jitter. Only keep the part that persists.
  for (let i = delay.length - 1; i > 0; i--) delay[i - 1] = Math.min(delay[i - 1], delay[i]);
  let counted = 0;
  let previous = delay[0];
  let extra = 0;
  for (let i = 0; i < times.length; i++) {
    const ahead = delay[i];
    const gap = ahead - Math.max(previous, counted);
    if (gap > GAP_SECONDS) {
      if (times[i] > origin) extra += MICROSECONDS * gap;
      counted = ahead;
    }
    previous = ahead;
    delay[i] = extra;
  }
  return { times, origin, delay };
}

function findStamp(stamps: readonly number[], target: number): number {
  let start = 0;
  let limit = stamps.length;
  while (limit > start) {
    const at = (start + limit - 1) >>> 1;
    const d = stamps[at] - target;
    if (Math.abs(d) <= 2) return at;
    if (d > 0) limit = at;
    else start = at + 1;
  }
  return -1;
}

interface ExpectedFrame {
  length: number;
  delay: number;
}

/** Pair decoder inputs with outputs while there is one output for every input.
 * Stop advancing the correction if the decoder changes the sample boundaries. */
export class AudioClock {
  private readonly schedule: SoundSchedule;
  private frames: ExpectedFrame[] = [];
  private offset: number | undefined;
  private next: number | undefined;
  private delay = 0;
  private tracking = true;

  constructor(schedule: SoundSchedule) {
    this.schedule = schedule;
  }

  reset(): void {
    this.frames.length = 0;
    this.tracking = true;
    this.next = undefined;
    this.offset = undefined;
    this.delay = 0;
  }

  expect(time: number, seconds: number | null): void {
    if (!this.tracking) return;
    const { origin, times, delay } = this.schedule;
    if (this.offset === undefined) this.offset = Math.abs(time) <= 2 && Math.abs(time - origin) > 2 ? origin : 0;
    const index = findStamp(times, time + this.offset);
    if (index === -1 || seconds === null) {
      this.tracking = false;
      this.frames.length = 0;
    } else {
      this.frames.push({ length: seconds, delay: delay[index] });
    }
  }

  timestamp(time: number, seconds: number): number {
    if (!this.tracking) return time + this.delay;
    const frame = this.frames.shift();
    const discontinuity = this.next !== undefined && Math.abs(time - this.next) > GAP_SECONDS * MICROSECONDS;
    if (discontinuity) this.delay = 0;
    if (!frame || discontinuity || seconds > 1.25 * frame.length || (this.next !== undefined && seconds < 0.75 * frame.length)) {
      this.tracking = false;
      this.frames.length = 0;
    } else {
      this.delay = frame.delay;
      this.next = time + seconds * MICROSECONDS;
    }
    return time + this.delay;
  }
}
