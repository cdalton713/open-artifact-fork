/**
 * Which artifacts get a new picture: one whose thumbnail is older than its files, never one whose thumbnail the
 * person chose.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
  });

  it('takes a picture of a page whose thumbnail is old, not of one whose thumbnail was chosen', async () => {
    const taken: string[] = [];
    const saved: string[] = [];
    const api: PageApi = {
      list: async () => ({ artifacts: [artifact('chosen', { thumbnail: 'older', picked: true }), artifact('stale', { thumbnail: 'older' })], types: [] }),
      open: async () => ({ viewUrl: '' }) as never,
      preview: async (id) => `http://127.0.0.1:1/${id}`,
      update: async () => artifact('x'),
      remove: async () => ({}) as never,
      restore: async () => artifact('x'),
      saveThumbnail: async (id, version) => {
        saved.push(id);
        return version;
      },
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
    const store = createPageStore({ api, host, t: (key) => key });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    for (let i = 0; i < 20 && saved.length === 0; i++) await new Promise((done) => setTimeout(done, 5));
    stop();
    assert.deepEqual(taken, ['http://127.0.0.1:1/stale']);
    assert.deepEqual(saved, ['stale']);
  });
});
