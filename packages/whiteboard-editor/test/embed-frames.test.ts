import assert from 'node:assert/strict';
import { it } from 'node:test';
import { installEmbedFrames, shotSize } from '../src/lib/embed-frames.ts';
import { embedBootstrap } from '../src/elements/embed.ts';

it('prefers document, frame and output dimensions in that order', () => {
  const box = { width: 640, height: 420, boxWidth: 320, boxHeight: 240 };
  const zero = { clientWidth: 0, clientHeight: 0 };
  assert.deepEqual(shotSize({ clientWidth: 246, clientHeight: 100 }, box), [246, 100]);
  assert.deepEqual(shotSize(zero, box), [320, 240]);
  assert.deepEqual(shotSize(zero, { width: 640, height: 420 }), [640, 420]);
  const script = embedBootstrap(undefined);
  assert.ok(script.includes("inner.setAttribute('aria-hidden','TRUE')"));
  assert.ok(script.includes('visibility:visible!important'));
  assert.doesNotThrow(() => new Function(script));
});

it('uses one timer only offscreen, cancels counterparts and respects recent native frames', () => {
  let serial = 0;
  let now = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, () => void>();
  const source = {
    performance: { now: () => now },
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++serial, callback); return serial; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
    setTimeout(run: () => void, delay: number) { assert.equal(delay, 33); timers.set(++serial, run); return serial; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  const visible = installEmbedFrames(source);
  const tick = (time: number): void => {
    now = time;
    for (const [id, run] of [...timers]) { timers.delete(id); run(); }
  };
  const seen: number[] = [];
  const draw = (time: number): void => { seen.push(time); };
  const first = source.requestAnimationFrame(draw);
  const old = frames.get(first)!;
  assert.equal(timers.size, 0);
  visible(true);
  const removed = source.requestAnimationFrame(draw);
  assert.equal(timers.size, 1);
  source.cancelAnimationFrame(removed);
  tick(33);
  old(50);
  assert.deepEqual(seen, [33]);
  assert.equal(frames.size, 0);
  const native = source.requestAnimationFrame(draw);
  frames.get(native)!(16);
  assert.deepEqual(seen, [33, 33]);
  assert.equal(timers.size, 0);
  source.requestAnimationFrame(draw);
  tick(282);
  assert.deepEqual(seen, [33, 33]);
  tick(283);
  assert.deepEqual(seen, [33, 33, 283]);
  source.requestAnimationFrame(draw);
  visible(false);
  assert.equal(timers.size, 0);
});
