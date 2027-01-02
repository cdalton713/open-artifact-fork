/** Sounds as plain wave files: one read down to its format and samples, and a mono 16-bit one written from decoded samples. */

const HEADER = 44;
const PCM = 1;
const EXTENSIBLE = 0xfffe;

const dataView = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function write(bytes: Uint8Array, at: number, text: string): void {
  for (let index = 0; index < text.length; index++) bytes[at + index] = text.charCodeAt(index);
}

const tag = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));

/** A wave file of these samples behind this format. */
function waveOf(format: Uint8Array, samples: Uint8Array): Uint8Array<ArrayBuffer> {
  const dataAt = 20 + format.length;
  const out = new Uint8Array(dataAt + 8 + samples.length);
  const view = dataView(out);
  write(out, 0, 'RIFF');
  view.setUint32(4, out.length - 8, true);
  write(out, 8, 'WAVEfmt ');
  view.setUint32(16, format.length, true);
  out.set(format, 20);
  write(out, dataAt, 'data');
  view.setUint32(dataAt + 4, samples.length, true);
  out.set(samples, dataAt + 8);
  return out;
}

/** A PCM wave file without the notes, cover pictures and markers between its chunks; null when it is not PCM or holds no samples. */
export function bareWave(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes.length < 12 || tag(bytes, 0) !== 'RIFF' || tag(bytes, 8) !== 'WAVE') return null;
  const view = dataView(bytes);
  let format: Uint8Array | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    const content = bytes.subarray(at + 8, at + 8 + size);
    const name = tag(bytes, at);
    if (name === 'fmt ' && content.length >= 16) format = content;
    if (name === 'data' && format) {
      const written = dataView(format).getUint16(0, true);
      const kind = written === EXTENSIBLE && format.length >= 26 ? dataView(format).getUint16(24, true) : written;
      return kind === PCM && content.length ? waveOf(format, content) : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/** The sample rate at which a mono 16-bit wave this long fits in `most` bytes, between `lowest` and `highest`. */
export function fittingRate(seconds: number, most: number, lowest: number, highest: number): number {
  const fitting = Math.floor((most - 64) / 2 / (seconds + 1));
  return Math.max(lowest, Math.min(highest, fitting));
}

/** Gathers decoded sound as mono at a lower rate, each sample the mean of the ones it stands for. */
export class MonoTake {
  private samples: Float32Array;
  private length = 0;
  private read = 0;
  private sum = 0;
  private summed = 0;
  private readonly rate: number;

  constructor(rate: number, seconds: number) {
    this.rate = rate;
    this.samples = new Float32Array(Math.ceil((seconds + 1) * rate));
  }

  /** Adds a piece, one array for each channel. False once the sound runs past the length it was said to have. */
  add(channels: readonly Float32Array[], rate: number): boolean {
    const frames = channels[0]?.length ?? 0;
    for (let frame = 0; frame < frames; frame++) {
      let mixed = 0;
      for (const channel of channels) mixed += channel[frame]!;
      this.sum += mixed / channels.length;
      this.summed++;
      this.read++;
      const reached = Math.floor((this.read * this.rate) / rate);
      if (reached <= this.length) continue;
      if (reached > this.samples.length) return false;
      this.samples.fill(this.sum / this.summed, this.length, reached);
      this.length = reached;
      this.sum = 0;
      this.summed = 0;
    }
    return true;
  }

  /** What was gathered as a wave file; null when nothing was. */
  wave(): Uint8Array<ArrayBuffer> | null {
    return this.length ? monoWave(this.samples.subarray(0, this.length), this.rate) : null;
  }
}

/** A mono 16-bit wave file of these samples. */
export function monoWave(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const format = new DataView(new ArrayBuffer(16));
  format.setUint16(0, PCM, true);
  format.setUint16(2, 1, true);
  format.setUint32(4, rate, true);
  format.setUint32(8, rate * 2, true);
  format.setUint16(12, 2, true);
  format.setUint16(14, 16, true);
  const out = waveOf(new Uint8Array(format.buffer), new Uint8Array(samples.length * 2));
  const view = dataView(out);
  samples.forEach((sample, index) => view.setInt16(HEADER + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
  return out;
}
