import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { decodesBeforeReveal, pictureReady } from '../src/lib/reveal-images.ts';

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A picture element drawn `width` wide, still loading until told otherwise. */
class Picture extends EventTarget {
  complete = false;
  decoded = 0;
  width: number;
  naturalWidth: number;
  constructor(width: number, naturalWidth: number) {
    super();
    this.width = width;
    this.naturalWidth = naturalWidth;
  }
  getBoundingClientRect = (): { width: number } => ({ width: this.width });
  decode = (): Promise<void> => {
    this.decoded += 1;
    return Promise.reject(new Error('the source changed'));
  };
}

const ready = (picture: Picture, signal = new AbortController().signal, all = false): Promise<void> => pictureReady(picture as EventTarget as HTMLImageElement, signal, all);

describe('pictures the first view waits for', () => {
  before(() => {
    Object.assign(globalThis, { window: { devicePixelRatio: 2 } });
  });

  it('decodes one drawn at least half its own size', () => {
    const drawn = (width: number, naturalWidth: number, visible = true): boolean => decodesBeforeReveal({ deviceWidth: width * 2, naturalWidth, visible });
    assert.equal(drawn(400, 1600), true);
    assert.equal(drawn(400, 1601), false);
    assert.equal(drawn(400, 4000), false);
    assert.equal(drawn(0, 4000), true);
    assert.equal(drawn(400, 400, false), false);
  });

  it('waits for a large photo to load, not to decode', async () => {
    const photo = new Picture(400, 4000);
    let done = false;
    const waiting = ready(photo).then(() => { done = true; });
    await settled();
    assert.equal(done, false);
    photo.dispatchEvent(new Event('load'));
    await waiting;
    assert.equal(photo.decoded, 0);
  });

  it('decodes a small one, and every one while the page is captured, whether or not that works', async () => {
    const small = Object.assign(new Picture(400, 800), { complete: true });
    await ready(small);
    assert.equal(small.decoded, 1);
    const photo = Object.assign(new Picture(400, 4000), { complete: true });
    await ready(photo, undefined, true);
    assert.equal(photo.decoded, 1);
  });

  it('stops waiting when the picture fails or the reveal is called off', async () => {
    const broken = new Picture(400, 0);
    const waiting = ready(broken);
    broken.dispatchEvent(new Event('error'));
    await waiting;
    const never = new Picture(400, 400);
    const called = new AbortController();
    const other = ready(never, called.signal);
    called.abort();
    await other;
    assert.equal(never.decoded, 0);
  });
});
