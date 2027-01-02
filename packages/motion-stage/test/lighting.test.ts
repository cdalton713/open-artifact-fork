import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aperture } from '../src/runtime/fx/light/focus.ts';
import { relief } from '../src/runtime/fx/light/solid.ts';
import { usesTime } from '../src/runtime/frame-dependency.ts';
import { paintKey, Pictures, scaleFor, seeded, withBrushColor } from '../src/runtime/fx/light/buffer.ts';

test('lens blur retains uniform translucent color, including at the very edge', () => {
  const data = Uint8ClampedArray.from({ length: 17 * 13 * 4 }, (_, i) => [234, 102, 39, 102][i % 4] ?? 0);
  const before = data.slice();
  aperture(data, 17, 13, 5, 5);
  assert.deepEqual(data, before);
});
test('a point light opens into a disc and blooms with the highlight setting', () => {
  const n = 17,
    center = 8 * n + 8;
  const data = Uint8ClampedArray.from({ length: n * n * 4 }, (_, i) => (i % 4 === 3 || Math.floor(i / 4) === center ? 255 : 0));
  const hot = data.slice();
  aperture(data, n, n, 4, 0);
  aperture(hot, n, n, 4, 8);
  assert.ok((hot[center * 4] ?? 0) > (data[center * 4] ?? 0));
  assert.equal(data[(center + 4) * 4], data[center * 4]);
  assert.equal(data[(center + 4 * n + 4) * 4], 0);
});
test('a turned silhouette is symmetric across its axis and sinks to the edge', () => {
  const n = 48;
  const alpha = Uint8ClampedArray.from({ length: n * n * 4 }, (_, i) => (i % 4 === 3 ? 255 : 0));
  for (const shape of ['turned', 'lying', 'flat', 'round'] as const) {
    const height = relief(alpha, n, n, { shape }, 1);
    const center = height[24 * n + 24] ?? 0;
    const horizontal = height[24 * n],
      vertical = height[24];
    if (shape === 'lying') assert.equal(horizontal, center);
    else assert.ok(horizontal < center);
    if (shape === 'turned') assert.equal(vertical, center);
    else assert.ok(vertical < center);
    assert.ok(Math.abs(center - (height[23 * n + 23] ?? 0)) < 0.0001);
  }
});
test('light layers respect the pixel budget and restore random streams even on error', () => {
  assert.ok(8000 * 8000 * scaleFor(2, 8000, 8000) ** 2 <= 4194304);
  const original = Math.random;
  assert.throws(
    () =>
      seeded('a', () => {
        throw new Error('fail');
      }),
    /fail/,
  );
  assert.equal(Math.random, original);
  assert.equal(
    seeded('a', () => Math.random()),
    seeded('a', () => Math.random()),
  );
});

test('bright fields keep their hue independently of the isolated highlight control', () => {
  const data = Uint8ClampedArray.from({ length: 100 * 4 }, (_, i) => [253, 207, 182, 185][i % 4]);
  const original = data.slice();
  aperture(data, 10, 10, 2.5, 20);
  assert.deepEqual(data, original);
});

test('lighting reuses a brush stream across tiny size changes and restores an enclosing ink on failure', () => {
  const name = () => paintKey('lens', 'water', 320, 160, 15, 3);
  const base = name();
  assert.equal(base, paintKey('lens', 'water', 321, 160.5, 15, 3));
  withBrushColor('blue', () => {
    const tinted = name();
    assert.notEqual(tinted, base);
    assert.throws(
      () =>
        withBrushColor('red', () => {
          throw new Error('interrupted');
        }),
      /interrupted/,
    );
    assert.equal(name(), tinted);
  });
  assert.equal(name(), base);
});

test('time-sensitive pictures can be reused within one frame but cannot be uploaded as stills', () => {
  let frame = 1;
  const cache = new Pictures(() => frame);
  const still = () => ({ width: 4, height: 6 }) as HTMLCanvasElement;
  const timed = () => {
    usesTime();
    return still();
  };
  const first = cache.draw('a', 'name', timed);
  const constant = cache.draw('b', 'name', still);
  assert.equal(first.still, false);
  assert.equal(constant.still, true);
  assert.equal(cache.draw('a', 'name', timed), first);
  frame++;
  assert.notEqual(cache.draw('a', 'name', timed), first);
  assert.equal(cache.draw('b', 'name', still), constant);
});
