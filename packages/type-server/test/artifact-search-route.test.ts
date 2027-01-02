/**
 * `_api/artifact-search`: the owner's deck finds the other artifacts on this computer by title,
 * relayed to the daemon's `type.artifact.search`; a viewer's page, and a server with no daemon, get none.
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';

describe('the artifact search route', () => {
  let dir: string;
  let assets: string;
  let server: TypeServer;
  let readOnly = false;
  const asked: unknown[] = [];
  const menu = { id: 'art_deck000001', href: 'open-artifacts://artifact/art_deck000001', title: 'Spring menu deck', type: 'slides' };

  const daemon = {
    artifact: async () => ({ read_only: readOnly }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
    async artifactSearch(...args: unknown[]) {
      asked.push(args);
      return { results: [menu], cursor: '10' };
    },
  } as unknown as TypeApiLike;

  const post = (page: string, body: unknown): Promise<Response> =>
    fetch(new URL('_api/artifact-search', page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const offered = async (page: string): Promise<unknown> => ((await (await fetch(new URL('_api/session', page))).json()) as { stores: Record<string, unknown> }).stores.artifactSearch;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-artifact-search-'));
    assets = join(dir, 'assets');
    for (const type of ['design', 'slides']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
    }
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

  it('answers the owner from the daemon, a page at a time', async () => {
    const opened = await server.open({ id: 'art_talk000001', root: join(dir, 'Talk'), type: 'slides', title: 'Talk' });
    assert.equal(await offered(opened.url), true);
    const res = await post(opened.url, { query: 'menu', cursor: '10' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { results: [menu], cursor: '10' });
    assert.deepEqual(asked.at(-1), ['art_talk000001', 'menu', '10']);
  });

  it('refuses a query over 100 characters, or none', async () => {
    const opened = await server.open({ id: 'art_talk000001', root: join(dir, 'Talk'), type: 'slides', title: 'Talk' });
    const count = asked.length;
    assert.equal((await post(opened.url, { query: 'a'.repeat(101) })).status, 400);
    assert.equal((await post(opened.url, {})).status, 400);
    assert.equal(asked.length, count);
    assert.equal((await post(opened.url, { query: '' })).status, 200);
  });

  it('refuses whoever is not granted it: a viewer\u2019s page is not offered it, and does not reach the daemon', async () => {
    readOnly = true;
    try {
      const opened = await server.open({ id: 'art_talk000002', root: join(dir, 'Viewer'), type: 'slides', title: 'Viewer' });
      assert.equal(await offered(opened.url), undefined);
      const count = asked.length;
      const refused = await post(opened.url, { query: '' });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
      assert.equal(asked.length, count);
    } finally {
      readOnly = false;
    }
  });

  it('refuses a design, whose boards run their author\u2019s code', async () => {
    const count = asked.length;
    const opened = await server.open({ id: 'art_board00001', root: join(dir, 'Boards'), type: 'design', title: 'Boards' });
    assert.equal(await offered(opened.url), undefined);
    assert.equal((await post(opened.url, { query: '' })).status, 403);
    assert.equal(asked.length, count);
  });

  it('a server with no daemon offers none', async () => {
    const plain = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads2') });
    await plain.listen();
    try {
      const opened = await plain.open({ root: join(dir, 'Plain'), type: 'slides', title: 'Plain' });
      assert.equal(await offered(opened.url), undefined);
      assert.equal((await post(opened.url, { query: '' })).status, 404);
    } finally {
      await plain.stop();
    }
  });
});
