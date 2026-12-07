/**
 * How the page side of `sample` makes a picked image small enough before it leaves the page (client/sample-images.ts):
 * each image's byte share, the sizes refused outright, the scale, what goes as picked, the encodings tried, a JPEG's
 * EXIF turn, and the whole preparation over a fake codec (no canvas in Node).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SAMPLE_IMAGE_MAX_BYTES,
  SAMPLE_IMAGE_MAX_SIDE,
  SAMPLE_IMAGE_TARGET_PIXELS,
  SAMPLE_IMAGES_MAX_TOTAL_BYTES,
  SAMPLE_MAX_IMAGE_INPUT_SIDE,
  SAMPLE_MAX_IMAGES,
} from '@openartifactsai/protocol/sample';
import {
  imageAttempts,
  imageByteBudget,
  imageInputProblem,
  imageScale,
  jpegRotated,
  keepsAsPicked,
  prepareImage,
  scaledSize,
  type DecodedImage,
  type ImageCodec,
} from '../src/frame/client/sample-images.ts';

/** A JPEG head with an EXIF block whose orientation is `orientation` (big- or little-endian TIFF). */
function jpegWithOrientation(orientation: number, little = false): Uint8Array<ArrayBuffer> {
  const u16 = (n: number): number[] => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number): number[] => (little ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const length = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...app1, 0xff, 0xda, 0, 2]);
}

/** A fake codec: decodes to `width`×`height`; each encode gives `bytes(attempt)` bytes of the type asked (or another). */
function fakeCodec(width: number, height: number, opts: { alpha?: boolean; bytes: (w: number, h: number, type: string, quality?: number) => number; giveType?: string; fail?: boolean }) {
  const drawn: string[] = [];
  const encoded: string[] = [];
  let closed = 0;
  const codec: ImageCodec = {
    async decode() {
      if (opts.fail) throw new Error('not an image');
      const image: DecodedImage = {
        width,
        height,
        close: () => void closed++,
        async draw(w, h) {
          drawn.push(`${w}x${h}`);
          return {
            alpha: opts.alpha === true,
            encode: async (type, quality) => {
              encoded.push(`${w}x${h} ${type}${quality === undefined ? '' : ` ${quality}`}`);
              return new Blob([new Uint8Array(opts.bytes(w, h, type, quality))], { type: opts.giveType ?? type });
            },
          };
        },
      };
      return image;
    },
  };
  return { codec, drawn, encoded, closed: () => closed };
}

describe('image sizing decisions', () => {
  it('each image gets its share of the call, at most the per-image cap', () => {
    assert.equal(imageByteBudget(1), SAMPLE_IMAGE_MAX_BYTES);
    assert.equal(imageByteBudget(2), SAMPLE_IMAGE_MAX_BYTES);
    assert.equal(imageByteBudget(SAMPLE_MAX_IMAGES), Math.floor(SAMPLE_IMAGES_MAX_TOTAL_BYTES / SAMPLE_MAX_IMAGES));
    assert.ok(imageByteBudget(SAMPLE_MAX_IMAGES) * SAMPLE_MAX_IMAGES <= SAMPLE_IMAGES_MAX_TOTAL_BYTES);
    assert.equal(imageByteBudget(0), SAMPLE_IMAGE_MAX_BYTES, 'never divides by nothing');
  });

  it('refuses an image too large to decode at all', () => {
    assert.equal(imageInputProblem(4000, 3000), null);
    assert.match(imageInputProblem(SAMPLE_MAX_IMAGE_INPUT_SIDE + 1, 10)!, /on a side/);
    assert.match(imageInputProblem(9000, 9000)!, /pixels/);
    assert.match(imageInputProblem(0, 10)!, /no pixels/);
  });

  it('scales to about the target pixels, within the longest side, never up', () => {
    assert.equal(imageScale(800, 600), 1);
    const photo = imageScale(4000, 3000);
    const { width, height } = scaledSize(4000, 3000, photo);
    assert.ok(width * height <= SAMPLE_IMAGE_TARGET_PIXELS * 1.01, `${width}x${height}`);
    assert.ok(width * height >= SAMPLE_IMAGE_TARGET_PIXELS * 0.98, `${width}x${height}`);
    const strip = scaledSize(10_000, 200, imageScale(10_000, 200));
    assert.equal(strip.width, SAMPLE_IMAGE_MAX_SIDE, 'a long strip is held by its side');
    assert.deepEqual(scaledSize(3, 1, 0.01), { width: 1, height: 1 }, 'at least a pixel each way');
  });

  it('goes as picked only when small, of a type a model takes, within budget and not turned', () => {
    assert.equal(keepsAsPicked('image/png', 1000, 800, 600, 2000, false), true);
    assert.equal(keepsAsPicked('image/png', 3000, 800, 600, 2000, false), false, 'over budget');
    assert.equal(keepsAsPicked('image/png', 1000, 4000, 3000, 2000, false), false, 'too many pixels');
    assert.equal(keepsAsPicked('image/bmp', 1000, 800, 600, 2000, false), false, 'a type no model takes');
    assert.equal(keepsAsPicked('image/jpeg', 1000, 800, 600, 2000, true), false, 'an EXIF turn');
  });

  it('tries JPEG at falling qualities for a photo, PNG then WebP with transparency, then smaller sizes', () => {
    const photo = imageAttempts(4000, 3000, false);
    assert.deepEqual(photo.slice(0, 3).map((a) => [a.type, a.quality]), [['image/jpeg', 0.85], ['image/jpeg', 0.72], ['image/jpeg', 0.6]]);
    assert.equal(photo.length, 12, 'four sizes');
    assert.ok(photo[3]!.width < photo[0]!.width, 'then smaller');
    const clear = imageAttempts(4000, 3000, true);
    assert.deepEqual(clear.slice(0, 3).map((a) => [a.type, a.quality]), [['image/png', undefined], ['image/webp', 0.9], ['image/webp', 0.75]]);
    assert.equal(new Set(imageAttempts(2, 2, false).map((a) => `${a.width}x${a.height}`)).size, imageAttempts(2, 2, false).length / 3, 'a size is tried once');
  });

  it('reads a JPEG’s EXIF orientation, either byte order; anything else is not turned', () => {
    assert.equal(jpegRotated(jpegWithOrientation(6)), true);
    assert.equal(jpegRotated(jpegWithOrientation(8, true)), true);
    assert.equal(jpegRotated(jpegWithOrientation(1)), false);
    assert.equal(jpegRotated(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false, 'a PNG');
    assert.equal(jpegRotated(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2])), false, 'no EXIF before the image data');
    assert.equal(jpegRotated(new Uint8Array([0xff, 0xd8])), false);
  });
});

describe('preparing an image', () => {
  it('a small image that fits goes as picked, undecoded beyond its size', async () => {
    const fake = fakeCodec(640, 480, { bytes: () => 10 });
    const blob = new Blob([new Uint8Array(5000)], { type: 'image/png' });
    const out = await prepareImage(blob, 2_000_000, fake.codec);
    assert.deepEqual(out, { blob, kept: true });
    assert.deepEqual(fake.drawn, []);
    assert.equal(fake.closed(), 1);
  });

  it('a large photo is drawn smaller and sent as the first JPEG that fits', async () => {
    // Bytes fall with size and quality: 0.5 byte per pixel at 0.85, less after.
    const fake = fakeCodec(4000, 3000, { bytes: (w, h, _t, q) => Math.round(w * h * (q === 0.85 ? 0.5 : 0.3)) });
    const blob = new Blob([new Uint8Array(3_000_000)], { type: 'image/jpeg' });
    const budget = 400_000;
    const out = await prepareImage(blob, budget, fake.codec);
    assert.ok('blob' in out && !out.kept, JSON.stringify(out));
    assert.equal((out as { blob: Blob }).blob.type, 'image/jpeg');
    assert.ok((out as { blob: Blob }).blob.size <= budget);
    assert.equal(fake.drawn[0], `${scaledSize(4000, 3000, imageScale(4000, 3000)).width}x${scaledSize(4000, 3000, imageScale(4000, 3000)).height}`);
    assert.ok(fake.encoded.length >= 2, fake.encoded.join(', '));
    assert.equal(fake.closed(), 1);
  });

  it('a PNG with transparency stays PNG when it fits; a type the browser will not give is skipped', async () => {
    const fake = fakeCodec(3000, 3000, { alpha: true, bytes: (w, h) => w * h });
    const out = await prepareImage(new Blob([new Uint8Array(9_000_000)], { type: 'image/png' }), 2_000_000, fake.codec);
    assert.ok('blob' in out, JSON.stringify(out));
    assert.equal((out as { blob: Blob }).blob.type, 'image/png');
    const wrong = fakeCodec(3000, 3000, { alpha: true, bytes: () => 10, giveType: 'image/png' });
    const webp = await prepareImage(new Blob([new Uint8Array(9_000_000)], { type: 'image/webp' }), 2_000_000, wrong.codec);
    assert.equal((webp as { blob: Blob }).blob.type, 'image/png', 'the PNG asked for first came');
  });

  it('says why an image cannot go: undecodable, too large to decode, or not small enough', async () => {
    const big = new Blob([new Uint8Array(3_000_000)], { type: 'image/png' });
    assert.match(((await prepareImage(big, 1000, fakeCodec(10, 10, { fail: true, bytes: () => 1 }).codec)) as { problem: string }).problem, /could not be decoded \(not an image\)/);
    assert.match(((await prepareImage(big, 1000, fakeCodec(20_000, 10, { bytes: () => 1 }).codec)) as { problem: string }).problem, /on a side/);
    const stubborn = fakeCodec(4000, 3000, { bytes: () => 5000 });
    assert.match(((await prepareImage(big, 1000, stubborn.codec)) as { problem: string }).problem, /could not be made smaller than 1000 bytes/);
    assert.equal(stubborn.encoded.length, 12, 'every attempt was tried');
    assert.equal(stubborn.closed(), 1);
  });

  it('without a canvas: a file that fits goes as picked, a larger or turned one cannot go', async () => {
    const small = new Blob([new Uint8Array(100)], { type: 'image/gif' });
    assert.deepEqual(await prepareImage(small, 1000, null), { blob: small, kept: true });
    assert.match(((await prepareImage(new Blob([new Uint8Array(5000)], { type: 'image/png' }), 1000, null)) as { problem: string }).problem, /cannot downsize/);
    const turned = new Blob([jpegWithOrientation(6)], { type: 'image/jpeg' });
    assert.ok('problem' in (await prepareImage(turned, 1_000_000, null)));
  });
});
