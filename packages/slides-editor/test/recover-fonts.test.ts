import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { fontResources, watchFonts, type FontRequest } from '../src/render/recover-fonts.ts';

it('finds only matching web font files and preserves each range and style', () => {
  const css = `
    @font-face{font-family:"Other";src:url(https://fonts.gstatic.com/s/other.woff2)}
    @font-face{font-family:Sample;src:url(https://fonts.gstatic.com.e.invalid/one.woff2)}
    @font-face{font-family:'Sample';font-weight:200 800;font-style:italic;
      src:url('https://fonts.gstatic.com/s/one.woff2') format('woff2');unicode-range:U+0000-00FF}
    @font-face{font-family:sample;src:url(https://fonts.gstatic.com/s/two.woff2)}
  `;
  const result = fontResources(css, { url: 'https://fonts.googleapis.com/css2?family=Sample', family: 'Sample', sheet: true });
  assert.deepEqual(result.map(f => f.url), ['https://fonts.gstatic.com/s/one.woff2', 'https://fonts.gstatic.com/s/two.woff2']);
  assert.deepEqual(result[0]?.descriptors, { weight: '200 800', style: 'italic', unicodeRange: 'U+0000-00FF', display: 'swap' });
  assert.equal(result[1]?.descriptors?.weight, 'normal');
});

describe('fonts put in for a stylesheet that never came', () => {
  class Face {
    status = 'unloaded';
    readonly family: string;
    readonly weight: string;
    readonly style: string;
    readonly unicodeRange: string;
    constructor(family: string, _source: string, more: Record<string, string>) {
      this.family = family;
      this.weight = more.weight!;
      this.style = more.style!;
      this.unicodeRange = more.unicodeRange!;
    }
  }
  const href = 'https://fonts.googleapis.com/css2?family=Sample';
  const sheet = ['200', '400', '700'].map((weight) => `@font-face{font-family:Sample;font-weight:${weight};src:url(https://fonts.gstatic.com/s/${weight}.woff2)}`).join('');

  /** A page whose sheet failed, once the three fonts are put in, and what is left of them later. */
  const page = async (t: TestContext, statuses: string[]) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const kept = new Set<Face>();
    const fonts = Object.assign(new EventTarget(), {
      status: 'loaded',
      add: (face: Face) => kept.add(face),
      delete: (face: Face) => kept.delete(face),
      [Symbol.iterator]: () => kept[Symbol.iterator](),
    });
    const win = Object.assign(new EventTarget(), {
      FontFace: Face,
      navigator: { onLine: true },
      setTimeout: (task: () => void, ms: number) => setTimeout(task, ms),
      clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
      fetch: async () => new Response(sheet),
    });
    const doc = { fonts, head: new EventTarget(), defaultView: win };
    const wait = async (ms: number) => {
      t.mock.timers.tick(ms);
      await new Promise((resolve) => setImmediate(resolve));
    };
    const watch = (requests: [string, FontRequest][]) => watchFonts(doc as object as Document, new Map(requests));
    watch([[href, { url: href, family: 'Sample', sheet: true }]]);
    await wait(200);
    await wait(1500);
    assert.equal(kept.size, 3);
    [...kept].forEach((face, i) => { face.status = statuses[i]!; });
    return { faces: [...kept], left: () => [...kept].map((face) => face.weight), wait, watch };
  };

  it('are taken out after half a minute when only they are still loading', async (t) => {
    const { left, wait } = await page(t, ['loaded', 'loading', 'unloaded']);
    await wait(15_000);
    assert.deepEqual(left(), ['200', '400', '700']);
    await wait(15_000);
    assert.deepEqual(left(), ['200', '700']);
  });

  it('are all taken out when none came', async (t) => {
    const { left, wait } = await page(t, ['loading', 'loading', 'unloaded']);
    await wait(15_000);
    await wait(14_000);
    assert.equal(left().length, 3);
    await wait(1000);
    assert.deepEqual(left(), []);
  });

  it('stay when they come late', async (t) => {
    const { faces, left, wait } = await page(t, ['loading', 'loading', 'loading']);
    await wait(15_000);
    for (const face of faces) face.status = 'loaded';
    await wait(15_000);
    assert.equal(left().length, 3);
  });

  it('go at once when the deck no longer asks for the font', async (t) => {
    const { left, wait, watch } = await page(t, ['loaded', 'loading', 'unloaded']);
    watch([]);
    assert.deepEqual(left(), []);
    await wait(15_000);
    await wait(15_000);
    assert.deepEqual(left(), []);
  });

  it('are taken out though the watch was updated since', async (t) => {
    const { left, wait, watch } = await page(t, ['loaded', 'loading', 'loaded']);
    watch([[href, { url: href, family: 'Sample', sheet: true }]]);
    await wait(15_000);
    await wait(15_000);
    assert.deepEqual(left(), ['200', '700']);
  });
});
