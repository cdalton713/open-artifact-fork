import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipHidden } from '../src/runtime/clip-hidden.ts';
import { MOST_NUDGE, NUDGE_FROM_SECONDS, nudgedRate } from '../src/runtime/video-sync.ts';

test('a playing clip keeps the film’s rate while it is near its time', () => {
  assert.equal(nudgedRate(0, 1), 1);
  assert.equal(nudgedRate(NUDGE_FROM_SECONDS / 2, 1), 1);
  assert.equal(nudgedRate(-NUDGE_FROM_SECONDS / 2, 0.8), 0.8);
  assert.equal(nudgedRate(Number.NaN, 1), 1);
});

test('a clip behind its time plays a little faster, one ahead a little slower, by at most MOST_NUDGE', () => {
  assert.ok(Math.abs(nudgedRate(0.06, 1) - 1.03) < 1e-12);
  assert.ok(Math.abs(nudgedRate(-0.06, 1) - 0.97) < 1e-12);
  assert.equal(nudgedRate(0.2, 1), 1 + MOST_NUDGE);
  assert.equal(nudgedRate(-0.2, 2), 2 * (1 - MOST_NUDGE));
});

test('a product clip seeking before its start costs no wait or pixels', () => {
  const clip = new EventTarget() as HTMLVideoElement;
  assert.equal(clipHidden(clip), false);
  Reflect.set(clip, '__filmOff', true);
  assert.equal(clipHidden(clip), true);
  Reflect.set(clip, '__filmOff', false);
  assert.equal(clipHidden(clip), false);
});

test('a hidden render primes the pipeline once and retries stalled clips even in detached scenes', async () => {
  const globals = ['document', 'MediaStream', 'MediaStreamTrackGenerator', 'VideoFrame'];
  const original = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const writes: number[] = [];
  let stopped = 0;
  let released = 0;
  let retried = 0;
  const clip = new EventTarget() as HTMLVideoElement;
  Object.assign(clip, {
    src: 'sample',
    networkState: 2,
    readyState: 0,
    load() {
      retried++;
      Reflect.set(clip, 'readyState', 2);
    },
  });
  const root = new EventTarget() as HTMLElement;
  Object.assign(root, { querySelector: () => null, querySelectorAll: () => [] });
  const scene = new EventTarget() as HTMLElement;
  Object.assign(scene, { querySelector: () => clip, querySelectorAll: () => [clip] });
  class Sink extends EventTarget {
    async play() { this.dispatchEvent(new Event('loadstart')); }
  }
  class Blank {
    readonly bytes: Uint8Array;
    constructor(bytes: Uint8Array) { this.bytes = bytes; }
    close() { released++; }
  }
  class Track {
    writable = new WritableStream<Blank>({ write(blank) { writes.push(blank.bytes.length); } });
    stop() { stopped++; }
  }
  try {
    Reflect.set(globalThis, 'document', { hidden: true, createElement: () => new Sink() });
    Reflect.set(globalThis, 'MediaStream', class {});
    Reflect.set(globalThis, 'MediaStreamTrackGenerator', Track);
    Reflect.set(globalThis, 'VideoFrame', Blank);
    const { primeClips, noteClipRoot } = await import('../src/runtime/clip-primer.ts');
    await primeClips(root, false);
    assert.equal(stopped, 0);
    noteClipRoot(scene);
    await primeClips(root, false);
    await primeClips(root, true);
    assert.deepEqual(writes, [16]);
    assert.equal(stopped, 1);
    assert.equal(released, 1);
    assert.equal(retried, 1);
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
