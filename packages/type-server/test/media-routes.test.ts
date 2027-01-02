/**
 * The editor's `media` routes (`_api/media*`, `src/media.ts`): the owner's call relayed to the daemon's Type API as
 * `runtime: 'editor'`, streamed back line by line with one answer at the end; limits and provenance; a request that
 * names a path refused before the daemon hears of it; the request closing cancels the daemon's call; a viewer who is
 * not the owner, and a server whose daemon serves no media, get none (and `stores.media` says so).
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { OpenArtifactsError, type TypeApiMediaRequest } from '@openartifactsai/protocol';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';

const utf8 = new TextEncoder();
const line = (event: unknown): Uint8Array => utf8.encode(`${JSON.stringify(event)}\n`);
const REF = '/_blob/0123456789abcdef0123456789abcdef';

describe('the editor’s media routes', () => {
  let dir: string;
  let assets: string;
  let server: TypeServer;
  let readOnly = false;
  const started: TypeApiMediaRequest[] = [];
  let aborted: AbortSignal | null = null;
  let next: 'answer' | 'hang' | 'old' | 'cut' = 'answer';

  const daemon = {
    artifact: async () => ({ read_only: readOnly }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
    async mediaStream(request: TypeApiMediaRequest, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
      started.push(request);
      if (next === 'old') throw new OpenArtifactsError('not_found', 'No such route.');
      aborted = signal;
      const mode = next;
      return (async function* () {
        yield line({ t: 'progress', done: 1, total: 2 });
        if (mode === 'hang') {
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
          return;
        }
        if (mode === 'cut') return;
        yield line({ t: 'done', result: { kind: 'image', images: [{ ref: REF, mime: 'image/png', w: 1, h: 1 }] } });
        yield line({ t: 'progress', done: 2 });
      })();
    },
    mediaLimits: async (id: string) => ({ speech: null, transcript: null, image: { name: 'fix' }, setup: id }),
    mediaProvenance: async (_id: string, ref: string) => ({ provenance: ref === REF ? { kind: 'image', source: 'Fixture', name: 'fix', request: { prompt: 'p' }, by: 'editor', at: 'now' } : null }),
  } as unknown as TypeApiLike;

  const post = (page: string, route: string, body: unknown): Promise<Response> =>
    fetch(new URL(route, page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const lines = async (res: Response): Promise<Record<string, unknown>[]> =>
    (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const stores = async (page: string): Promise<Record<string, unknown>> => ((await (await fetch(new URL('_api/session', page))).json()) as { stores: Record<string, unknown> }).stores;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-media-routes-'));
    assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'slides'), { recursive: true });
    await writeFile(join(assets, 'editors', 'slides', 'index.html'), '<!doctype html><title>slides</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads'), daemon });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('streams the owner’s call, relayed as the editor’s, ending with its answer', async () => {
    const opened = await server.open({ id: 'art_media1', root: join(dir, 'Deck'), type: 'slides', title: 'Deck' });
    assert.equal((await stores(opened.url)).media, true);
    const res = await post(opened.url, '_api/media', { client: 'editor-view-1', request: { kind: 'image', prompt: 'A dot' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /ndjson/);
    const events = await lines(res);
    assert.deepEqual(events.map((e) => e.t), ['progress', 'done']);
    assert.deepEqual(started.at(-1), { id: 'art_media1', view: 'editor-view-1', runtime: 'editor', request: { kind: 'image', prompt: 'A dot' } });
    next = 'cut';
    const cut = await lines(await post(opened.url, '_api/media', { client: 'editor-view-1', request: { kind: 'image', prompt: 'A dot' } }));
    next = 'answer';
    assert.deepEqual(cut.map((e) => e.t), ['progress', 'error']);
  });

  it('refuses a path or a bad call as one error line, before the daemon hears of it', async () => {
    const opened = await server.open({ id: 'art_media1', root: join(dir, 'Deck'), type: 'slides', title: 'Deck' });
    const count = started.length;
    for (const body of [{ request: { kind: 'image', prompt: 'x' } }, { client: 'editor-view-1', request: { kind: 'transcript', audio: '/etc/hosts' } }, { client: 'editor-view-1', request: { kind: 'film' } }]) {
      const events = await lines(await post(opened.url, '_api/media', body));
      assert.deepEqual([events.length, events[0]!.t, events[0]!.code], [1, 'error', 'invalid_request'], JSON.stringify(body));
    }
    assert.equal(started.length, count);
  });

  it('limits and provenance', async () => {
    const opened = await server.open({ id: 'art_media1', root: join(dir, 'Deck'), type: 'slides', title: 'Deck' });
    const limits = (await (await fetch(new URL('_api/media/limits', opened.url))).json()) as Record<string, unknown>;
    assert.deepEqual(limits, { speech: null, transcript: null, image: { name: 'fix' }, setup: 'art_media1' });
    const made = (await (await fetch(new URL(`_api/media/provenance?ref=${encodeURIComponent(REF)}`, opened.url))).json()) as { provenance: { by: string } };
    assert.equal(made.provenance.by, 'editor');
    const none = (await (await fetch(new URL('_api/media/provenance?ref=%2F_blob%2Fffff', opened.url))).json()) as { provenance: unknown };
    assert.equal(none.provenance, null);
  });

  it('the editor going away cancels the daemon’s call', async () => {
    const opened = await server.open({ id: 'art_media1', root: join(dir, 'Deck'), type: 'slides', title: 'Deck' });
    next = 'hang';
    aborted = null;
    const controller = new AbortController();
    const res = await fetch(new URL('_api/media', opened.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client: 'editor-view-1', request: { kind: 'speech', lines: [{ text: 'Long' }] } }),
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    const deadline = Date.now() + 3000;
    while (!(aborted as AbortSignal | null)?.aborted && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    assert.equal((aborted as AbortSignal | null)?.aborted, true);
    next = 'answer';
  });

  it('a daemon without the route: capability_removed', async () => {
    const opened = await server.open({ id: 'art_media1', root: join(dir, 'Deck'), type: 'slides', title: 'Deck' });
    next = 'old';
    const events = await lines(await post(opened.url, '_api/media', { client: 'editor-view-1', request: { kind: 'image', prompt: 'x' } }));
    next = 'answer';
    assert.deepEqual([events.length, events[0]!.t, events[0]!.code], [1, 'error', 'capability_removed']);
  });

  it('only the owner: a page served as a viewer’s gets no media', async () => {
    readOnly = true;
    try {
      const opened = await server.open({ id: 'art_media2', root: join(dir, 'Viewer'), type: 'slides', title: 'Viewer' });
      assert.equal((await stores(opened.url)).media, undefined);
      const count = started.length;
      const refused = await post(opened.url, '_api/media', { client: 'editor-view-1', request: { kind: 'image', prompt: 'x' } });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
      assert.equal((await fetch(new URL('_api/media/limits', opened.url))).status, 403);
      assert.equal(started.length, count);
    } finally {
      readOnly = false;
    }
  });

  it('a server with no daemon: no media store, the route is not found', async () => {
    const plain = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads2') });
    await plain.listen();
    try {
      const opened = await plain.open({ root: join(dir, 'Plain'), type: 'slides', title: 'Plain' });
      assert.equal((await stores(opened.url)).media, undefined);
      assert.equal((await post(opened.url, '_api/media', { client: 'editor-view-1', request: { kind: 'image', prompt: 'x' } })).status, 404);
    } finally {
      await plain.stop();
    }
  });
});
