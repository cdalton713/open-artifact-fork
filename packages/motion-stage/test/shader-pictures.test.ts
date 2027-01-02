import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_SHADER_PICTURES, isPictureValue, shapeOf, uniformNumbers } from '../src/runtime/fx/glsl.ts';
import { shader } from '../src/runtime/fx/shader.ts';
import { table } from '../src/runtime/fx/tables.ts';
import { pictureId, pictureSize } from '../src/runtime/fx/picture.ts';

const SAMPLER_2D = 0x8b5e;
const SAMPLER_3D = 0x8b5f;

test('a sampler2D takes a picture; other samplers take nothing', () => {
  assert.deepEqual(shapeOf(SAMPLER_2D), { count: 1, send: 'picture' });
  assert.equal(shapeOf(SAMPLER_3D).send, 'none');
  assert.ok(MOST_SHADER_PICTURES >= 4);
});

test('a picture given to a number uniform is refused by name', () => {
  const picture = { picture: {} as TexImageSource, key: 'picture 1 4x4' };
  assert.ok(isPictureValue(picture));
  assert.equal(isPictureValue([1, 2, 3]), false);
  assert.throws(() => uniformNumbers('shore', picture, shapeOf(0x1406)), /uniform "shore" is given a picture/);
});

test('only canvases, bitmaps and loaded images count as pictures, and each keeps one id', () => {
  class FakeCanvas {
    width = 64;
    height = 32;
  }
  class FakeImage {
    complete = false;
    naturalWidth = 10;
    naturalHeight = 20;
  }
  const g = globalThis as Record<string, unknown>;
  const kept = { canvas: g.HTMLCanvasElement, image: g.HTMLImageElement };
  g.HTMLCanvasElement = FakeCanvas;
  g.HTMLImageElement = FakeImage;
  try {
    const canvas = new FakeCanvas();
    assert.deepEqual(pictureSize(canvas), [64, 32]);
    canvas.width = 0;
    assert.equal(pictureSize(canvas), null);
    const image = new FakeImage();
    assert.equal(pictureSize(image), null);
    image.complete = true;
    assert.deepEqual(pictureSize(image), [10, 20]);
    assert.equal(pictureSize({ width: 5, height: 5 }), null);
    assert.equal(pictureSize(7), null);
    assert.equal(pictureId(image), pictureId(image));
    assert.notEqual(pictureId(image), pictureId(canvas));
  } finally {
    g.HTMLCanvasElement = kept.canvas;
    g.HTMLImageElement = kept.image;
  }
});

test('calls on the same shader remember omitted inputs while siblings retain separate pictures and uniforms', () => {
  const calls: Record<string, unknown>[] = [];
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.document;
  const makeCanvas = () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) });
  globals.document = { createElement: makeCanvas };
  try {
    const shared = document.createElement('canvas');
    const painter: Parameters<typeof shader>[0] = {
      compile() {},
      draw(_body, w, h, _W, _H, values) {
        calls.push(Object.fromEntries(values));
        shared.width = w;
        shared.height = h;
        return shared;
      },
    };
    const a = shader(painter, 24, 36, 'a');
    const b = shader(painter, 16, 24, 'a');
    const list = new Float32Array([7, 1]);
    const first = a({ t: 1, value: list });
    list.fill(0);
    const second = b({ t: 2 });
    assert.notEqual(first, second);
    assert.equal(first.width, 24);
    assert.equal(second.width, 16);
    assert.equal(a({ t: 3 }), first);
    assert.equal(b(), second);
    assert.deepEqual(calls, [{ t: 1, value: [7, 1] }, { t: 2 }, { t: 3, value: [7, 1] }, { t: 2 }]);
  } finally {
    if (previous === undefined) delete globals.document;
    else globals.document = previous;
  }
});

test('table calls retain a stable snapshot of their scalar, vector and nested inputs', () => {
  const make = table([3, 2], '');
  const wrap = table([4, 4, 4], '');
  const row = [2, 4];
  const item = make({ tint: row, gain: 0.6 });
  const nested = wrap({
    image: item,
    pairs: [
      [1, 2],
      [3, 4],
    ],
  });
  row[0] = 7;
  assert.deepEqual(item.u, { tint: [2, 4], gain: [0.6] });
  assert.deepEqual(nested.u, { image: item, pairs: [1, 2, 3, 4] });
  assert.equal(item.key, make({ tint: [2, 4], gain: 0.6 }).key);
  assert.notEqual(item.key, make({ tint: row, gain: 0.6 }).key);
  assert.throws(() => Reflect.get(make, 'table'), /Call the table/);
});
