import { voiceRate } from './voice-fft.ts';

/** Speech decisions use 10 ms frames, independent of the spectral transform. */
export const block = voiceRate / 100;
export const power = (db: number): number => Math.pow(10, db / 10);
export const amplitude = (db: number): number => Math.pow(10, db / 20);

export function expand(bits: Uint8Array, lead: number, tail: number): Uint8Array {
  const wide = new Uint8Array(bits.length);
  bits.forEach((set, i) => { if (set) wide.fill(1, Math.max(0, i - lead), i + tail + 1); });
  return wide;
}

/** Linear ramps between the centres of consecutive blocks. */
export function envelope(pcm: Float32Array, gain: ArrayLike<number>): void {
  for (let n = 0; n < pcm.length; n++) {
    const position = Math.max(n / block - 0.5, 0);
    const base = Math.floor(position);
    const first = gain[base]!;
    pcm[n] = pcm[n]! * (first + (position - base) * ((gain[base + 1] ?? first) - first));
  }
}

/** A pitch between 62.5 and 400 Hz, measured at 4 kHz after a two-pole low pass. */
function periodic(window: Float32Array): boolean {
  let meanSquare = 0;
  for (const sample of window) meanSquare += sample * sample;
  if (meanSquare < power(-66) * window.length) return false;
  for (let lag = 10; lag <= Math.min(64, window.length - 1); lag++) {
    let cross = 0;
    let sum = 0;
    for (let i = lag; i < window.length; i++) {
      const earlier = window[i - lag]!;
      const later = window[i]!;
      cross += 2 * earlier * later;
      sum += earlier * earlier + later * later;
    }
    if (cross > 0.6 * sum) return true;
  }
  return false;
}

function profile(pcm: Float32Array) {
  const levels = new Float32Array(Math.ceil(pcm.length / block));
  const smooth = new Float32Array(Math.ceil(pcm.length / 12));
  let a = 0;
  let b = 0;
  pcm.forEach((sample, i) => {
    const part = Math.floor(i / block);
    levels[part] = levels[part]! + sample * sample / block;
    a += 0.12 * (sample - a);
    b += 0.12 * (a - b);
    const j = Math.floor(i / 12);
    smooth[j] = smooth[j]! + b / 12;
  });
  const pitched = Uint8Array.from(levels, (_, i) => {
    const center = i * 40 + 20;
    return Number(periodic(smooth.subarray(Math.max(0, center - 80), center + 80)));
  });
  return { levels, pitched };
}

/** Protect a sustained pitch or a continuous, steady tone from click removal. */
export function speechMask(pcm: Float32Array): Uint8Array {
  const { levels, pitched } = profile(pcm);
  const speech = new Uint8Array(levels.length);
  let run = 0;
  for (const [i, voiced] of pitched.entries()) {
    run = voiced ? run + 1 : 0;
    if (run >= 5) speech.fill(1, i - 4, i + 1);
    if (i < 7) continue;
    const recent = levels.subarray(i - 7, i + 1);
    const low = Math.min(...recent);
    if (low > power(-58) && Math.max(...recent) < low * power(9)) speech.fill(1, i - 7, i + 1);
  }
  return speech;
}

/** Move voiced passages toward their overall RMS, with one second of context on either side. */
export function levelVoices(pcm: Float32Array): void {
  const { levels, pitched } = profile(pcm);
  let weight = 0;
  let total = 0;
  levels.forEach((level, i) => {
    const active = pitched[i] && level > power(-36);
    levels[i] = active ? Math.sqrt(level) : 0;
    if (active) {
      total += levels[i]!;
      weight++;
    }
  });
  if (weight === 0) return;
  const target = total / weight;
  const gains = levels.map((_, center) => {
    let sum = target * 5;
    let count = 5;
    for (let j = Math.max(center - 100, 0); j < Math.min(levels.length, center + 100); j++) {
      if (!levels[j]) continue;
      const part = 1 - Math.abs(center - j) / 100;
      sum += part * levels[j]!;
      count += part;
    }
    const adjust = (target * count / sum) ** 0.85;
    return Math.max(amplitude(-9), Math.min(amplitude(4), adjust));
  });
  envelope(pcm, gains);
}
