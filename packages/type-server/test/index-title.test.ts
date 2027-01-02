/** The title a page saves in its artifact's index reaches the daemon with that save, so the library shows it at once. */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, it } from 'node:test';
import { createTypeServer, TYPES, type TypeApiLike, type TypeServer } from '../src/index.ts';

let dir: string;
let server: TypeServer;
const touched: Array<{ paths: string[]; title?: string }> = [];

const daemon = {
  artifact: async () => ({ read_only: false }),
  wake: async () => ({ status: 'queued', via: 'inbox' }),
  presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
  async touch(_id: string, change: { paths: string[]; title?: string }) {
    touched.push(change);
    return {};
  },
} as unknown as TypeApiLike;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'open-artifacts-index-title-'));
  const assets = join(dir, 'assets');
  await mkdir(join(assets, 'editors', 'slides'), { recursive: true });
  await writeFile(join(assets, 'editors', 'slides', 'index.html'), '<!doctype html><title>slides</title>');
  await writeFile(join(assets, 'support.js'), '/* runtime */');
  server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads'), daemon });
  await server.listen();
});

after(async () => {
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

it('goes with the save of the index, and with no other save', async () => {
  const root = join(dir, 'Deck');
  for (const [path, text] of Object.entries(TYPES.slides.scaffold('Draft', join(root, 'project')))) {
    await mkdir(dirname(join(root, 'project', path)), { recursive: true });
    await writeFile(join(root, 'project', path), text);
  }
  const { url } = await server.open({ id: 'art_deck000001', root, type: 'slides', title: 'Draft' });
  const save = async (path: string, content: string): Promise<void> => {
    const res = await fetch(new URL('_api/publish', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client: 'page', files: { [path]: { content } } }),
    });
    assert.equal(res.status, 200);
  };
  await save('project/slides/extra.html', '<section id="extra"></section>');
  const deck = JSON.parse(await readFile(join(root, 'project', 'deck.json'), 'utf8')) as object;
  await save('project/deck.json', JSON.stringify({ ...deck, title: 'Spring menu' }));
  assert.deepEqual(touched.map(({ paths, title }) => [paths, title]), [
    [['project/slides/extra.html'], undefined],
    [['project/deck.json'], 'Spring menu'],
  ]);
});
