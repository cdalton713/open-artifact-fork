/** Artifacts kept in an object store, with copies on this disk of the ones in use (`artifact-folders.ts`). */
import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { keptFolders, localFolders, makeFolder, type KeptFolders, type KeptFoldersOptions } from '../src/node/artifact-folders.ts';
import { openBlobStore } from '../src/node/azure-blob.ts';
import { startBlobServer, type BlobServer } from './blob-server.ts';

const ID = 'art_0123456789ab';
const OTHER = 'art_ba9876543210';

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`${what}: not within ${ms} ms`);
    await sleep(10);
  }
}

/** Puts a file in another's place. Windows refuses while either is open, as it is when a save reads it: again, then. */
async function replace(from: string, to: string): Promise<void> {
  for (let left = 200; ; left--) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (process.platform !== 'win32' || left === 0 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await sleep(5);
    }
  }
}

describe('artifacts kept in an object store', () => {
  let dir: string;
  let server: BlobServer;
  let lines: string[];
  const running: KeptFolders[] = [];
  let hosts = 0;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-folders-'));
  });
  // Windows lets go of a deleted file a little later than it says.
  after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  beforeEach(async () => {
    server = await startBlobServer();
    lines = [];
  });
  afterEach(async () => {
    server.fault = null;
    await Promise.all(running.splice(0).map((folders) => folders.stop()));
    await server.stop();
  });

  /** A host's folders, on a disk of its own unless one is named. The rounds are long unless a test needs them. */
  const host = (options: Partial<KeptFoldersOptions> = {}): KeptFolders & { dataDir: string } => {
    const dataDir = options.dataDir ?? join(dir, `host-${hosts++}`);
    const folders = keptFolders({ dataDir, store: openBlobStore(server.settings, { pauseMs: 1 }), log: (line) => lines.push(line), times: { settleMs: 20, lookMs: 60_000 }, ...options });
    running.push(folders);
    return Object.assign(folders, { dataDir });
  };
  const write = async (root: string, files: Record<string, string>): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), content);
    }
  };
  const read = (folders: KeptFolders, path: string, id = ID): Promise<string> => readFile(join(folders.rootOf(id), path), 'utf8');
  const make = (folders: KeptFolders, files: Record<string, string>, id = ID): Promise<void> => makeFolder(folders, id, (root) => write(root, files));
  const index = (id = ID): { save: string; files: Record<string, { sha256: string; size: number; mtime: number }>; dirs: string[] } => JSON.parse(server.text(`artifacts/${id}/index.json`)!);
  const blobsOf = (id = ID): string[] => server.names(`artifacts/${id}/files/`);

  it('a new artifact is safe when it is answered for, and opens on another computer as it was', async () => {
    const one = host();
    assert.equal(await one.ready(ID), false);
    const time = new Date('2026-01-02T03:04:05.678Z');
    await makeFolder(one, ID, async (root) => {
      await write(root, { 'project/index.html': '<p>Hi</p>', 'project/ü.txt': 'same', 'db/b.json': 'same' });
      await mkdir(join(root, 'history', 'empty'), { recursive: true });
      await utimes(join(root, 'project/index.html'), time, time);
      if (process.platform !== 'win32') await symlink('/etc/hosts', join(root, 'link'));
    });
    assert.deepEqual(Object.keys(index().files).sort(), ['db/b.json', 'project/index.html', 'project/ü.txt'], 'no link');
    assert.equal(blobsOf().length, 2, 'the same contents are kept once');

    const two = host();
    assert.equal(await two.ready(ID), true);
    assert.equal(await read(two, 'project/index.html'), '<p>Hi</p>');
    assert.equal(await read(two, 'project/ü.txt'), 'same');
    assert.equal((await stat(join(two.rootOf(ID), 'project/index.html'))).mtimeMs, time.getTime());
    assert.ok((await stat(join(two.rootOf(ID), 'history/empty'))).isDirectory());
    assert.deepEqual((await readdir(two.rootOf(ID))).sort(), ['db', 'history', 'project']);
  });

  it('a hint has what changed saved soon, and what is gone deleted', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a', 'b.txt': 'b' });
    const before = index().save;
    await writeFile(join(folders.rootOf(ID), 'a.txt'), 'A');
    await rm(join(folders.rootOf(ID), 'b.txt'));
    folders.changed(ID);
    await until('it is saved', () => index().save !== before);
    assert.deepEqual(Object.keys(index().files), ['a.txt']);
    await until('the old contents go', () => blobsOf().length === 1);
    assert.equal(server.text(blobsOf()[0]!), 'A');
  });

  it('what nobody hinted at is found while the artifact is in use', async () => {
    const folders = host({ times: { settleMs: 20, lookMs: 30 } });
    await make(folders, { 'log.jsonl': '1\n' });
    await appendFile(join(folders.rootOf(ID), 'log.jsonl'), '2\n');
    await until('it is saved', () => index().files['log.jsonl']!.size === 4);
  });

  it('a save with nothing new sends nothing', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a' });
    server.seen.length = 0;
    await folders.saved(ID);
    assert.deepEqual(server.seen, []);
  });

  it('a folder lost from this disk is fetched again, never taken for an emptied one', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a' });
    await rm(folders.rootOf(ID), { recursive: true });
    await folders.saved(ID);
    assert.deepEqual(Object.keys(index().files), ['a.txt']);
    assert.equal(await folders.ready(ID), true);
    assert.equal(await read(folders, 'a.txt'), 'a');
  });

  it('a copy nobody uses goes; one that is open, held or just asked for stays', async () => {
    const folders = host({ times: { settleMs: 20, lookMs: 40, keepMs: 250 } });
    let open: string[] = [ID];
    folders.watchOpen(async () => open);
    await make(folders, { 'a.txt': 'a' });
    await make(folders, { 'b.txt': 'b' }, OTHER);
    const release = folders.hold(OTHER);
    await writeFile(join(folders.rootOf(OTHER), 'b.txt'), 'B');
    await sleep(350);
    assert.ok(existsSync(folders.rootOf(ID)), 'open');
    assert.ok(existsSync(folders.rootOf(OTHER)), 'held');
    release();
    await until('the released one goes', () => !existsSync(folders.rootOf(OTHER)));
    assert.equal(index(OTHER).files['b.txt']!.size, 1);
    assert.equal(server.text(`artifacts/${OTHER}/files/${index(OTHER).files['b.txt']!.sha256}`), 'B', 'it was saved first');
    open = [];
    await until('the closed one goes', () => !existsSync(folders.rootOf(ID)));
    assert.equal(await folders.ready(OTHER), true);
    assert.equal(await read(folders, 'b.txt', OTHER), 'B');
  });

  it('with too much on this disk the copies used longest ago go first', async () => {
    const folders = host({ maxBytes: 150, times: { settleMs: 20, lookMs: 30, keepMs: 200 } });
    // Open: only what the other has to give up can make room.
    folders.watchOpen(async () => [ID]);
    await make(folders, { 'a.txt': 'a'.repeat(100) });
    await make(folders, { 'b.txt': 'b'.repeat(100) }, OTHER);
    await until('the idle one goes', () => !existsSync(folders.rootOf(OTHER)));
    assert.ok(existsSync(folders.rootOf(ID)));
  });

  it('asks at the same time fetch once', async () => {
    await make(host(), { 'a.txt': 'a', 'b.txt': 'b' });
    const two = host();
    server.seen.length = 0;
    assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => two.ready(ID))), Array(20).fill(true));
    assert.equal(server.seen.length, 3, 'the index and two files');
  });

  it('lists an artifact that is not here without fetching it', async () => {
    const one = host();
    await make(one, { 'a.txt': 'abc' });
    assert.equal(await one.listing(ID), null, 'here: the folder says');
    const two = host();
    server.seen.length = 0;
    const listed = await two.listing(ID);
    assert.deepEqual([...listed!.entries()], [['a.txt', { sha256: index().files['a.txt']!.sha256, size: 3 }]]);
    assert.equal(server.seen.length, 1);
    assert.equal(existsSync(two.rootOf(ID)), false);
    assert.equal(await two.listing(OTHER), null);
  });

  it('deleted for good: here and in the store', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a' });
    await make(folders, { 'b.txt': 'b' }, OTHER);
    await folders.remove(ID);
    assert.deepEqual(server.names(`artifacts/${ID}/`), []);
    assert.equal(existsSync(folders.rootOf(ID)), false);
    assert.equal(await folders.ready(ID), false);
    assert.equal(server.names(`artifacts/${OTHER}/`).length, 2);
  });

  it('while the store does not answer: work goes on here, what must be safe is refused, and it is saved once it is back', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a' });
    server.fault = () => 503;
    await writeFile(join(folders.rootOf(ID), 'a.txt'), 'A');
    await assert.rejects(folders.saved(ID), (error: { code?: string; status?: number }) => error.code === 'unavailable' && error.status === 503);
    assert.equal(await folders.ready(ID), true, 'what is here stays usable');
    await assert.rejects(folders.ready(OTHER), { code: 'unavailable' });
    await assert.rejects(make(folders, { 'b.txt': 'b' }, OTHER), { code: 'unavailable' });
    assert.equal(existsSync(folders.rootOf(OTHER)), false, 'an artifact that could not be kept is not left behind');
    server.fault = null;
    await until('it is saved by itself', () => server.blobs.has(`artifacts/${ID}/files/${index().files['a.txt']!.sha256}`) && server.text(`artifacts/${ID}/files/${index().files['a.txt']!.sha256}`) === 'A');
    assert.equal(lines.filter((line) => /is not saved/.test(line)).length, 1, 'said once');
    await until('and that it works again', () => lines.some((line) => /saved .* again/.test(line)));
  });

  it('a store that was away for a moment does not slow down the saves after it', async () => {
    const folders = host({ store: openBlobStore(server.settings, { pauseMs: 300 }) });
    await make(folders, { 'a.txt': 'a' });
    const change = async (text: string): Promise<void> => {
      await writeFile(join(folders.rootOf(ID), 'a.txt'), text);
      folders.changed(ID);
    };
    // Away for as long as a save tries by itself: that one takes a second or two, and gets through.
    let left = 3;
    server.fault = () => (left-- > 0 ? 503 : undefined);
    await change('meanwhile');
    await until('it is saved', () => index().files['a.txt']!.size === 9);
    const from = Date.now();
    await change('and then this');
    await until('the next one is saved', () => index().files['a.txt']!.size === 13);
    assert.ok(Date.now() - from < 1_500, `after ${Date.now() - from} ms`);
  });

  it('nor does the save that catches up after it', async () => {
    const folders = host();
    await make(folders, { 'a.txt': 'a' });
    const change = async (text: string): Promise<void> => {
      await writeFile(join(folders.rootOf(ID), 'a.txt'), text);
      folders.changed(ID);
    };
    server.fault = () => 503;
    await change('meanwhile');
    await until('it is noticed', () => lines.some((line) => /is not saved/.test(line)));
    // All that was held back goes now, which takes its time.
    server.fault = ({ method, name }) => (method === 'PUT' && name.endsWith('index.json') ? sleep(600).then(() => undefined) : undefined);
    await until('it is saved', () => index().files['a.txt']!.size === 9);
    server.fault = null;
    const from = Date.now();
    await change('and then this');
    await until('the next one is saved', () => index().files['a.txt']!.size === 13);
    assert.ok(Date.now() - from < 1_500, `after ${Date.now() - from} ms`);
  });

  it('a save whose answer was lost is known as its own', async () => {
    const folders = host({ onTakenOver: () => assert.fail('it was this host itself') });
    await make(folders, { 'a.txt': 'a' });
    let once = true;
    server.fault = ({ method, name }) => (method === 'PUT' && name.endsWith('index.json') && once ? ((once = false), 'lost') : undefined);
    await writeFile(join(folders.rootOf(ID), 'a.txt'), 'A');
    await folders.saved(ID);
    await writeFile(join(folders.rootOf(ID), 'a.txt'), 'AA');
    await folders.saved(ID);
    assert.equal(index().files['a.txt']!.size, 2);
  });

  it('a save that got through while its answer, and then the store, was gone: still its own, and what came after is kept', async () => {
    const folders = host({ onTakenOver: () => assert.fail('it was this host itself') });
    await make(folders, { 'a.txt': 'a' });
    const file = join(folders.rootOf(ID), 'a.txt');
    /** The index is written, its answer is lost, and nothing answers any more. */
    const loseAnswer = async (text: string): Promise<void> => {
      let away = false;
      server.fault = ({ method, name }) => (away ? 503 : method === 'PUT' && name.endsWith('index.json') ? ((away = true), 'lost') : undefined);
      await writeFile(file, text);
      await assert.rejects(folders.saved(ID), { code: 'unavailable' });
      server.fault = null;
      assert.equal(index().files['a.txt']!.size, text.length, 'it got through');
    };
    await loseAnswer('two');
    await writeFile(file, 'three');
    await folders.saved(ID);
    assert.equal(index().files['a.txt']!.size, 5);
    // Changed back to what the host last knew to be kept: the store has something else.
    await loseAnswer('fourth');
    await writeFile(file, 'three');
    await folders.saved(ID);
    assert.equal(server.text(`artifacts/${ID}/files/${index().files['a.txt']!.sha256}`), 'three');
    // The same with the host gone before it could find out.
    await loseAnswer('seventh');
    await writeFile(file, 'the eighth');
    running.splice(running.indexOf(folders), 1);
    const next = host({ dataDir: folders.dataDir });
    await next.ready(ID);
    assert.equal(await read(next, 'a.txt'), 'the eighth');
    await until('it is saved', () => index().files['a.txt']!.size === 10);
    assert.equal(existsSync(join(folders.dataDir, 'set-aside')), false);
  });

  it('a new artifact that was refused leaves nothing in the store, so that it can be made again', async () => {
    const folders = host();
    let away = false;
    server.fault = ({ method, name }) => (away ? 503 : method === 'PUT' && name.endsWith('index.json') ? ((away = true), 'lost') : undefined);
    await assert.rejects(make(folders, { 'a.txt': 'a' }), { code: 'unavailable' });
    assert.ok(server.blobs.has(`artifacts/${ID}/index.json`), 'it got through');
    server.fault = null;
    await makeFolder(folders, ID, async (root) => {
      assert.equal(existsSync(root), false, 'its id is free');
      await write(root, { 'b.txt': 'b' });
    });
    assert.deepEqual(Object.keys(index().files), ['b.txt']);
  });

  it('what a host left that ended before it listed an artifact makes room for it, and is set aside', async () => {
    await make(host(), { 'a.txt': 'left' });
    const listed = new Set<string>();
    const orphan = async (): Promise<boolean> => !listed.has(ID);
    const exists = Object.assign(new Error('taken'), { code: 'exists' });
    const publish = (folders: KeptFolders, text: string): Promise<void> =>
      makeFolder(
        folders,
        ID,
        async (root) => {
          if (existsSync(root)) throw exists;
          await write(root, { 'b.txt': text });
        },
        orphan,
      );
    const next = host();
    await publish(next, 'new');
    assert.deepEqual(Object.keys(index().files), ['b.txt']);
    const [aside] = await readdir(join(next.dataDir, 'set-aside'));
    assert.equal(await readFile(join(next.dataDir, 'set-aside', aside!, 'a.txt'), 'utf8'), 'left');
    // This host made it, and has yet to list it: a second one with its id is refused.
    await assert.rejects(publish(next, 'second'), exists);
    // Another host asks the catalog, which has it now.
    listed.add(ID);
    await assert.rejects(publish(host(), 'third'), exists);
    assert.equal(server.text(`artifacts/${ID}/files/${index().files['b.txt']!.sha256}`), 'new');
  });

  it('an artifact opened while a start takes up what is on the disk arrives whole', async () => {
    const files = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`${i}.txt`, `file ${i}`]));
    await make(host(), files);
    const next = host();
    await mkdir(join(next.dataDir, 'artifacts-passing', 'an-earlier-run'), { recursive: true });
    let fetched = 0;
    let goOn = (): void => undefined;
    const held = new Promise<undefined>((go) => (goOn = () => go(undefined)));
    server.fault = ({ method, name }) => (method === 'GET' && name.includes('/files/') && ++fetched > 8 ? held : undefined);
    const opened = next.ready(ID);
    await until('some of it is here', () => fetched > 8);
    await next.recover();
    assert.equal((await readdir(join(next.dataDir, 'artifacts-passing'))).length, 1, 'only what the earlier run left is gone');
    goOn();
    assert.equal(await opened, true);
    assert.equal((await readdir(next.rootOf(ID))).length, 24);
    await next.saved(ID);
    assert.equal(Object.keys(index().files).length, 24);
  });

  it('a file being written is left out, and one that only looks like it is kept, however new it is', async () => {
    const folders = host();
    await makeFolder(folders, ID, async (root) => {
      await write(root, { 'project/data.tmp': 'mine', 'project/report.2026.tmp': 'mine too', 'db/b.json.0123abcd.tmp': 'half', '.tmp-1a': 'half' });
      setTimeout(() => void Promise.all([rm(join(root, 'db/b.json.0123abcd.tmp')), rename(join(root, '.tmp-1a'), join(root, 'whole.txt'))]), 30);
    });
    assert.deepEqual(Object.keys(index().files).sort(), ['project/data.tmp', 'project/report.2026.tmp']);
    // Written over: it is never out of the store.
    await writeFile(join(folders.rootOf(ID), 'project/report.2026.tmp'), 'again');
    await folders.saved(ID);
    assert.equal(index().files['project/report.2026.tmp']!.size, 5);
    assert.ok('whole.txt' in index().files);
  });

  it('a host that was replaced writes nothing over the next one\'s work, and is told', async () => {
    let told: Error | undefined;
    const old = host({ onTakenOver: (error) => (told = error) });
    await make(old, { 'a.txt': 'a' });
    const next = host();
    await next.ready(ID);
    await writeFile(join(next.rootOf(ID), 'a.txt'), 'next');
    await next.saved(ID);
    await writeFile(join(old.rootOf(ID), 'a.txt'), 'old');
    await assert.rejects(old.saved(ID));
    assert.match(told!.message, /by another host/);
    assert.equal(server.text(`artifacts/${ID}/files/${index().files['a.txt']!.sha256}`), 'next');
    // It ends then: a program in this place would be gone.
    running.splice(running.indexOf(old), 1);
  });

  it('no index is written without the right to', async () => {
    const lease = { confirm: async () => Promise.reject(new Error('no longer the active one')) };
    const folders = host({ lease });
    await assert.rejects(make(folders, { 'a.txt': 'a' }));
    assert.equal(server.blobs.has(`artifacts/${ID}/index.json`), false);
    running.splice(running.indexOf(folders), 1);
  });

  it('stopping saves what was not saved yet', async () => {
    const folders = host({ times: { settleMs: 60_000, lookMs: 60_000 } });
    await make(folders, { 'a.txt': 'a' });
    await writeFile(join(folders.rootOf(ID), 'a.txt'), 'A!');
    folders.changed(ID);
    await folders.stop();
    assert.equal(index().files['a.txt']!.size, 2);
  });

  describe('a disk that outlived its host', () => {
    /** A host that ends without a word: it saves nothing more. */
    const crash = (folders: KeptFolders): void => void running.splice(running.indexOf(folders), 1);
    const still = { settleMs: 60_000, lookMs: 60_000 };

    it('changes that were never saved are saved by the next one', async () => {
      const one = host({ times: still });
      await make(one, { 'a.txt': 'a' });
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'late');
      crash(one);
      const two = host({ dataDir: one.dataDir });
      await two.recover();
      await until('it is saved', () => index().files['a.txt']!.size === 4);
      assert.equal(existsSync(join(one.dataDir, 'set-aside')), false);
    });

    it('a crash between the index and the note of it is still its own save', async () => {
      const one = host({ times: still });
      await make(one, { 'a.txt': 'a' });
      const record = join(one.dataDir, 'artifact-copies', `${ID}.json`);
      const before = JSON.parse(await readFile(record, 'utf8')) as { saved: string };
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'later');
      await one.saved(ID);
      const last = index().save;
      // As it was noted just before the index was sent; and then one more change.
      await writeFile(record, JSON.stringify({ ...before, tried: [last] }));
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'latest');
      crash(one);
      const two = host({ dataDir: one.dataDir });
      assert.equal(await two.ready(ID), true);
      assert.equal(await read(two, 'a.txt'), 'latest');
      await until('it is saved', () => index().files['a.txt']!.size === 6);
    });

    it('an artifact that moved on meanwhile is fetched; changes of this disk\'s own are set aside, not lost', async () => {
      const one = host({ times: still });
      await make(one, { 'a.txt': 'a' });
      await make(one, { 'b.txt': 'b' }, OTHER);
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'mine');
      crash(one);
      const two = host();
      for (const [id, name] of [[ID, 'a.txt'], [OTHER, 'b.txt']] as const) {
        await two.ready(id);
        await writeFile(join(two.rootOf(id), name), 'theirs');
        await two.saved(id);
      }
      const three = host({ dataDir: one.dataDir });
      assert.equal(await three.ready(ID), true);
      assert.equal(await read(three, 'a.txt'), 'theirs');
      assert.equal(await three.ready(OTHER), true);
      assert.equal(await read(three, 'b.txt', OTHER), 'theirs');
      const aside = await readdir(join(one.dataDir, 'set-aside'));
      assert.equal(aside.length, 1, 'only the one with changes');
      assert.equal(await readFile(join(one.dataDir, 'set-aside', aside[0]!, 'a.txt'), 'utf8'), 'mine');
      assert.ok(lines.some((line) => line.includes(aside[0]!)), 'and the log says where');
    });

    it('changes it was not allowed to save any more are set aside too', async () => {
      let active = true;
      const one = host({ times: still, lease: { confirm: async () => (active ? undefined : Promise.reject(new Error('no longer the active one'))) } });
      await make(one, { 'a.txt': 'a' });
      active = false;
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'mine');
      await assert.rejects(one.saved(ID));
      crash(one);
      const two = host();
      await two.ready(ID);
      await writeFile(join(two.rootOf(ID), 'a.txt'), 'theirs');
      await two.saved(ID);
      const three = host({ dataDir: one.dataDir });
      await three.ready(ID);
      assert.equal(await read(three, 'a.txt'), 'theirs');
      const [aside] = await readdir(join(one.dataDir, 'set-aside'));
      assert.equal(await readFile(join(one.dataDir, 'set-aside', aside!, 'a.txt'), 'utf8'), 'mine');
    });

    it('an artifact whose first save did not get through is saved later, by this host or the next', async () => {
      for (const again of [false, true]) {
        const id = again ? OTHER : ID;
        const dataDir = join(dir, `first-save-${again}`);
        await makeFolder(localFolders(dataDir), id, (root) => write(root, { 'a.txt': 'the only copy' }));
        const one = host({ dataDir, times: still });
        server.fault = ({ method, name }) => (method === 'PUT' && name.endsWith('index.json') ? 503 : undefined);
        await one.recover();
        assert.equal(await read(one, 'a.txt', id), 'the only copy');
        assert.ok(!lines.some((line) => /on this disk are in the store/.test(line)), 'and it is not said to be there');
        server.fault = null;
        if (again) crash(one);
        const then = again ? host({ dataDir }) : one;
        assert.equal(await then.ready(id), true);
        assert.equal(await read(then, 'a.txt', id), 'the only copy');
        assert.deepEqual(Object.keys(index(id).files), ['a.txt']);
      }
    });

    it('with another store, what the disk has goes there', async () => {
      const one = host();
      await make(one, { 'a.txt': 'a' });
      crash(one);
      const elsewhere = { ...server.settings, prefix: 'elsewhere/' };
      const two = host({ dataDir: one.dataDir, store: openBlobStore(elsewhere, { pauseMs: 1 }) });
      await two.recover();
      assert.equal(await read(two, 'a.txt'), 'a');
      assert.ok(server.blobs.has(`elsewhere/artifacts/${ID}/index.json`));
    });

    it('a copy that could not be set aside stays where it is', async () => {
      const one = host();
      await make(one, { 'a.txt': 'the only copy' });
      crash(one);
      await host().remove(ID);
      const blocked = join(one.dataDir, 'set-aside');
      await writeFile(blocked, 'not a folder');
      const two = host({ dataDir: one.dataDir });
      await two.recover();
      crash(two);
      await rm(blocked);
      await host({ dataDir: one.dataDir }).recover();
      const [aside] = await readdir(blocked);
      assert.equal(await readFile(join(blocked, aside!, 'a.txt'), 'utf8'), 'the only copy');
    });

    it('a save that arrives after the next host looked is still this disk\'s own', async () => {
      const one = host({ times: still });
      await make(one, { 'a.txt': 'a' });
      const first = { ...server.blobs.get(`artifacts/${ID}/index.json`)! };
      await writeFile(join(one.rootOf(ID), 'a.txt'), 'second');
      await one.saved(ID);
      const second = { ...server.blobs.get(`artifacts/${ID}/index.json`)! };
      const record = join(one.dataDir, 'artifact-copies', `${ID}.json`);
      // The host ended while its second save was on its way, and that arrives when the next one has read the first.
      server.blobs.set(`artifacts/${ID}/index.json`, first);
      await writeFile(record, JSON.stringify({ ...JSON.parse(await readFile(record, 'utf8')), saved: JSON.parse(first.bytes.toString()).save, tried: [JSON.parse(second.bytes.toString()).save] }));
      crash(one);
      const two = host({ dataDir: one.dataDir, times: still, onTakenOver: () => assert.fail('it was this disk itself') });
      await two.ready(ID);
      server.blobs.set(`artifacts/${ID}/index.json`, second);
      await writeFile(join(two.rootOf(ID), 'a.txt'), 'the third');
      await two.saved(ID);
      assert.equal(index().files['a.txt']!.size, 9);
    });

    it('one deleted from the store is not brought back; the copy is set aside', async () => {
      const one = host();
      await make(one, { 'a.txt': 'a' });
      crash(one);
      await host().remove(ID);
      const two = host({ dataDir: one.dataDir });
      await two.recover();
      assert.equal(await two.ready(ID), false);
      assert.deepEqual(server.names(), []);
      assert.equal(existsSync(two.rootOf(ID)), false);
      assert.equal((await readdir(join(one.dataDir, 'set-aside'))).length, 1);
      assert.ok(lines.some((line) => /is gone from/.test(line)) && lines.some((line) => /1 were set aside/.test(line)));
    });

    it('a site that kept its artifacts in the data folder takes them along', async () => {
      const dataDir = join(dir, 'before');
      const plain = localFolders(dataDir);
      await makeFolder(plain, ID, (root) => write(root, { 'a.txt': 'a' }));
      await makeFolder(plain, OTHER, (root) => write(root, { 'b.txt': 'b' }));
      await mkdir(join(dataDir, 'artifacts', 'not-an-artifact'));
      await host({ dataDir }).recover();
      assert.deepEqual(server.names().filter((name) => name.endsWith('index.json')), [`artifacts/${ID}/index.json`, `artifacts/${OTHER}/index.json`]);
      assert.equal(await read(host(), 'a.txt').catch(() => 'not here yet'), 'not here yet');
      const other = host();
      await other.ready(OTHER);
      assert.equal(await read(other, 'b.txt', OTHER), 'b');
    });
  });

  it('refuses an index that names a file outside the folder, and contents that are not what they were', async () => {
    await make(host(), { 'a.txt': 'a' });
    const good = server.blobs.get(`artifacts/${ID}/index.json`)!;
    const parsed = index();
    server.blobs.set(`artifacts/${ID}/index.json`, { ...good, bytes: Buffer.from(JSON.stringify({ ...parsed, files: { '../../evil': parsed.files['a.txt'] } })) });
    await assert.rejects(host().ready(ID), { code: 'unavailable' });
    assert.ok(lines.some((line) => /names a file that cannot be/.test(line)));
    server.blobs.set(`artifacts/${ID}/index.json`, good);
    const blob = blobsOf()[0]!;
    server.blobs.set(blob, { bytes: Buffer.from('b'), etag: '"x"' });
    const folders = host();
    await assert.rejects(folders.ready(ID), { code: 'unavailable' });
    assert.equal(existsSync(folders.rootOf(ID)), false, 'nothing half-made is left');
    server.blobs.delete(blob);
    await assert.rejects(folders.ready(ID), { code: 'unavailable' });
    assert.ok(lines.some((line) => /is missing in/.test(line)));
  });

  it('a file that grows while it is read is kept with the size of what was read', async () => {
    const folders = host({ times: { settleMs: 60_000, lookMs: 60_000 } });
    await make(folders, { 'log.txt': 'x' });
    const file = join(folders.rootOf(ID), 'log.txt');
    for (let i = 1; i <= 12; i++) {
      await writeFile(file, Buffer.alloc(4 * 1024 * 1024, i));
      const saved = folders.saved(ID);
      // Somewhere between the look at its size and the end of the reading.
      await sleep(i / 4);
      await appendFile(file, 'more');
      await saved;
      const { size, sha256 } = index().files['log.txt']!;
      assert.equal(size, server.blobs.get(`artifacts/${ID}/files/${sha256}`)!.bytes.byteLength, `round ${i}`);
    }
  });

  it('files that change and move while they are saved end up as they are', async () => {
    const folders = host({ times: { settleMs: 5, lookMs: 10 } });
    await make(folders, { 'n.txt': '0' });
    const root = folders.rootOf(ID);
    for (let i = 1; i <= 60; i++) {
      await writeFile(join(root, `f${i % 7}.tmp`), String(i).repeat(1 + (i % 5)));
      await replace(join(root, `f${i % 7}.tmp`), join(root, `f${i % 7}.txt`));
      if (i % 9 === 0) await rm(join(root, `f${(i + 3) % 7}.txt`), { force: true, maxRetries: 10, retryDelay: 10 });
      folders.changed(ID);
      await sleep(2);
    }
    await folders.saved(ID);
    const two = host();
    await two.ready(ID);
    const names = (await readdir(root)).sort();
    assert.deepEqual((await readdir(two.rootOf(ID))).sort(), names);
    for (const name of names) assert.equal(await read(two, name), await readFile(join(root, name), 'utf8'), name);
    assert.equal(blobsOf().length, new Set(Object.values(index().files).map((file) => file.sha256)).size, 'and nothing else is kept');
  });
});

// On Windows a folder someone else has in hand can refuse even to be looked at, for a moment.
describe('an artifact folder that refuses to be looked at', () => {
  it('is not taken for one that is gone', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'open-artifacts-folders-refused-'));
    const real = fs.promises.stat as (...args: unknown[]) => Promise<unknown>;
    const refuse = (times: number): void => {
      let left = times;
      mock.method(fs.promises, 'stat', async (...args: unknown[]) => {
        if (left-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, stat'), { code: 'EPERM' });
        return real(...args);
      });
      syncBuiltinESMExports();
    };
    try {
      const folders = localFolders(dataDir);
      assert.equal(await folders.ready(ID), false);
      await mkdir(folders.rootOf(ID), { recursive: true });
      refuse(1);
      assert.equal(await folders.ready(ID), true);
      refuse(Infinity);
      await assert.rejects(folders.ready(ID), { code: 'EPERM' });
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
      await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
