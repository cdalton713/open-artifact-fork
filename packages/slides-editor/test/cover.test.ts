import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Slide } from '@openartifactsai/slides-core';
import { chooseCoverSlide } from '../src/lib/cover.ts';

const WORDS = '<p>Words</p>';
const SCENE = '<x-embed style="position:absolute;left:0;top:0;width:1920px;height:1080px"><script>frame({ draw() {} })</script></x-embed>';

function deck(pages: Record<string, { html: string; skipped?: true }>): { order: string[]; read: (id: string) => Promise<Slide | null>; seen: string[] } {
  const seen: string[] = [];
  return {
    order: Object.keys(pages),
    seen,
    read: async (id) => {
      seen.push(id);
      const page = pages[id];
      return page ? compileSlide(`<section id="${id}"${page.skipped ? ' hidden' : ''}>${page.html}</section>`, { id, lints: false }).slide : null;
    },
  };
}

describe('the slide of the cover picture', () => {
  it('is the one the deck names, skipped or not, and no other slide is read', async () => {
    const { order, read, seen } = deck({ a: { html: WORDS }, b: { html: WORDS, skipped: true } });
    assert.equal((await chooseCoverSlide(order, 'b', read))?.id, 'b');
    assert.deepEqual(seen, ['b']);
  });

  it('is the first presented slide with something on it once the named one is emptied', async () => {
    const { order, read } = deck({ a: { html: '' }, b: { html: WORDS, skipped: true }, c: { html: WORDS } });
    assert.equal((await chooseCoverSlide(order, 'a', read))?.id, 'c');
  });

  it('passes over a slide that holds nothing but a scripted scene', async () => {
    const { order, read } = deck({ a: { html: SCENE }, b: { html: WORDS } });
    assert.equal((await read('a'))?.children.length, 1);
    assert.equal((await chooseCoverSlide(order, undefined, read))?.id, 'b');
    assert.equal((await chooseCoverSlide(order, 'a', read))?.id, 'b');
  });

  it('is a skipped slide when nothing else has content', async () => {
    const { order, read } = deck({ a: { html: '' }, b: { html: WORDS, skipped: true }, c: { html: SCENE } });
    assert.equal((await chooseCoverSlide(order, undefined, read))?.id, 'b');
  });

  it('is none when every slide is empty, when there is no slide, or when none can be read', async () => {
    const { order, read } = deck({ a: { html: '' }, b: { html: SCENE } });
    assert.equal(await chooseCoverSlide(order, 'a', read), null);
    assert.equal(await chooseCoverSlide([], undefined, read), null);
    assert.equal(await chooseCoverSlide(['a', 'b'], undefined, async () => null), null);
  });

  it('takes no notice of a named slide that is not in the deck', async () => {
    const { order, read, seen } = deck({ a: { html: WORDS } });
    assert.equal((await chooseCoverSlide(order, 'gone', read))?.id, 'a');
    assert.deepEqual(seen, ['a']);
  });
});
