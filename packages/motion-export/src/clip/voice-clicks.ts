import { analyser } from './voice-fft.ts';
import { amplitude, block, envelope, expand, power, speechMask } from './voice-envelope.ts';

const size = 512;
const step = size / 4;
// Boundaries in the 257 nonnegative bins of a 512-sample window at 48 kHz.
const edges = [0, 5, 10, 15, 21, 30, 41, 55, 75, 107, 257] as const;
const { reverse, transform } = analyser(size);
const hann = Float64Array.from(reverse, (_, i) => Math.sin(Math.PI * i / size) ** 2);
const coarse = (frame: number): number => Math.max(0, Math.floor((frame * step - size / 2) / block));

/** Recompute the spectrum for synthesis instead of storing a full complex copy of the recording. */
function bandsOf(samples: Float32Array) {
  const length = Math.ceil((samples.length + size) / step);
  const spectrum = new Float64Array(2 * size);
  const read = (frame: number): void => {
    const from = step * frame - size;
    spectrum.fill(0);
    for (let i = Math.max(0, -from); i < size && from + i < samples.length; i++) {
      spectrum[2 * reverse[i]!] = samples[from + i]! * hann[i]!;
    }
    transform(spectrum);
  };
  const levels = edges.slice(1).map(() => new Float32Array(length));
  for (let frame = 0; frame < length; frame++) {
    read(frame);
    for (const [b, data] of levels.entries()) {
      for (let i = edges[b]!; i < edges[b + 1]!; i++) {
        const square = spectrum[2 * i]! ** 2 + spectrum[2 * i + 1]! ** 2;
        data[frame] = data[frame]! + square * 16 / 3 / (size * size);
      }
    }
  }
  const floors = levels.map((band) => band.map((_, i) => {
    const window = band.slice(Math.max(0, i - 14), i + 15);
    return window.sort()[window.length >> 1]!;
  }));
  const sumTreble = (readings: Float32Array[]): Float32Array => {
    const upper = readings.slice(2);
    return new Float32Array(length).map((_, i) => upper.reduce((sum, values) => sum + values[i]!, 0));
  };
  return { length, levels, floors, read, spectrum, peak: sumTreble(levels), floor: sumTreble(floors) };
}
type Bands = ReturnType<typeof bandsOf>;

/** Several evenly spaced transients with similar energy are part of the sound we want. */
function repeating({ peak, floor }: Bands): Uint8Array {
  const keep = new Uint8Array(peak.length);
  const recent: number[] = [];
  for (const [i, value] of peak.entries()) {
    if (value <= power(-58) || value <= floor[i]! * power(4)) continue;
    const neighbors = peak.subarray(Math.max(i - 3, 0), i + 4);
    if (neighbors.some((other) => other > value)) continue;
    const last = recent.at(-1);
    if (last !== undefined) {
      const previous = peak[last]!;
      if (i - last > 19 || Math.max(previous, value) > Math.min(previous, value) * power(7)) recent.length = 0;
    }
    recent.push(i);
    if (recent.length > 5) recent.shift();
    if (recent.length === 5) keep.fill(1, recent[0], i + 1);
  }
  return keep;
}

/** Require at least two isolated clicks during pauses before touching the recording. */
function findClicks(bands: Bands, speech: Uint8Array, repeating: Uint8Array) {
  const { peak, floor, levels, floors } = bands;
  const events: number[] = [];
  const starts = new Uint8Array(speech.length);
  for (let i = 0; i < peak.length; i++) {
    const frame = coarse(i);
    if (speech[frame] !== 0 || peak[i]! <= Math.max(power(-46), floor[i]! * power(12))) continue;
    starts[frame] = 1;
    let event = peak[i]!;
    for (let j = i + 1; j < Math.min(i + 75, peak.length); j++) {
      if (j < i + 14 || speech[coarse(j)] === 0) event = Math.max(event, peak[j]!);
    }
    events.push(event);
    i += 75;
  }
  if (events.length < 2) return null;
  events.sort((a, b) => a - b);
  const area = expand(starts, 400, 400);
  const low = events[(events.length - 1) >> 1]! * power(-12);
  const loud = events.at(-1)! * power(6);
  const clicks = new Uint8Array(peak.length);
  const protect = repeating.slice();
  for (const [index, value] of peak.entries()) {
    const frame = coarse(index);
    if (!area[frame] || value <= low) continue;
    let high = 0;
    for (let b = 2; b < levels.length; b++) {
      if (levels[b]![index]! > floors[b]![index]! * power(7)) high++;
    }
    if (high < 3) continue;
    clicks[index] = 1;
    if (speech[frame] && value - floor[index]! > loud) protect[index] = 1;
  }
  const leave = expand(protect, 3, 14);
  return { area, mute: expand(clicks, 2, 14).map((x, i) => leave[i] ? 0 : x) };
}

export function quietClicks(pcm: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const bands = bandsOf(pcm);
  const periodic = repeating(bands);
  const voiced = speechMask(pcm);
  periodic.forEach((pitched, i) => { if (pitched) voiced[coarse(i)] = 1; });
  const speech = expand(voiced, 15, 25);
  const clicks = findClicks(bands, speech, periodic);
  if (!clicks) return pcm;
  const rendered = new Float32Array(pcm.length);
  const inverse = new Float64Array(2 * size);
  const gain = new Float64Array(size / 2 + 1);
  const { floors, levels, spectrum } = bands;
  for (let frame = 0; frame < bands.length; frame++) {
    bands.read(frame);
    gain.fill(1);
    if (clicks.mute[frame]) {
      const skip = speech[coarse(frame)] ? 2 : 0;
      for (let b = skip; b < floors.length; b++) {
        const ratio = floors[b]![frame]! * 1.3 / (levels[b]![frame]! + 1e-20);
        gain.fill(Math.min(1, ratio ** 0.8), edges[b], edges[b + 1]);
      }
    }
    for (let k = 0; k < size; k++) {
      const attenuation = gain[Math.min(k, size - k)]!;
      const z = reverse[k]! * 2;
      inverse[z] = spectrum[k * 2]! * attenuation;
      inverse[z + 1] = -spectrum[k * 2 + 1]! * attenuation;
    }
    transform(inverse);
    const base = frame * step - size;
    for (let n = Math.max(-base, 0); n < size && n + base < rendered.length; n++) {
      rendered[n + base] = rendered[n + base]! + inverse[n * 2]! * hann[n]! / size / 1.5;
    }
  }
  const attenuation = Array.from(clicks.area, (nearby, i): number => nearby && !speech[i] ? -10 : 0);
  for (let i = 1; i < attenuation.length; i++) attenuation[i] = Math.max(attenuation[i]!, attenuation[i - 1]! - 3);
  for (let i = attenuation.length - 2; i >= 0; i--) attenuation[i] = Math.max(attenuation[i]!, attenuation[i + 1]! - 7);
  envelope(rendered, attenuation.map(amplitude));
  return rendered;
}
