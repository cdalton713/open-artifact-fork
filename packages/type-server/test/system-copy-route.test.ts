/**
 * `_api/design/system-copy`: how an installed design system's copy compares with the system it came from. Everyone
 * who can open the design or deck asks; only its owner and editors sync. The system is found through the daemon by
 * its address, or by the folder an older record names (a Sync then records the address); a system the daemon does
 * not give is "Source not found".
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { API } from '@openartifactsai/runtime/http-api';
import { createTypeServer, TYPES, type TypeApiLike, type TypeServer } from '../src/index.ts';

const SYSTEM_URL = 'open-artifacts://artifact/art_system000001';

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

describe('the system copy route', () => {
  let dir: string;
  let system: string;
  let server: TypeServer;
  const secret = 'test-secret';
  const asked: string[] = [];
  /** What the server told the daemon had changed. */
  const touched: Array<{ id: string; author: string; paths: string[] }> = [];

  const daemon = {
    artifact: async () => ({ read_only: false }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    async touch(id: string, change: { author: string; paths: string[] }) {
      touched.push({ id, author: change.author, paths: change.paths });
      return {};
    },
    async systemSource(_id: string, source: string) {
      asked.push(source);
      if (source !== SYSTEM_URL && source !== system) return { found: false };
      return { found: true, url: SYSTEM_URL, title: 'Acme', root: system, view_url: 'http://127.0.0.1:1/system' };
    },
  } as unknown as TypeApiLike;

  const guest = (cookie = '', init: RequestInit = {}): RequestInit => ({
    ...init,
    redirect: 'manual',
    headers: { 'x-test-guest': '1', ...(cookie ? { cookie } : {}), ...((init.headers as Record<string, string>) ?? {}) },
  });
  const post = (page: string, body: unknown, init: RequestInit = {}): Promise<Response> =>
    fetch(new URL(API.systemCopy, page), { ...init, method: 'POST', headers: { 'content-type': 'application/json', ...((init.headers as Record<string, string>) ?? {}) }, body: JSON.stringify(body) });

  /** A design or deck holding an old copy of Acme, recorded by `artifact`; its page, and a viewer's cookie. */
  async function opened(name: string, type: 'design' | 'slides', artifact: string): Promise<{ root: string; page: string; cookie: string }> {
    const root = join(dir, name);
    const content = join(root, 'project');
    await writeFiles(content, TYPES[type].scaffold(name, content));
    const index = join(content, type === 'design' ? 'canvas.json' : 'deck.json');
    const data = JSON.parse(await readFile(index, 'utf8'));
    data.designSystems = [{ title: 'Acme', namespace: 'acme', artifact, version: null, copiedAt: '2026-01-01T00:00:00Z' }];
    await writeFile(index, `${JSON.stringify(data, null, 2)}\n`);
    await writeFiles(content, { 'ds/acme/tokens.json': '{"color":"old"}', 'ds/acme/README.md': 'Acme' });
    const page = await server.open({ root, type, title: name });
    const share = await fetch(new URL('/__open-artifacts/share', page.url), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: page.id, lan: true }),
    });
    const link = ((await share.json()) as { links: Record<string, { url: string }> }).links.viewer!.url;
    const joined = await fetch(link, guest('', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Val' }));
    return { root, page: page.url, cookie: joined.headers.get('set-cookie')!.split(';')[0]! };
  }

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-system-copy-'));
    const assets = join(dir, 'assets');
    for (const type of ['design', 'slides']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
    }
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    system = join(dir, 'Acme');
    await writeFiles(system, { 'project/design-system.json': '{"v":1,"title":"Acme"}', 'project/tokens.json': '{"color":"new"}', 'project/README.md': 'Acme' });
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, viewerName: 'Ada', lanAddresses: () => [], isLocal: (req) => req.headers['x-test-guest'] === undefined, daemon });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('tells a viewer the copy is behind without letting them sync it', async () => {
    const { page, cookie } = await opened('Viewer Canvas', 'design', SYSTEM_URL);
    const status = await post(page, { namespace: 'acme', action: 'status' }, guest(cookie));
    assert.equal(status.status, 200);
    // A viewer is not given the system's page on this computer: only its owner opens it.
    assert.deepEqual(await status.json(), { state: 'behind', changed: 1, removed: 0 });
    const sync = await post(page, { namespace: 'acme', action: 'sync' }, guest(cookie));
    assert.equal(sync.status, 403);
  });

  it('syncs for the owner, and links the system', async () => {
    const { root, page } = await opened('Owner Canvas', 'design', SYSTEM_URL);
    const before = (await (await post(page, { namespace: 'acme', action: 'status' })).json()) as { state: string; open?: string };
    assert.equal(before.state, 'behind');
    assert.equal(before.open, 'http://127.0.0.1:1/system');
    const sync = await post(page, { namespace: 'acme', action: 'sync' });
    assert.equal(sync.status, 200);
    assert.equal(((await sync.json()) as { state: string }).state, 'current');
    assert.equal(await readFile(join(root, 'project', 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"new"}');
  });

  // A Sync wrote the files behind the server's back: with no page open nobody heard of it (the library, a linked
  // computer, a site's plugins), and with one open the version history said the agent had made the change.
  it('reports a Sync as a change by whoever pressed it, in the history too', async () => {
    const { page } = await opened('Told Canvas', 'design', SYSTEM_URL);
    const versions = async (): Promise<Array<{ author: { kind: string; name: string }; files: Array<{ path: string }> }>> => ((await (await fetch(new URL(API.history, page))).json()) as { versions: never[] }).versions;
    assert.equal((await versions()).length, 1);
    touched.length = 0;
    assert.equal((await post(page, { namespace: 'acme', action: 'status' })).status, 200);
    assert.deepEqual(touched, []);
    assert.equal((await post(page, { namespace: 'acme', action: 'sync' })).status, 200);
    const files = ['project/canvas.json', 'project/ds/acme/tokens.json'];
    assert.deepEqual(touched.map(({ author, paths }) => ({ author, paths: [...paths].sort() })), [{ author: 'owner', paths: files }]);
    const [latest] = await versions();
    assert.equal(latest!.author.kind, 'person');
    assert.equal(latest!.author.name, 'Ada');
    assert.deepEqual(latest!.files.map((file) => file.path).sort(), files);
    // A Sync with nothing to copy changes nothing.
    touched.length = 0;
    assert.equal((await post(page, { namespace: 'acme', action: 'sync' })).status, 200);
    assert.deepEqual(touched, []);
  });

  it('finds an older record by its folder, and a Sync records the address', async () => {
    const { root, page } = await opened('Old Deck', 'slides', system);
    assert.equal(((await (await post(page, { namespace: 'acme', action: 'status' })).json()) as { state: string }).state, 'behind');
    assert.equal((await post(page, { namespace: 'acme', action: 'sync' })).status, 200);
    const deck = JSON.parse(await readFile(join(root, 'project', 'deck.json'), 'utf8'));
    assert.equal(deck.designSystems[0].artifact, SYSTEM_URL);
  });

  it('says Source not found for a system the daemon does not give', async () => {
    const { page, cookie } = await opened('Elsewhere', 'design', 'open-artifacts://artifact/art_unknown00001');
    for (const init of [{}, guest(cookie)]) {
      const res = await post(page, { namespace: 'acme', action: 'status' }, init);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { state: 'unavailable', changed: 0, removed: 0 });
    }
    assert.ok(asked.includes('open-artifacts://artifact/art_unknown00001'));
  });
});
