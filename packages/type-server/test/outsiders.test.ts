/**
 * Whether people from outside can open an artifact shared on the local network, or have changed it: told to the
 * owner's pages on this computer, again whenever it changes. Guests are simulated with an `x-test-guest` header.
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';

const secret = 'test-secret';

interface EventStream {
  /** Every `outsiders` value heard so far. */
  heard: boolean[];
  until(count: number): Promise<void>;
  close(): Promise<void>;
}

async function listen(page: string, client: string, headers: Record<string, string> = {}): Promise<EventStream> {
  const response = await fetch(new URL(`_api/events?client=${client}`, page), { headers });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const heard: boolean[] = [];
  const waiting: { wake?: () => void } = {};
  void (async () => {
    let text = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      const blocks = text.split('\n\n');
      text = blocks.pop()!;
      for (const block of blocks) {
        if (/^event: outsiders$/m.test(block)) heard.push(JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as boolean);
      }
      waiting.wake?.();
    }
  })();
  return {
    heard,
    async until(count) {
      const deadline = Date.now() + 5000;
      while (heard.length < count) {
        assert.ok(Date.now() < deadline, `heard ${JSON.stringify(heard)}`);
        await new Promise<void>((resolve) => {
          waiting.wake = resolve;
          setTimeout(resolve, 100);
        });
      }
    },
    close: () => reader.cancel(),
  };
}

describe('people from outside', () => {
  let dir: string;
  let root: string;
  let server: TypeServer;
  let page: string;
  let id: string;

  const daemon = {
    artifact: async () => ({ read_only: false }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
    artifactInfo: async () => ({ artifacts: {} }),
  } as unknown as TypeApiLike;

  const share = async (body: Record<string, unknown>): Promise<{ links: Record<string, { url: string }> }> => {
    const res = await fetch(new URL('/__open-artifacts/share', page), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id, ...body }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as { links: Record<string, { url: string }> };
  };
  const session = async (headers: Record<string, string> = {}): Promise<{ outsiders?: boolean }> => (await (await fetch(new URL('_api/session', page), { headers })).json()) as { outsiders?: boolean };
  const joinAs = async (link: string): Promise<Record<string, string>> => {
    const res = await fetch(link, { method: 'POST', redirect: 'manual', headers: { 'x-test-guest': '1', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Eve' });
    assert.equal(res.status, 303);
    return { 'x-test-guest': '1', cookie: res.headers.get('set-cookie')!.split(';')[0]! };
  };
  const write = (headers: Record<string, string>, writes: unknown): Promise<Response> =>
    fetch(new URL('_api/db/write', page), { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ client: 'eve', writes }) });

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-outsiders-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'whiteboard'), { recursive: true });
    await writeFile(join(assets, 'editors', 'whiteboard', 'index.html'), '<!doctype html><title>Whiteboard</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    root = join(dir, 'Retro');
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, downloadsDir: join(dir, 'downloads'), daemon, lanAddresses: () => [], isLocal: (req) => req.headers['x-test-guest'] === undefined });
    await server.listen();
    const opened = await server.open({ id: 'art_board00001', root, type: 'whiteboard', title: 'Retro' });
    page = opened.url;
    id = opened.id;
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('follows whether a link lets anyone in', async () => {
    const owner = await listen(page, 'owner-page');
    try {
      assert.equal((await session()).outsiders, false);
      await share({ lan: true });
      assert.equal((await session()).outsiders, true);
      await share({ links: { editor: false, commenter: false, viewer: false } });
      assert.equal((await session()).outsiders, false, 'on the network with every link off');
      await share({ links: { editor: true } });
      await share({ lan: false });
      assert.equal((await session()).outsiders, false);
      await owner.until(4);
      assert.deepEqual(owner.heard, [true, false, true, false]);
    } finally {
      await owner.close();
    }
  });

  it('stays once a guest has changed the artifact, and is told to the owner only', async () => {
    const { links } = await share({ lan: true });
    const eve = await joinAs(links.editor!.url);
    assert.equal((await session(eve)).outsiders, undefined);
    const owner = await listen(page, 'owner-page-2');
    const guest = await listen(page, 'eve-page', eve);
    try {
      assert.equal((await write(eve, [{ op: 'set', path: 'not a path', data: {} }])).ok, false);
      assert.equal(JSON.parse(await readFile(join(root, '.sharing.json'), 'utf8')).guestsWrote, undefined, 'a refused write is none');
      const note = { type: 'note', x: 0, y: 0, text: 'Hi', color: 'yellow' };
      assert.equal((await write(eve, [{ op: 'set', path: 'elements/n1', data: note }])).status, 200);
      await owner.until(1);
      assert.equal((await write(eve, [{ op: 'set', path: 'elements/n2', data: note }])).status, 200);
      await share({ lan: false });
      await owner.until(2);
      assert.deepEqual(owner.heard, [true, true]);
      assert.deepEqual(guest.heard, []);
      assert.equal((await session()).outsiders, true);

      server.close(id);
      page = (await server.open({ id, root, type: 'whiteboard' })).url;
      assert.equal((await session()).outsiders, true, 'known on the next open');
    } finally {
      await owner.close();
      await guest.close();
    }
  });
});
