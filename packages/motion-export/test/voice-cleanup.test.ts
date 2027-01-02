import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import { readVideoFlags } from '@openartifactsai/motion-core';
import { convertVideoPart, type VideoWorkerPort } from '../src/clip/in-worker.ts';
import type { VideoJob, VideoJobAnswer } from '../src/clip/jobs.ts';
import { analyse, overlapAdd, voiceRate } from '../src/clip/voice-fft.ts';
import { processTake, type FilterJob, type WorkerReply } from '../src/clip/voice-filter.ts';
import { canFilterVoice, filterTake, voiceRanges, waveFromVoice } from '../src/clip/voice-cleanup.ts';
import { recordingWave, sampleRange } from '../src/clip/voice-media.ts';
import { levelVoices, speechMask } from '../src/clip/voice-envelope.ts';
import { quietClicks } from '../src/clip/voice-clicks.ts';

const tone = (length: number) => Float32Array.from({ length }, (_, n) => Math.sin(n * 2 * Math.PI * 440 / voiceRate) * 11_000 / 32767);

test('voice polish is optional and travels to the spectral and final passes', async () => {
  assert.equal(readVideoFlags({}).voicePolish, false);
  assert.equal(readVideoFlags({ recording: { polish: 'on' } }).voicePolish, true);
  assert.equal(readVideoFlags({ recording: { polish: 'off' }, voicePolish: true }).voicePolish, false);
  const calls: string[] = [];
  const signal = tone(9600);
  const take = await filterTake(signal, [async (job) => {
    if (job.task !== 'level' && job.polish) calls.push(job.task);
    return processTake(job);
  }], () => undefined, true);
  assert.deepEqual(calls, ['filter', 'limit']);
  assert.ok(take.length === signal.length && take.every(Number.isFinite));
});

test('polishing needs two distinct clicks and protects steady speech', () => {
  const clicks = new Float32Array(voiceRate);
  clicks[6000] = 0.5;
  assert.equal(quietClicks(clicks), clicks);
  clicks[32000] = 0.6;
  const muted = quietClicks(clicks);
  assert.ok(Math.abs(muted[6000]!) < 0.1 && Math.abs(muted[32000]!) < 0.1);
  const sustained = tone(voiceRate);
  assert.ok(speechMask(sustained).every((active) => active === 1));
  assert.equal(quietClicks(sustained), sustained);
  const voice = tone(voiceRate * 4).map((sample, index) => index < voiceRate * 2 ? sample * 0.2 : sample);
  const soft = voice[100]!;
  const loud = voice[voiceRate * 4 - 100]!;
  levelVoices(voice);
  assert.ok(voice[100]! / soft > 1 && voice[voiceRate * 4 - 100]! / loud < 1);
});

test('a WAV can supply a microphone selection with no video track, on exact sample boundaries', async () => {
  const progress: number[] = [];
  const wave = await recordingWave(waveFromVoice(tone(24_000)), 0.05, 0.3, n => progress.push(n));
  assert.ok(wave);
  assert.equal(wave.type, 'audio/wav');
  const bytes = new Uint8Array(await wave.arrayBuffer());
  assert.equal(bytes.length, 44 + 12_000 * 2);
  assert.equal(progress.at(-1), 1);
  const expected = new Uint8Array(await waveFromVoice(tone(24_000).slice(2400, 14_400)).arrayBuffer());
  assert.deepEqual(bytes, expected);
  assert.equal(await recordingWave(wave, 2, 3, () => {}), null);
});

test('the recording clock clips edges, bridges jitter, fills gaps and trims duplicated sound', () => {
  assert.deepEqual(sampleRange(0, -20, 30, 120, 1000), { at: 0, offset: 20, count: 10 });
  assert.deepEqual(sampleRange(0, 4, 48, 120, 1000), { at: 4, offset: 0, count: 48 });
  assert.deepEqual(sampleRange(20, 70, 20, 120, 1000), { at: 20, offset: 0, count: 20 });
  assert.deepEqual(sampleRange(20, 71, 60, 120, 1000), { at: 71, offset: 0, count: 49 });
  assert.deepEqual(sampleRange(78, 10, 80, 120, 1000), { at: 78, offset: 68, count: 12 });
});

test('the windowed transform preserves the edges and fractional last hop', () => {
  for (const n of [0, 1, 1234, 48_000]) {
    const src = tone(n);
    if (n) src[0] = 0.8;
    const out = overlapAdd(analyse(src), n);
    assert.equal(out.length, n);
    assert.ok(out.every((v, i) => Math.abs(v - src[i]!) < 1e-6));
  }
});

test('cleanup preserves the clock, removes rumble, survives invalid samples and limits transients', async () => {
  for (const count of [0, 1, 257, 9234, 24000]) {
    const silence = await filterTake(new Float32Array(count), [async (request) => processTake(request)], () => {});
    assert.equal(silence.length, count);
    assert.ok(silence.every((x) => x === 0));
  }
  const source = Float32Array.from({ length: voiceRate }, (_, i) => {
    const t = i / voiceRate;
    if (i === 21) return Infinity;
    if (i === 22) return NaN;
    return 0.4 * Math.cos(40 * Math.PI * t) + Math.sin(2 * Math.PI * (165 + 120 * t) * t) * (i > 12000 ? .23 : 0);
  });
  const progress: number[] = [];
  const marked = await filterTake(source, [async (job, update) => processTake(job, update)], n => progress.push(n));
  assert.equal(marked.length, source.length);
  assert.ok(marked.every(x => Number.isFinite(x) && Math.abs(x) <= .89));
  assert.ok(marked.some(x => Math.abs(x) > .01));
  const bass = marked.reduce((s, x, n) => s + Math.cos(40 * Math.PI * n / voiceRate) * x, 0) / voiceRate;
  assert.ok(Math.abs(bass) < .01, '20 Hz handling noise');
  assert.ok(progress.length > 3 && progress.every((v, i) => !i || progress[i - 1]! <= v));
  assert.equal(progress.at(-1), 1);
  const impulse = new Float32Array(voiceRate);
  impulse[0] = 10;
  impulse[voiceRate - 1] = -80;
  const limited = processTake({ task: 'limit', pcm: impulse, gain: 1 }).pcm;
  assert.ok(limited.every(x => Math.abs(x) <= .89));
  assert.ok(limited[0]! > 0 && limited.at(-1)! < 0);
});

test('workers can finish out of order but only overlapping edges are blended', async () => {
  assert.equal(voiceRanges(18 * voiceRate).length, 1);
  assert.equal(voiceRanges(18 * voiceRate + 1).length, 2);
  const length = 30 * voiceRate;
  const slices = voiceRanges(length);
  assert.deepEqual(slices.map(s => [s.from, s.start, s.end, s.to].map(n => n / voiceRate)), [[0, 0, 15, 15.75], [13, 15, 30, 30]]);
  const tasks: string[] = [];
  const worker = (id: number) => async (job: FilterJob) => {
    tasks.push(job.task);
    if (job.task === 'level') return { pcm: job.pcm, gain: 2 };
    if (job.task === 'limit') {
      assert.equal(job.gain, 2);
      return { pcm: job.pcm };
    }
    if (!id) await new Promise(resolve => setImmediate(resolve));
    return { pcm: job.pcm.fill(id) };
  };
  const result = await filterTake(new Float32Array(length), [worker(0), worker(1)], () => {});
  assert.deepEqual(tasks, ['level', 'filter', 'filter', 'limit']);
  assert.deepEqual([0, 15, 15.125, 15.25, 15.5, 29].map(t => result[t * voiceRate]), [0, 0, .25, .5, 1, 1]);
});

function stub(t: TestContext, name: string, value: unknown): void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, name, saved);
    else Reflect.deleteProperty(globalThis, name);
  });
}

test('processing requires an explicit preference and a capable device for long recordings', t => {
  assert.equal(readVideoFlags({ recording: true }).voiceCleanup, false);
  assert.equal(readVideoFlags({ voiceCleanup: true }).voiceCleanup, true);
  assert.equal(readVideoFlags({ voiceCleanup: 'yes' }).voiceCleanup, false);
  for (const name of ['Worker', 'OfflineAudioContext', 'AudioEncoder']) stub(t, name, class {});
  stub(t, 'navigator', { deviceMemory: 4 });
  assert(canFilterVoice(90));
  assert(!canFilterVoice(91));
});

test('only the opted-in take uses its filtered voice, failures retry plain sound and abort stops the work', async t => {
  const input = tone(512);
  const clip = new Blob(['movie']);
  const options = { start: .25, end: 1, facts: { width: 320, height: 240, duration: 2, fps: 24, hasSound: true } };
  const jobs: VideoJob[] = [];
  let silence = false, closed = 0;
  const startWorker = (): VideoWorkerPort => {
    const port: VideoWorkerPort = {
      onmessage: null, onerror: null, onmessageerror: null, terminate() {},
      postMessage(job) {
        jobs.push(job);
        const data: VideoJobAnswer = job.job === 'voice' ? { kind: 'voice', wave: waveFromVoice(input) }
          : { kind: 'converted', width: 320, height: 240, bytes: new Uint8Array(5), sound: !(silence && job.job === 'convert' && job.replacement) };
        queueMicrotask(() => port.onmessage?.(new MessageEvent('message', { data })));
      },
    };
    return port;
  };
  let stop: (() => void) | undefined;
  stub(t, 'AudioEncoder', class {});
  stub(t, 'OfflineAudioContext', class {
    async decodeAudioData() { return { getChannelData: () => input, numberOfChannels: 1 }; }
  });
  stub(t, 'Worker', class {
    onmessage?: (event: MessageEvent<WorkerReply>) => void;
    terminate() { closed++; }
    postMessage(job: FilterJob) {
      if (stop) return stop();
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: processTake(job) })));
    }
  });

  const convert = (voiceCleanup: boolean, signal?: AbortSignal) =>
    convertVideoPart(clip, { ...options, voiceCleanup, startWorker, signal });
  await convert(false);
  assert.equal(jobs.length, 1);
  assert.equal(closed, 0);
  assert.ok((await convert(true)).sound);
  silence = true;
  assert.ok((await convert(true)).sound);
  const cancel = new AbortController();
  stop = () => cancel.abort(new Error('discard'));
  await assert.rejects(convert(true, cancel.signal), /discard/);
  assert.deepEqual(jobs.map(j => j.job === 'convert' && j.replacement ? 'replace' : j.job),
    ['convert', 'voice', 'replace', 'voice', 'replace', 'convert', 'voice']);
  assert.equal(closed, 3);
  assert.ok(jobs.every(j => j.file === clip));
  const wave = jobs.find(j => j.job === 'convert' && j.replacement);
  assert.ok(wave?.job === 'convert' && wave.replacement?.type === 'audio/wav');
  const sha = (data: ArrayBuffer) => createHash('sha256').update(new Uint8Array(data)).digest('hex');
  assert.notEqual(sha(await wave.replacement.arrayBuffer()), sha(await waveFromVoice(input).arrayBuffer()));
});
