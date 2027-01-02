/**
 * Which artifacts get a picture: one that has none, once it has gone unchanged for a while, and one the library asks for;
 * never one that has a thumbnail, however old, or one whose thumbnail the person chose. And the scripts and the check a
 * host takes it with (`library/capture.ts`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { almostEmptyPicture, areaScript, captureRecipe, flatPicture, shownScript } from '../src/library/capture.ts';
import { pageView } from '../src/library/shape.ts';
import type { PageArtifact } from '../src/library/routes.ts';
import { createPageStore, type PageHost } from '../src/store.ts';
import type { PageApi } from '../src/api.ts';

const artifact = (id: string, change: Partial<PageArtifact> = {}): PageArtifact => ({
  ...pageView({ id, root: `/tmp/${id}`, type: 'design', createdAt: '2026-01-01T00:00:00.000Z', contentAt: '2026-01-02T00:00:00.000Z' }, 'test'),
  ...change,
});

describe('thumbnails', () => {
  it('marks a chosen thumbnail as picked', () => {
    assert.equal(pageView({ id: 'a', thumbnail: '/x?id=a&v=1', thumbnailPicked: true }, 'test').picked, true);
    assert.equal(pageView({ id: 'b', thumbnail: '/x?id=b&v=1' }, 'test').picked, undefined);
    assert.equal(pageView({ id: 'c', thumbnail: '/x?id=c&v=1', thumbnailWanted: true }, 'test').wanted, true);
  });

  /** A page over `artifacts` that takes pictures; `answer`: what the library says of each saved one. */
  const pageOf = (artifacts: PageArtifact[], { answer = (_id: string, version: string): string | null => version, coverQuietMs = 60_000 } = {}) => {
    const taken: string[] = [];
    const api: PageApi = {
      list: async () => ({ artifacts, types: [] }),
      open: async () => ({ viewUrl: '' }) as never,
      preview: async (id) => id,
      update: async () => artifact('x'),
      remove: async () => ({}) as never,
      restore: async () => artifact('x'),
      saveThumbnail: async (id, version) => answer(id, version),
      thumbnailUrl: () => '',
      events: () => null,
    };
    const host: PageHost = {
      canCreate: () => false,
      create: () => {},
      away: () => false,
      pendingWindow: () => null,
      show: async () => ({ sessionGone: false }),
      copy: async () => {},
      capture: async (url) => {
        taken.push(url);
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
      visible: () => true,
    };
    return { taken, store: createPageStore({ api, host, t: (key) => key, coverQuietMs }) };
  };
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 400 && !done(); i++) await wait(5);
    assert.ok(done());
  };

  it('takes a picture of a page without a thumbnail, not of one that has an old or a chosen one', async () => {
    const { taken, store } = pageOf([
      artifact('chosen', { thumbnail: 'older', picked: true }),
      artifact('old', { thumbnail: 'older' }),
      artifact('none'),
      artifact('asked', { thumbnail: 'older', wanted: true }),
      artifact('missing-type', { openable: false }),
    ], { answer: (id, version) => (id === 'asked' ? 'older' : version) });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await until(() => taken.length === 2);
    await wait(30);
    stop();
    assert.deepEqual(taken, ['none', 'asked']);
    const shown = Object.fromEntries(store.getState().artifacts.map((a) => [a.id, a.thumbnail]));
    assert.deepEqual(shown, { chosen: 'older', old: 'older', none: '2026-01-02T00:00:00.000Z', asked: 'older', 'missing-type': null });
    assert.equal(store.getState().artifacts.find((a) => a.id === 'asked')!.wanted, false);
  });

  it('leaves the card without a picture when the library kept none', async () => {
    const { taken, store } = pageOf([artifact('blank')], { answer: () => null });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await until(() => taken.length === 1);
    await wait(30);
    stop();
    assert.deepEqual(taken, ['blank'], 'tried once for this content');
    assert.equal(store.getState().artifacts[0]!.thumbnail, null);
  });

  it('waits for an artifact that is being made to go unchanged; one the library asks for is taken at once', async () => {
    const justNow = new Date().toISOString();
    const { taken, store } = pageOf([artifact('making', { updatedAt: justNow }), artifact('asked', { thumbnail: 'older', wanted: true, updatedAt: justNow })], { coverQuietMs: 400 });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await until(() => taken.length === 1);
    assert.deepEqual(taken, ['asked']);
    await until(() => taken.length === 2);
    assert.deepEqual(taken, ['asked', 'making']);
    assert.ok(Date.now() - Date.parse(justNow) >= 400);
    stop();
  });

  it('does not take one that changed unheard while it waited', async () => {
    const listed = [artifact('making', { updatedAt: new Date().toISOString() })];
    const { taken, store } = pageOf(listed, { coverQuietMs: 200 });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await wait(120);
    const changed = Date.now();
    listed[0] = { ...listed[0]!, updatedAt: new Date(changed).toISOString() };
    await until(() => taken.length === 1);
    assert.ok(Date.now() - changed >= 200, 'a full wait after the change');
    stop();
  });

  it('stops waiting when the page closes', async () => {
    const { taken, store } = pageOf([artifact('making', { updatedAt: new Date().toISOString() })], { coverQuietMs: 60 });
    await store.getState().reload();
    store.getState().watchThumbnails()();
    await wait(120);
    assert.deepEqual(taken, []);
  });
});

describe('taking a thumbnail', () => {
  it('has scripts that parse for every type, and waits for nothing on a type it does not know', () => {
    for (const type of ['design', 'motion', 'slides', 'docs', 'sheets', 'whiteboard', 'data', 'design-system', 'page', 'my-type']) {
      const recipe = captureRecipe(type);
      assert.doesNotThrow(() => new Function(`return ${shownScript(recipe)}`), type);
      assert.doesNotThrow(() => new Function(`return ${areaScript(recipe.find)}`), type);
      assert.ok(recipe.find !== 'null' || recipe.shown !== undefined || type === 'my-type', `${type} says when it is drawn`);
    }
    assert.equal(shownScript(captureRecipe('my-type')), 'true');
  });

  it('tells a picture of one color from a page of text, whose first column is all margin', () => {
    const [width, height] = [1280, 800];
    const page = new Uint8Array(width * height * 4).fill(255);
    assert.equal(flatPicture(page), true);
    // Lines of words from the left margin on, on every 24th row of pixels: a small part of the page.
    for (let y = 60; y < height; y += 24) for (let x = 200; x < 900; x++) if (x % 3 === 0) page.fill(30, (y * width + x) * 4, (y * width + x) * 4 + 3);
    assert.equal(flatPicture(page), false);
  });

  it('tells a picture that shows next to nothing by its bytes for its size', () => {
    const jpeg = (bytes: number, width: number, height: number) => {
      const out = new Uint8Array(bytes);
      out.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255]);
      return out;
    };
    assert.equal(almostEmptyPicture(jpeg(4_000, 720, 450)), true);
    assert.equal(almostEmptyPicture(jpeg(20_000, 720, 450)), false);
    assert.equal(almostEmptyPicture(jpeg(20_000, 2400, 1600)), true);
    assert.equal(almostEmptyPicture(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), false, 'no size to go by');
    assert.equal(almostEmptyPicture(new Uint8Array()), false);
  });
});
