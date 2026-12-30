import type { BandEffectName } from '@openartifactsai/motion-core';
import { Biquad, fadeTail, fitPeak, midiHz } from './dsp.ts';
import { renderEffect } from './band-effects.ts';
import type { BandRender } from './band.ts';

interface Resonance {
  tail: number;
  peak: number;
  partials?: readonly number[];
}

const timbres: Partial<Record<BandEffectName, Resonance>> = {
  bell: { tail: 4, peak: 0.26, partials: [1, 2.003, 2.69, 3.51, 4.78, 6.4] },
  chime: { tail: 2.6, peak: 0.25, partials: [1, 1.5, 2, 3.04, 5] },
  glass: { tail: 2, peak: 0.41, partials: [1, 2.31, 4.13, 5.6, 7.01] },
  ping: { tail: 1.5, peak: 0.16, partials: [1, 2.002, 4.1] },
  shimmer: { tail: 2.4, peak: 0.25, partials: [1, 1.25, 1.5, 2, 2.5, 3, 5] },
  impact: { tail: 2, peak: 0.64 },
  boom: { tail: 2, peak: 0.57 },
  thump: { tail: 0.4, peak: 0.32 },
  portal: { tail: 0.46, peak: 0.4 },
  step: { tail: 0.6, peak: 0.21 },
  click: { tail: 0.3, peak: 0.14 },
  puff: { tail: 0.4, peak: 0.28 },
  cloth: { tail: 0.2, peak: 0.21 },
  bird: { tail: 1.05, peak: 0.15 },
  buzz: { tail: 0.5, peak: 0.21 },
  rain: { tail: 0.3, peak: 0.26 },
  wind: { tail: 0.2, peak: 0.24 },
  thunder: { tail: 1.5, peak: 0.55 },
};

export const effectTail = (name: BandEffectName): number | undefined => timbres[name]?.tail;

function ringing(buffer: Float32Array, note: BandRender, partials: readonly number[], side: number): void {
  const root = midiHz(note.midi);
  const sweep = note.dur * note.rate;
  partials.forEach((ratio, k) => {
    const hz = root * ratio * (1 + 0.0006 * side * (k + 1));
    if (hz >= note.rate * 0.48) return;
    const delay = Math.floor((k * sweep) / partials.length + (k % 2) * note.rate * 0.002);
    const decay = (6 + 2 * k) / (buffer.length - delay);
    const step = (2 * Math.PI * hz) / note.rate;
    for (let j = delay; j < buffer.length; j++) {
      const i = j - delay;
      const env = Math.min(1, i / (note.rate * 0.003)) * Math.exp(-i * decay);
      buffer[j] = buffer[j]! + (Math.sin(step * i) * env) / (k + 1);
    }
  });
}

function bass(buffer: Float32Array, note: BandRender, random: () => number, side: number): void {
  const root = midiHz(note.midi);
  const shell = new Biquad(note.rate, 'bandpass', root * (2.8 + 0.16 * side), 1.7);
  const boom = note.instrument.name === 'boom';
  const sustain = boom ? 3.3 : 8.8;
  let phase = 0;
  for (let i = 0; i < buffer.length; i++) {
    const t = i / note.rate;
    phase += ((2 * Math.PI * root) / note.rate) * (1 + 2.6 * Math.exp(-t * 27));
    const tap = (random() - 0.5) * Math.exp(-t * 96);
    const rumble = shell.step(random() * 2 - 1);
    buffer[i] = (Math.sin(phase) * Math.exp(-t * sustain) + 1.4 * rumble * Math.exp(-t * 6) + tap) * Math.min(1, t * 650);
  }
}

/** Combine the direct sound with different early reflections at each ear. */
export function renderStereoEffect(name: BandEffectName, note: BandRender, random: () => number): Float32Array[] {
  const timbre = timbres[name];
  if (!timbre) throw new RangeError(`Unknown stereo effect ${name}`);
  const size = Math.max(1, Math.round((note.dur + timbre.tail) * note.rate));
  const heavy = name === 'boom' || name === 'impact';
  const direct = timbre.partials || heavy ? null : renderEffect(name, { ...note, vel: 1, random })[0];
  const pair = [-1, 1].map((side) => {
    const buffer = new Float32Array(size);
    if (timbre.partials) ringing(buffer, note, timbre.partials, side);
    else if (heavy) bass(buffer, note, random, side);
    else if (direct) {
      const delay = Math.round(note.rate * (0.009 + 0.0021 * side + 0.0012 * note.variant));
      const colour = new Biquad(note.rate, 'lowpass', 4100 + 830 * side);
      const focus = new Biquad(note.rate, 'peak', name === 'click' ? 2850 : 1040, 1.5, 2 + side);
      for (let i = 0; i < size; i++) {
        const echo = colour.step(i >= delay ? buffer[i - delay]! : 0);
        buffer[i] = focus.step(direct[i] ?? 0) + echo * 0.32;
      }
    }
    return buffer;
  });
  let peak = 0;
  for (const samples of pair) for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak > 0 && peak < timbre.peak) {
    const lift = timbre.peak / peak;
    for (const samples of pair) for (let k = 0; k < samples.length; k++) samples[k] = samples[k]! * lift;
  }
  fadeTail(pair, note.rate);
  fitPeak(pair, timbre.peak);
  return pair;
}
