/**
 * A package keeps each file of the built pages once (`scripts/vendor-types.mjs`): the server answers for every place a
 * file had, with its own type and bytes, and nothing changes for a folder that has them all.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';
import { readPageFile } from '../src/page-files.ts';

const put = async (file: string, text: string | Buffer): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};

describe('page files a package keeps once', () => {
  let dir: string;
  let assets: string;
  let server: TypeServer;
  let page: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-page-files-'));
    assets = join(dir, 'vendor', 'type-server');
    await put(join(assets, 'support.js'), '/* runtime */');
    await put(join(assets, 'editors/whiteboard/index.html'), '<!doctype html><script type="module" src="./assets/main.js"></script>');
    await put(join(assets, 'editors/whiteboard/assets/main.js'), 'export {};');
    await put(join(assets, 'editors/whiteboard/assets/here.js'), '/* its own */');
    await put(join(assets, 'shared/0a1b2c.js'), '/* worker */');
    await put(join(assets, 'shared/font.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 2, 255]));
    await put(join(dir, 'vendor/shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await put(join(dir, 'vendor/shell/assets/shell.css'), 'body{}');
    await put(join(dir, 'secret.txt'), 'never served');
    await put(
      join(assets, 'files.json'),
      JSON.stringify({
        moved: {
          'editors/whiteboard/assets/worker.js': 'shared/0a1b2c.js',
          'editors/whiteboard/assets/inter.woff2': 'shared/font.woff2',
          'editors/whiteboard/assets/here.js': 'shared/0a1b2c.js',
          'shell/index.html': '../shell/index.html',
          'shell/assets/shell.css': '../shell/assets/shell.css',
        },
      }),
    );
    server = createTypeServer({ assetsDir: assets, secret: 'test-secret', idleMs: 0, downloadsDir: join(dir, 'downloads') });
    await server.listen();
    page = (await server.open({ id: 'art_files', root: join(dir, 'Board'), type: 'whiteboard', title: 'Board' })).url;
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const get = async (path: string): Promise<{ status: number; type: string | null; body: Buffer }> => {
    const answer = await fetch(new URL(path, page));
    return { status: answer.status, type: answer.headers.get('content-type'), body: Buffer.from(await answer.arrayBuffer()) };
  };

  it('serves a file from where it is kept, by its own name and type', async () => {
    const worker = await get('/_open-artifacts/editors/whiteboard/assets/worker.js');
    assert.equal(worker.status, 200);
    assert.match(worker.type ?? '', /javascript/);
    assert.equal(worker.body.toString(), '/* worker */');
    const font = await get('/_open-artifacts/editors/whiteboard/assets/inter.woff2');
    assert.match(font.type ?? '', /font\/woff2/);
    assert.deepEqual([...font.body], [0x77, 0x4f, 0x46, 0x32, 0, 1, 2, 255]);
    // As a page of an earlier load asks for it.
    assert.equal((await get('./assets/worker.js')).body.toString(), '/* worker */');
  });

  it('serves the Shell the daemon carries', async () => {
    assert.equal((await get('/_open-artifacts/shell/assets/shell.css')).body.toString(), 'body{}');
    // A design canvas opened by its own address has the Shell around it.
    const design = await server.open({ id: 'art_shell', root: join(dir, 'Canvas'), type: 'design', title: 'Canvas' });
    const shell = await fetch(design.url.replace(/index\.html.*$/, ''));
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /window\.boot = \{/);
  });

  it('reads a file that is in its place, whatever the list says', async () => {
    assert.equal((await get('/_open-artifacts/editors/whiteboard/assets/here.js')).body.toString(), '/* its own */');
  });

  it('answers 404 for what neither has, and never leaves the folder for a name the page asks', async () => {
    assert.equal((await get('/_open-artifacts/editors/whiteboard/assets/none.js')).status, 404);
    for (const path of ['..%2f..%2f..%2f..%2f..%2fsecret.txt', '__proto__', 'constructor']) {
      assert.equal((await get(`/_open-artifacts/editors/whiteboard/assets/${path}`)).status, 404, path);
    }
  });

  it('changes nothing for a folder without a list', async () => {
    const plain = join(dir, 'plain');
    await put(join(plain, 'support.js'), 'x');
    assert.equal((await readPageFile(plain, 'support.js')).toString(), 'x');
    await assert.rejects(readPageFile(plain, 'editors/docs/index.html'), { code: 'ENOENT' });
  });
});
