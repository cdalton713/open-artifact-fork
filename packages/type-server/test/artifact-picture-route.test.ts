/**
 * `_api/artifact-picture`: the owner's page of a built-in editor gets pictures of the artifacts it links to, from the
 * daemon's `type.artifact.picture`; a viewer's page, a free page and a server with no daemon get none.
 */

import { OpenArtifactsError } from '@openartifactsai/protocol';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { TypeApi } from '@openartifactsai/server-sdk';
import { createTypeServer, type TypeApiLike, type TypeServer } from '../src/index.ts';
import type { TypeName } from '../src/types.ts';

const LINK = 'open-artifacts://artifact/art_board00001#board';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('the artifact picture route', () => {
  let dir: string;
  let assets: string;
  let server: TypeServer;
  let readOnly = false;
  let answer: (signal: AbortSignal) => Promise<Buffer>;
  const asked: unknown[] = [];

  const daemon: TypeApiLike & Pick<TypeApi, 'artifactPicture'> & { artifact(): Promise<{ read_only: boolean }> } = {
    artifact: async () => ({ read_only: readOnly }),
    wake: async () => ({ status: 'inbox', via: 'link' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    touch: async () => ({}),
    artifactPicture(request, signal) {
      asked.push(request);
      return answer(signal);
    },
  };

  const open = async (id: string, type: TypeName = 'slides'): Promise<string> => (await server.open({ id, root: join(dir, id), type, title: id })).url;
  const post = (page: string, body: unknown, signal?: AbortSignal): Promise<Response> =>
    fetch(new URL('_api/artifact-picture', page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const offered = async (page: string): Promise<unknown> => ((await (await fetch(new URL('_api/session', page))).json()) as { stores: Record<string, unknown> }).stores.artifactPicture;
  const codeOf = async (response: Response): Promise<string> => ((await response.json()) as { code: string }).code;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-artifact-picture-'));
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

  beforeEach(() => {
    asked.length = 0;
    answer = async () => PNG;
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('gives the owner the daemon\u2019s picture', async () => {
    const page = await open('art_talk000001');
    assert.equal(await offered(page), true);
    const response = await post(page, { link: LINK, width: 960, height: 540, scale: 1.5 });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
    assert.deepEqual(asked, [{ id: 'art_talk000001', link: LINK, width: 960, height: 540, scale: 1.5 }]);
  });

  it('refuses a request without a link, or with a size or scale out of range', async () => {
    const page = await open('art_talk000001');
    const good = { link: LINK, width: 960, height: 540 };
    for (const wrong of [{ link: 1 }, { width: 0 }, { height: 5000 }, { width: '960' }, { scale: 9 }, { timeoutMs: 0 }]) {
      assert.equal((await post(page, { ...good, ...wrong })).status, 400, JSON.stringify(wrong));
    }
    assert.equal(asked.length, 0);
  });

  it('passes on why there is no picture', async () => {
    answer = async () => { throw new OpenArtifactsError('unsupported', 'No Chrome on this computer.', { status: 400 }); };
    const response = await post(await open('art_talk000001'), { link: LINK, width: 960, height: 540 });
    assert.equal(response.status, 400);
    assert.equal(await codeOf(response), 'unsupported');
  });

  it('stops the daemon\u2019s work when the time is up, and when the page stops waiting', async () => {
    const page = await open('art_talk000001');
    let stopped = 0;
    answer = (signal) => new Promise((_, refuse) => signal.addEventListener('abort', () => {
      stopped += 1;
      refuse(new OpenArtifactsError('timeout', 'Too long.', { status: 504 }));
    }));
    const until = async (done: () => boolean): Promise<void> => {
      while (!done()) await new Promise((next) => setTimeout(next, 5));
    };
    const late = await post(page, { link: LINK, width: 960, height: 540, timeoutMs: 20 });
    assert.equal(late.status, 504);
    assert.equal(await codeOf(late), 'timeout');
    assert.equal(stopped, 1);

    const leaving = new AbortController();
    const left = post(page, { link: LINK, width: 960, height: 540 }, leaving.signal);
    await until(() => asked.length === 2);
    leaving.abort();
    await assert.rejects(left);
    await until(() => stopped === 2);
  });

  it('a viewer\u2019s page is not offered it, and does not reach the daemon', async () => {
    readOnly = true;
    try {
      const page = await open('art_talk000002');
      assert.equal(await offered(page), undefined);
      const refused = await post(page, { link: LINK, width: 960, height: 540 });
      assert.equal(refused.status, 403);
      assert.equal(await codeOf(refused), 'not_granted');
      assert.equal(asked.length, 0);
    } finally {
      readOnly = false;
    }
  });

  it('refuses a design, whose boards run their author\u2019s code', async () => {
    const page = await open('art_board00001', 'design');
    assert.equal(await offered(page), undefined);
    assert.equal((await post(page, { link: LINK, width: 960, height: 540 })).status, 403);
    assert.equal(asked.length, 0);
  });

  it('a server with no daemon offers none', async () => {
    const plain = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads2') });
    await plain.listen();
    try {
      const opened = await plain.open({ root: join(dir, 'Plain'), type: 'slides', title: 'Plain' });
      assert.equal(await offered(opened.url), undefined);
      assert.equal((await post(opened.url, { link: LINK, width: 960, height: 540 })).status, 404);
    } finally {
      await plain.stop();
    }
  });
});
