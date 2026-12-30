/** The pictures a page names for its card, read from its folder (`node/page-pictures.ts`). */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PAGE_THUMBNAIL_MAX_BYTES } from '@openartifactsai/protocol';
import { pagePictureIn } from '../src/node/page-pictures.ts';

const dark = 'media="(prefers-color-scheme: dark)"';
const link = (href: string, media = ''): string => `<link rel="artifact-thumbnail" ${media} href="${href}">`;

function folder(t: TestContext, files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-page-pictures-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'art');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const seen = (root: string, scheme?: 'dark'): [string, string] | null => {
  const picture = pagePictureIn(root, scheme === 'dark');
  return picture && [Buffer.from(picture.bytes).toString(), picture.type];
};

test('the light and the dark picture a page names; without a dark one the light one stands for both', (t) => {
  const root = folder(t, { 'index.html': `<title>P</title>${link('./thumb.png')}${link('img/my%20dark.JPG', dark)}`, 'thumb.png': 'day', 'img/my dark.JPG': 'night' });
  assert.deepEqual([seen(root), seen(root, 'dark')], [['day', 'image/png'], ['night', 'image/jpeg']]);
  assert.match(pagePictureIn(root)!.version, /^[0-9a-f]{16}-[0-9a-f]{16}$/);
  assert.equal(pagePictureIn(root, true)!.version, pagePictureIn(root)!.version);
  rmSync(join(root, 'img'), { recursive: true });
  assert.deepEqual([seen(root), seen(root, 'dark')], [['day', 'image/png'], ['day', 'image/png']]);
  assert.match(pagePictureIn(root)!.version, /^[0-9a-f]{16}$/);
});

test('the version follows what a picture holds, not when it was written', (t) => {
  const root = folder(t, { 'index.html': link('thumb.png'), 'thumb.png': 'tuesday' });
  const { version } = pagePictureIn(root)!;
  utimesSync(join(root, 'thumb.png'), 1, 1);
  assert.equal(pagePictureIn(root)!.version, version);
  writeFileSync(join(root, 'thumb.png'), 'wednesda');
  assert.notEqual(pagePictureIn(root)!.version, version);
});

test('no picture: no page, no link, a dark one alone, a file that is missing, empty, too large, of another kind or not of the page', (t) => {
  const root = folder(t, { 'note.txt': 'x', 'thumb.gif': 'GIF89a', 'empty.png': '', 'big.png': Buffer.alloc(PAGE_THUMBNAIL_MAX_BYTES + 1), 'dir.png/in.png': 'x', '_agent/x.png': 'x', '.hidden/x.png': 'x', '../outside.png': 'x', 'ok.png': 'ok' });
  assert.equal(pagePictureIn(root), null);
  const page = (html: string) => (writeFileSync(join(root, 'index.html'), html), pagePictureIn(root));
  assert.equal(page('<title>P</title>'), null);
  assert.equal(page(link('ok.png', dark)), null);
  for (const href of ['missing.png', 'empty.png', 'big.png', 'thumb.gif', 'dir.png', '_agent/x.png', '.hidden/x.png', '../outside.png', '%2e%2e/outside.png', 'https://example.com/ok.png', '%zz.png']) assert.equal(page(link(href)), null, href);
  assert.ok(page(link('ok.png')));
});

test('a symbolic link is no picture: neither the file, nor a folder on its way, nor index.html', { skip: process.platform === 'win32' && 'symbolic links need a privilege there' }, (t) => {
  const root = folder(t, { 'index.html': link('thumb.png'), '../secret/thumb.png': 'secret', '../secret/index.html': link('ok.png'), 'ok.png': 'ok' });
  symlinkSync(join(root, '../secret/thumb.png'), join(root, 'thumb.png'));
  symlinkSync(join(root, '../secret'), join(root, 'img'));
  assert.equal(pagePictureIn(root), null);
  writeFileSync(join(root, 'index.html'), link('img/thumb.png'));
  assert.equal(pagePictureIn(root), null);
  rmSync(join(root, 'index.html'));
  symlinkSync(join(root, '../secret/index.html'), join(root, 'index.html'));
  assert.equal(pagePictureIn(root), null);
});
