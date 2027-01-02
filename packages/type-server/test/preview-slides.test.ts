import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { deckSlide, previewSlide } from '../src/preview-slides.ts';
import { ArtifactStore } from '../src/store.ts';

async function deck(t: TestContext, slides: Record<string, string>, order?: string[]): Promise<ArtifactStore> {
  const root = await mkdtemp(join(tmpdir(), 'open-artifacts-preview-slides-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ArtifactStore(root);
  await store.publish({
    ...(order && {
      'project/deck.json': { content: JSON.stringify({ v: 5, order, format: { v: 1, shared: ['project/deck.css'] } }) },
      'project/deck.css': { content: 'section { padding: 128px; background: #fff }' },
    }),
    ...Object.fromEntries(Object.entries(slides).map(([id, content]) => [`project/slides/${id}.html`, { content }])),
  });
  return store;
}

describe('slide preview', () => {
  it('follows the source deck, ignoring missing, duplicate and skipped slides and appending unlisted files', async (t) => {
    const store = await deck(t, {
      first: '<section id="first"><p>Intro</p><h1>A &amp; B</h1></section>',
      skip: '<section id="skip" data-deck-skip></section>',
      hidden: '<section id="hidden" hidden="false"></section>',
      last: '<section id="last" data-deck-skip=" False "><p>Last</p></section>',
      flat: '<section id="flat" data-flat data-deck-skip><h1>Flat</h1></section>',
      extra: '<section id="extra"><aside>Speaker notes</aside></section>',
      'invalid.name': '<section></section>',
    }, ['skip', 'first', 'missing', 'hidden', 'last', 'first']);
    assert.deepEqual(await previewSlide(store, 1), { id: 'first', count: 4, title: 'A & B' });
    assert.deepEqual(await previewSlide(store, 2), { id: 'last', count: 4, title: 'Last' });
    assert.deepEqual(await previewSlide(store, 3), { id: 'extra', count: 4 });
    assert.deepEqual(await previewSlide(store, 4), { id: 'flat', count: 4, title: 'Flat' });
    await assert.rejects(previewSlide(store, 5), { status: 400, code: 'no_page' });
  });

  it('reads each slide the way it is written when the index has no format key', async (t) => {
    const inline = '<section id="one"><p style="color:#111">Inline</p></section>';
    const store = await deck(t, {
      one: inline,
      two: '<section id="two" data-deck-skip><h1 class="big">Skipped</h1></section>',
      three: '<section id="three"><h1 class="big">Three</h1></section>',
    });
    const index = (extra: object) => store.publish({ 'project/deck.json': { content: JSON.stringify({ v: 5, order: ['two', 'one', 'three'], ...extra }) } });
    await index({});
    assert.equal((await previewSlide(store, 1)).count, 3, 'no sheet: the skip mark is not read');
    await store.publish({ 'project/deck.css': { content: '.big { font-size: 90px }' } });
    assert.deepEqual(await previewSlide(store, 1), { id: 'one', count: 2, title: 'Inline' });
    assert.deepEqual(await previewSlide(store, 2), { id: 'three', count: 2, title: 'Three' });
    await index({ format: { v: 2, shared: [] } });
    assert.equal((await previewSlide(store, 1)).count, 3);
  });

  it('names a slide that is large for the pictures written into it', async (t) => {
    const picture = `<img src="data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}" alt="Photo">`;
    const store = await deck(t, { one: `<section id="one">${picture}<h1>Photos</h1></section>` }, ['one']);
    assert.deepEqual(await previewSlide(store, 1), { id: 'one', count: 1, title: 'Photos' });
  });

  it('uses every slide if the entire deck is skipped', async (t) => {
    const store = await deck(t, {
      one: '<section id="one" hidden></section>',
      two: '<section id="two" data-deck-skip="yes"><h1>Two</h1></section>',
    }, ['two', 'one']);
    assert.deepEqual(await previewSlide(store, 1), { id: 'two', count: 2, title: 'Two' });
    assert.deepEqual(await previewSlide(store, 2), { id: 'one', count: 2 });
  });

  it('handles inline slides without an index, long tags, quotes and comments', async (t) => {
    const store = await deck(t, {
      one: '<section id="one" title="a > b" hidden></section>',
      two: `<section id="two" ${' '.repeat(1200)}hidden></section>`,
      three: '<!-- <section hidden> --><section id="three"><h1>Visible</h1></section>',
      four: '<section id="four" title="hidden" data-deck-skip><p>Inline</p></section>',
    });
    assert.deepEqual(await previewSlide(store, 1), { id: 'four', count: 2, title: 'Inline' });
    assert.deepEqual(await previewSlide(store, 2), { id: 'three', count: 2, title: 'Visible' });
  });

  it('rejects out-of-range or invalid pages, including a deck with no slides directory', async (t) => {
    const store = await deck(t, {}, []);
    for (const page of [-1, 0, 0.5, NaN, Infinity]) {
      await assert.rejects(previewSlide(store, page), { status: 400, code: 'invalid_argument' });
    }
    await assert.rejects(previewSlide(store, 1), { status: 400, code: 'no_page' });
  });

  it('does not follow a linked slide directory into private files', async (t) => {
    const store = await deck(t, {}, []);
    const privateDir = store.resolve('_agent');
    await mkdir(privateDir);
    await writeFile(join(privateDir, 'private.html'), '<section id="private"><h1>Private</h1></section>');
    await symlink(privateDir, store.resolve('project/slides'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(previewSlide(store, 1), { status: 400, code: 'no_page' });
  });
});

describe("the slide a snapshot names", () => {
  it('is a place in the deck from 1, skipped slides counted, or an id', async (t) => {
    const store = await deck(t, {
      cover: '<section id="cover"><h1>Cover</h1></section>',
      skip: '<section id="skip" data-deck-skip><h1>Later</h1></section>',
      last: '<section id="last"><h1>Last</h1></section>',
    }, ['cover', 'skip', 'last']);
    assert.deepEqual(await deckSlide(store, 2), { id: 'skip', position: 2, count: 3 });
    assert.deepEqual(await deckSlide(store, 'last'), { id: 'last', position: 3, count: 3 });
    await assert.rejects(deckSlide(store, 4), { status: 400, code: 'no_page' });
    await assert.rejects(deckSlide(store, 'missing'), { status: 400, code: 'no_page' });
    for (const bad of [0, 1.5, true, null, ['cover']]) await assert.rejects(deckSlide(store, bad), { status: 400, code: 'invalid_argument' });
  });
});
