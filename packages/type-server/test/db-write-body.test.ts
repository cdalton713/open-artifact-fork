/** `_api/db/write` takes a JSON object and nothing else. */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';

describe('the body of a db write', () => {
  let dir: string;
  let server: TypeServer;
  let endpoint: URL;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-db-body-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads') });
    await server.listen();
    const opened = await server.open({ id: 'art_dbbody', root: join(dir, 'Board'), type: 'whiteboard', title: 'Board' });
    endpoint = new URL('_api/db/write', opened.url);
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const post = (body: string): Promise<Response> => fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', origin: endpoint.origin }, body });

  for (const [kind, body] of [['an array', '[]'], ['a string', '"writes"'], ['a number', '7'], ['null', 'null']] as const) {
    it(`refuses ${kind} as an invalid argument`, async () => {
      const answer = await post(body);
      assert.equal(answer.status, 400);
      const said = (await answer.json()) as { code: string; message: string };
      assert.equal(said.code, 'invalid_argument');
      assert.equal(said.message, 'The write must be a JSON object.');
    });
  }

  it('still writes for an object', async () => {
    const answer = await post(JSON.stringify({ client: 'c1', writes: [{ op: 'set', path: 'elements/n1', data: { type: 'note', x: 0, y: 0, text: 'Hi' } }] }));
    assert.equal(answer.status, 200, await answer.text());
  });
});
