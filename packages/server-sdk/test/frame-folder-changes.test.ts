/**
 * Files written in a page's folder by another program reach its open pages also when `fs.watch` says nothing of them
 * (`frame/folder-changes.ts`): a comment, a document and a file of the page, written as the page opens and later. Here
 * `fs.watch` is there and never calls back, as it does for a write made before the system has set it up.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs, { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

const realWatch = fs.watch;
fs.watch = (() => Object.assign(new EventEmitter(), { close() {} })) as never;
syncBuiltinESMExports();
const { FolderChanges } = await import('../src/frame/folder-changes.ts');
const { mountFrameSite } = await import('../src/frame/index.ts');
type Ctx = Parameters<typeof mountFrameSite>[1];

let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'open-artifacts-folder-changes-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
after(() => {
  fs.watch = realWatch;
  syncBuiltinESMExports();
});
const write = (rel: string, text: string): void => {
  mkdirSync(join(folder, rel, '..'), { recursive: true });
  writeFileSync(join(folder, rel), text);
};

describe('what changed in a folder since the last look', () => {
  it('tells what was made, changed, replaced and removed, once', () => {
    write('style.css', 'a');
    write('db/notes/one.json', '{}');
    write('gone.txt', 'x');
    const changes = new FolderChanges(folder);
    assert.deepEqual(changes.next(), []);
    write('style.css', 'ab');
    write('comments.json', '{}');
    write('db/notes/two.json', '{}');
    // Replaced by a file of the same size, as an atomic write does.
    write('.new', '[]');
    renameSync(join(folder, '.new'), join(folder, 'db/notes/one.json'));
    rmSync(join(folder, 'gone.txt'));
    assert.deepEqual(changes.next().sort(), ['comments.json', 'db/notes/one.json', 'db/notes/two.json', 'gone.txt', 'style.css']);
    assert.deepEqual(changes.next(), []);
  });

  it('leaves out what no page hears of, and what the watcher told already', () => {
    const changes = new FolderChanges(folder);
    for (const rel of ['.artifact.json', '_blobs/a', 'history/1/x', 'node_modules/a/b.js', 'comments.json.lock', 'db/.tmp', 'db/a.lock']) write(rel, 'x');
    assert.deepEqual(changes.next(), []);
    write('told.txt', 'x');
    changes.heard('told.txt');
    assert.deepEqual(changes.next(), []);
    rmSync(join(folder, 'told.txt'));
    changes.heard('told.txt');
    assert.deepEqual(changes.next(), []);
  });
});

describe('a page whose watcher says nothing', () => {
  const WRITTEN = { 'comments.json': '{"threads":[]}', 'db/notes/a.json': '{"a":1}', 'style.css': 'p{}' };

  /** Mounts the folder as a page, writes after `delay` ms, and gives what its core was told within `within` ms. */
  async function told(delay: number, within: number): Promise<string[]> {
    write('.artifact.json', JSON.stringify({ id: 'x', type: 'page', capabilities: { db: true } }));
    write('index.html', '<!doctype html><title>A</title><p>a');
    const site = await mountFrameSite(folder, { id: 'art_changes01', title: 'A', page: true, typeDir: folder, contentOrigin: 'http://art_changes01.frame.localhost:4999', local: () => true } as unknown as Ctx);
    const heard = new Set<string>();
    const note = site.noteChanges.bind(site);
    site.noteChanges = (paths) => {
      for (const path of paths) heard.add(path);
      note(paths);
    };
    try {
      if (delay) await new Promise((done) => setTimeout(done, delay));
      for (const [rel, text] of Object.entries(WRITTEN)) write(rel, text);
      const end = Date.now() + within;
      while (Date.now() < end && !Object.keys(WRITTEN).every((rel) => heard.has(rel))) await new Promise((done) => setTimeout(done, 50));
    } finally {
      site.close();
    }
    return Object.keys(WRITTEN).filter((rel) => heard.has(rel));
  }

  it('hears of what is written as it opens', async () => assert.deepEqual(await told(0, 5_000), Object.keys(WRITTEN)));
  it('hears of what is written later', async () => assert.deepEqual(await told(1_800, 10_000), Object.keys(WRITTEN)));
});
