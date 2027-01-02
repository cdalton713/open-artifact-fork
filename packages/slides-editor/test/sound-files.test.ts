import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mp3Frames, smallWave } from '../src/import/sound-decode.ts';
import { soundEnding, soundKeeper, type SoundReaders } from '../src/import/sound-files.ts';
import { bareWave, fittingRate, monoWave, MonoTake } from '../src/lib/plain-wave.ts';

const MIB = 1024 * 1024;
const text = (words: string): number[] => [...words].map((letter) => letter.charCodeAt(0));
const long = (value: number): number[] => [value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255];
const short = (value: number): number[] => long(value).slice(0, 2);
const chunk = (name: string, content: number[]): number[] => [...text(name), ...long(content.length), ...content, ...(content.length % 2 ? [0] : [])];
const riff = (...chunks: number[][]): Uint8Array => {
  const content = [...text('WAVE'), ...chunks.flat()];
  return Uint8Array.from([...text('RIFF'), ...long(content.length), ...content]);
};
const format = (coding: number, channels: number, rate: number, bits: number): number[] =>
  [...short(coding), ...short(channels), ...long(rate), ...long((rate * channels * bits) / 8), ...short((channels * bits) / 8), ...short(bits)];

/** An MPEG-1 Layer III frame of silence, 128 kbit/s at 44.1 kHz. */
const frame = (): number[] => [0xff, 0xfb, 0x90, 0x00, ...Array<number>(413).fill(0)];

describe('a plain wave file', () => {
  it('keeps the format and the samples of a PCM wave and nothing else', () => {
    const samples = [1, 0, 2, 0, 3, 0];
    const kept = bareWave(riff(chunk('LIST', text('INFOcover')), chunk('fmt ', format(1, 1, 8000, 16)), chunk('bext', [1, 2, 3]), chunk('data', samples), chunk('id3 ', [9, 9])));
    assert.deepEqual([...kept!], [...riff(chunk('fmt ', format(1, 1, 8000, 16)), chunk('data', samples))]);
  });

  it('reads the coding an extensible format names', () => {
    const extensible = (coding: number): number[] => [...format(0xfffe, 1, 8000, 16), ...short(22), ...short(16), ...long(0), ...short(coding), ...Array<number>(14).fill(0)];
    assert.ok(bareWave(riff(chunk('fmt ', extensible(1)), chunk('data', [1, 0]))));
    assert.equal(bareWave(riff(chunk('fmt ', extensible(3)), chunk('data', [1, 0]))), null);
  });

  it('is not made of another coding, a file without samples or another file', () => {
    assert.equal(bareWave(riff(chunk('fmt ', format(6, 1, 8000, 8)), chunk('data', [1, 2]))), null);
    assert.equal(bareWave(riff(chunk('fmt ', format(1, 1, 8000, 16)), chunk('data', []))), null);
    assert.equal(bareWave(riff(chunk('data', [1, 2]))), null);
    assert.equal(bareWave(Uint8Array.from(text('ID3'))), null);
  });

  it('keeps what a file cut short still holds', () => {
    const whole = riff(chunk('fmt ', format(1, 1, 8000, 16)), chunk('data', [1, 0, 2, 0]));
    assert.deepEqual([...bareWave(whole.subarray(0, whole.length - 2))!.slice(-6)], [...long(2), 1, 0]);
  });

  it('gets the rate at which it fits, within bounds', () => {
    assert.equal(fittingRate(10, 16 * MIB, 8000, 24000), 24000);
    assert.equal(fittingRate(600, 16 * MIB, 8000, 24000), 13957);
    assert.equal(fittingRate(1048, 16 * MIB, 8000, 24000), 8000);
  });
});

describe('sound mixed to mono', () => {
  it('takes the mean of the channels and of the samples each one stands for', () => {
    const take = new MonoTake(2, 1);
    assert.ok(take.add([Float32Array.of(0.5, 0.5, 0), Float32Array.of(0, 0, 0)], 4));
    assert.ok(take.add([Float32Array.of(-1), Float32Array.of(-1)], 4));
    assert.deepEqual([...take.wave()!], [...monoWave(Float32Array.of(0.25, -0.5), 2)]);
  });

  it('stops when there is more of it than was said', () => {
    assert.equal(new MonoTake(8, 1).add([new Float32Array(16)], 8), true);
    assert.equal(new MonoTake(8, 1).add([new Float32Array(17)], 8), false);
  });

  it('is written at 16 bits, held to full scale', () => {
    const wave = monoWave(Float32Array.of(1, -1, 2, 0), 8000);
    assert.deepEqual([...wave.slice(44)], [255, 127, 1, 128, 255, 127, 0, 0]);
    assert.deepEqual([...wave.slice(20, 36)], format(1, 1, 8000, 16));
  });
});

describe('reading sounds', () => {
  it('leaves an MP3 its frames only', async () => {
    const title = [...text('ID3'), 3, 0, 0, 0, 0, 0, 20, ...Array<number>(20).fill(7)];
    const frames = [...frame(), ...frame(), ...frame()];
    const kept = await mp3Frames(Uint8Array.from([...title, ...frames, ...text('TAG'), ...Array<number>(125).fill(32)]));
    assert.deepEqual([...kept!], frames);
  });

  it('decodes a wave in another coding to a mono one', async () => {
    const wave = await smallWave(riff(chunk('fmt ', format(3, 2, 8000, 32)), chunk('data', Array<number>(8 * 800).fill(0))), 16 * MIB);
    assert.deepEqual([...wave!.slice(20, 36)], format(1, 1, 24000, 16));
    assert.equal(wave!.length, 44 + 2400 * 2);
  });

  it('gives up on a sound too long for the size', async () => {
    assert.equal(await smallWave(riff(chunk('fmt ', format(1, 1, 8000, 8)), chunk('data', Array<number>(16000).fill(128))), 16000), null);
  });
});

describe('the sounds an import keeps', () => {
  const wave = (bytes: number): Uint8Array => {
    const out = new Uint8Array(bytes);
    out.set(riff(chunk('fmt ', format(1, 1, 8000, 16)), chunk('data', [0, 0])));
    new DataView(out.buffer).setUint32(40, bytes - 44, true);
    return out;
  };
  const keeper = (readers: Partial<SoundReaders>, now?: () => number) => {
    const asked: string[] = [];
    const keep = soundKeeper(async () => ({
      mp3Frames: async (bytes) => (asked.push('mp3'), readers.mp3Frames ? readers.mp3Frames(bytes) : bytes),
      smallWave: async (bytes, most) => (asked.push('wave'), readers.smallWave ? readers.smallWave(bytes, most) : new Uint8Array(100)),
    }), now);
    return { keep, asked };
  };

  it('stay an MP3 or become a wave', () => {
    assert.equal(soundEnding('audio/mpeg'), 'mp3');
    assert.equal(soundEnding('audio/mp4'), 'wav');
    assert.equal(soundEnding('audio/wav'), 'wav');
  });

  it('decode only what is not a PCM wave of a fair size', async () => {
    const { keep, asked } = keeper({});
    assert.equal((await keep(wave(1000), 'audio/wav'))!.length, 1000);
    assert.deepEqual(asked, []);
    assert.equal((await keep(wave(17 * MIB), 'audio/wav'))!.length, 100);
    assert.equal((await keep(Uint8Array.of(1, 2, 3), 'audio/mp4'))!.length, 100);
    assert.deepEqual(asked, ['wave', 'wave']);
  });

  it('leave out an MP3 that is too large and one that has no sound', async () => {
    assert.equal(await keeper({}).keep(new Uint8Array(16 * MIB + 1), 'audio/mpeg'), null);
    assert.equal(await keeper({ mp3Frames: async () => null }).keep(new Uint8Array(10), 'audio/mpeg'), null);
  });

  it('stop at 200 MB together', async () => {
    const { keep } = keeper({});
    const sound = new Uint8Array(16 * MIB);
    for (let count = 0; count < 12; count++) assert.ok(await keep(sound, 'audio/mpeg'));
    assert.equal(await keep(sound, 'audio/mpeg'), null);
    assert.ok(await keep(new Uint8Array(8 * MIB), 'audio/mpeg'));
  });

  it('stop decoding after a minute, and go on with those that need none', async () => {
    let clock = 0;
    const { keep } = keeper({ smallWave: async () => ((clock += 40_000), new Uint8Array(100)) }, () => clock);
    const m4a = Uint8Array.of(1);
    assert.ok(await keep(m4a, 'audio/mp4'));
    assert.ok(await keep(m4a, 'audio/mp4'));
    assert.equal(await keep(m4a, 'audio/mp4'), null);
    assert.ok(await keep(wave(1000), 'audio/wav'));
  });
});
