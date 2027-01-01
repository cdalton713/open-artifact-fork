/** What a send asks of a page's folder (`send/page.ts`): whether it has an article part, and a picture that is a file there. */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isOwnSendPicture } from '@openartifactsai/protocol';
import { folderPicture, hasArticlePart } from '../src/send/page.ts';

test('a page has an article part when its source marks exactly one element', () => {
  const root = tempDir('send-page-');
  assert.equal(hasArticlePart(root), false);
  for (const [html, has] of [['<main data-oa-article></main>', true], ['<main></main>', false], ['<p data-oa-article></p><p data-oa-article></p>', false]] as const) {
    writeFileSync(join(root, 'index.html'), html);
    assert.equal(hasArticlePart(root), has, html);
  }
});

test('file/<path> is a file of the folder’s content, and never leaves it', (t) => {
  const root = realpathSync(tempDir('send-page-'));
  const outside = tempDir('send-page-outside-');
  writeFileSync(join(outside, 'x.png'), 'x');
  for (const folder of ['img', '_agent', 'db', 'img/.hidden']) mkdirSync(join(root, folder));
  for (const file of ['img/封 面.png', '_agent/x.png', 'db/x.png', 'img/.hidden/x.png', '.x.png']) writeFileSync(join(root, file), 'x');
  assert.equal(folderPicture(root, 'img/封 面.png'), join(root, 'img', '封 面.png'));
  for (const path of ['img', 'img/none.png', '../x.png', 'img/../../x.png', '/etc/hosts', '_agent/x.png', 'db/x.png', 'img/.hidden/x.png', '.x.png', '']) {
    assert.throws(() => folderPicture(root, path), { code: 'invalid_request' }, path);
  }
  try {
    symlinkSync(outside, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return t.diagnostic('no links here');
  }
  assert.throws(() => folderPicture(root, 'link/x.png'), { code: 'invalid_request' });
});

test('an artifact’s own pictures are named apart from a file of this computer', () => {
  for (const ref of [`blob/${'a'.repeat(32)}`, `/_blob/${'a'.repeat(32)}`, 'file/img/a.png']) assert.equal(isOwnSendPicture(ref), true, ref);
  for (const ref of [`upload/${'a'.repeat(32)}`, '/tmp/file/a.png', 'C:\\file\\a.png', 'file/', 'a.png']) assert.equal(isOwnSendPicture(ref), false, ref);
});
