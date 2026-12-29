import assert from 'node:assert/strict';
import { it } from 'node:test';
import { EncoderMissing, packagedVideoWorker, probeVideoSize, queueShrink, setShrinkWorkerFactory, ShrinkCancelled, ShrinkFailed, type ShrinkWorkerPort } from '../src/video-shrink/queue.ts';
import type { ShrinkAnswer, ShrinkJob } from '../src/video-shrink/protocol.ts';

it('uses the packaged address or a temporary script URL and releases workers on every exit', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'Worker', saved);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  const sources: string[] = [];
  let terminate = 0;
  let fail = false;
  let quiet = false;
  class Port implements ShrinkWorkerPort {
    onmessage: ShrinkWorkerPort['onmessage'] = null;
    onerror: ShrinkWorkerPort['onerror'] = null;
    constructor(url: string) {
      sources.push(url);
      if (fail) throw new Error('No workers');
    }
    postMessage(_job: ShrinkJob): void { if (!quiet) this.onerror?.({ preventDefault() {} } as ErrorEvent); }
    terminate(): void { ++terminate; }
  }
  Object.defineProperty(globalThis, 'Worker', { value: Port, configurable: true });
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  const direct = 'artifact-type/encode.js';
  const built = new URL('https://example.org/video.123.js');
  const file = new Blob([]);
  assert.equal(packagedVideoWorker(direct), true);
  assert.equal(packagedVideoWorker(built), false);
  await assert.rejects(probeVideoSize(file, { source: direct }), EncoderMissing);
  assert.equal(await probeVideoSize(file, { source: built }), null);
  assert.equal(await probeVideoSize(file, { source: 'void 0' }), null);
  assert.deepEqual(sources.slice(0, 2), [direct, built.href]);
  assert.match(sources[2]!, /^blob:/);
  assert.equal(terminate, 3);
  assert.equal(revoke.mock.callCount(), 1);
  quiet = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const installed = probeVideoSize(file, { source: direct, timeoutMs: 50 });
  t.mock.timers.tick(89999);
  assert.equal(terminate, 3);
  t.mock.timers.tick(1);
  await assert.rejects(installed, EncoderMissing);
  assert.equal(terminate, 4);
  fail = true;
  assert.equal(await probeVideoSize(file, { source: 'void 0' }), null);
  assert.equal(revoke.mock.callCount(), 2);
});

it('renews the eight-second timeout on progress, forwards uneven and closes on cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let closed = 0;
  let port: ShrinkWorkerPort;
  setShrinkWorkerFactory(() => port = {
    onmessage: null,
    onerror: null,
    postMessage(job) { assert.equal(job.kind, 'probe'); },
    terminate() { closed++; },
  });
  const send = (data: ShrinkAnswer) => port.onmessage?.({ data } as MessageEvent<ShrinkAnswer>);
  const file = new Blob([]);
  const result = probeVideoSize(file, { once: true });
  t.mock.timers.tick(7999);
  send({ kind: 'progress', value: 0 });
  t.mock.timers.tick(7999);
  assert.equal(closed, 0);
  send({ kind: 'probed', probe: { width: 100, height: 100, duration: 4, fps: 25, uneven: true, decodable: true, codec: 'avc', sound: false } });
  assert.equal((await result)?.uneven, true);
  const stalled = probeVideoSize(file, { once: true });
  t.mock.timers.tick(8000);
  assert.equal(await stalled, null);
  const failed = probeVideoSize(file, { once: true });
  send({ kind: 'failed', message: 'Unsupported container' });
  assert.equal(await failed, null);
  const unreadable = probeVideoSize(file, { once: true });
  port!.onmessageerror?.({} as MessageEvent);
  assert.equal(await unreadable, null);
  const controller = new AbortController();
  const cancelled = probeVideoSize(file, { once: true, signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, ShrinkCancelled);
  assert.equal(closed, 5);
  const invalid = probeVideoSize(file, { once: true });
  send(null as unknown as ShrinkAnswer);
  assert.equal(await invalid, null);
  assert.equal(closed, 6);
});

it('keeps the short probe deadline in the whiteboard upload queue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let count = 0;
  let closed = 0;
  setShrinkWorkerFactory(() => ({
    onmessage: null,
    onerror: null,
    postMessage(job) { assert.equal(job.kind, 'probe'); count++; },
    terminate() { closed++; },
  }));
  const ticket = queueShrink(new File([], 'quiet.mp4'), { probeOnce: true });
  t.mock.timers.tick(7999);
  assert.equal(closed, 0);
  t.mock.timers.tick(1);
  await assert.rejects(ticket.result, (error: unknown) => error instanceof ShrinkFailed && error.failure === 'too-large');
  assert.equal(count, 1);
  assert.equal(closed, 1);
});
