/**
 * Automatic sync of an installed design system (#206): off unless its owner or an editor turns it on, it brings the
 * copy up to date when a page of the canvas opens and, while one is open, once the system stops changing. It pauses
 * rather than write over a copy someone changed, or copy half of an update.
 */

import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { SystemCopyStatus } from '@openartifactsai/runtime/capabilities';
import { API } from '@openartifactsai/runtime/http-api';
import { readAutoSync, turnOnAutoSync, writeAutoSync, type AutoSyncSetting } from '../src/auto-sync.ts';
import { compareSystem, folderFiles, readRecords, type FoundSource } from '../src/ds-sync.ts';
import { createTypeServer, TYPES, type TypeApiLike, type TypeServer } from '../src/index.ts';

const SYSTEM_URL = 'open-artifacts://artifact/art_system000001';
const OTHER_URL = 'open-artifacts://artifact/art_system000002';
const SETTINGS = join('_agent', 'design-systems.json');

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

/** Waits (at most 5 s) for `check` to hold. */
async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 5000; Date.now() < end; await wait(20)) if (await check()) return;
  assert.fail(`never: ${what}`);
}

describe('automatic sync of an installed design system', () => {
  let dir: string;
  let system: string;
  let server: TypeServer;
  let count = 0;
  let published = false;
  let opens = true;
  /** Run once, when the system's next answer is settled and before whoever asked has it. */
  let afterLook: (() => Promise<void>) | undefined;
  const secret = 'test-secret';
  const touched: Array<{ id: string; author: string; paths: string[]; title?: string }> = [];
  const pages: AbortController[] = [];

  const daemon = {
    artifact: async () => ({ read_only: false }),
    wake: async () => ({ status: 'queued', via: 'inbox' }),
    presence: async () => ({ presence: 'none', canSend: false, canSendSession: false, busy: false, agentName: 'Agent' }),
    async touch(id: string, change: { author: string; paths: string[]; title?: string }) {
      touched.push({ id, ...change });
      return {};
    },
    async systemSource(_id: string, source: string) {
      const answer =
        !opens || (source !== SYSTEM_URL && source !== OTHER_URL && source !== system)
          ? { found: false }
          : { found: true, url: source === OTHER_URL ? OTHER_URL : SYSTEM_URL, title: 'Acme', root: system, view_url: 'http://127.0.0.1:1/system', ...(published ? { published } : {}) };
      const then = afterLook;
      afterLook = undefined;
      await then?.();
      return answer;
    },
  } as unknown as TypeApiLike;

  const guest = (cookie = '', init: RequestInit = {}): RequestInit => ({ ...init, redirect: 'manual', headers: { 'x-test-guest': '1', ...(cookie ? { cookie } : {}), ...((init.headers as Record<string, string>) ?? {}) } });

  interface Canvas {
    id: string;
    root: string;
    page: string;
    copy(path?: string): Promise<string>;
    ask(action: string, init?: RequestInit): Promise<{ status: number; body: SystemCopyStatus }>;
    /** Opens its page (the event stream), as the owner or with a guest's cookie. */
    open(cookie?: string): Promise<void>;
    guest(role: 'viewer' | 'editor'): Promise<string>;
  }

  const serverOf = (systemSettleMs: number): TypeServer => createTypeServer({ assetsDir: join(dir, 'assets'), secret, idleMs: 0, viewerName: 'Ada', lanAddresses: () => [], isLocal: (req) => req.headers['x-test-guest'] === undefined, daemon, systemSettleMs });

  async function canvasOf(type: 'design' | 'slides' = 'design', artifact = SYSTEM_URL, on = server): Promise<Canvas> {
    const name = `Canvas ${++count}`;
    const root = join(dir, name);
    const content = join(root, 'project');
    await writeFiles(content, TYPES[type].scaffold(name, content));
    const index = join(content, type === 'design' ? 'canvas.json' : 'deck.json');
    const data = JSON.parse(await readFile(index, 'utf8'));
    data.designSystems = [{ title: 'Acme', namespace: 'acme', artifact, version: null, copiedAt: '2026-01-01T00:00:00Z' }];
    await writeFile(index, `${JSON.stringify(data, null, 2)}\n`);
    await writeFiles(content, { 'ds/acme/tokens.json': '{"color":"old"}', 'ds/acme/styles.css': '.a{}', 'ds/acme/README.md': 'Acme' });
    const { url: page, id } = await on.open({ root, type, title: name });
    return {
      id,
      root,
      page,
      copy: (path = 'tokens.json') => readFile(join(content, 'ds', 'acme', path), 'utf8'),
      async ask(action, init = {}) {
        const res = await fetch(new URL(API.systemCopy, page), { ...init, method: 'POST', headers: { 'content-type': 'application/json', ...((init.headers as Record<string, string>) ?? {}) }, body: JSON.stringify({ namespace: 'acme', action }) });
        return { status: res.status, body: (await res.json()) as SystemCopyStatus };
      },
      async open(cookie) {
        const stream = new AbortController();
        pages.push(stream);
        const res = await fetch(new URL(`${API.events}?client=c${++count}`, page), { ...(cookie ? guest(cookie) : {}), signal: stream.signal });
        assert.equal(res.status, 200);
        res.body!.pipeTo(new WritableStream()).catch(() => undefined);
      },
      async guest(role) {
        const share = await fetch(new URL('/__open-artifacts/share', page), { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ id, lan: true }) });
        const link = ((await share.json()) as { links: Record<string, { url: string }> }).links[role]!.url;
        const joined = await fetch(link, guest('', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Val' }));
        return joined.headers.get('set-cookie')!.split(';')[0]!;
      },
    };
  }

  const closePages = (): void => {
    for (const page of pages.splice(0)) page.abort();
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-auto-sync-'));
    const assets = join(dir, 'assets');
    for (const type of ['design', 'slides']) await writeFiles(join(assets, 'editors', type), { 'index.html': `<!doctype html><title>${type}</title>` });
    await writeFiles(assets, { 'support.js': '/* runtime */' });
    server = serverOf(60);
    await server.listen();
  });

  beforeEach(async () => {
    published = false;
    opens = true;
    afterLook = undefined;
    touched.length = 0;
    system = join(dir, `Acme ${++count}`);
    await writeFiles(system, { 'project/design-system.json': '{"v":1,"title":"Acme"}', 'project/tokens.json': '{"color":"new"}', 'project/styles.css': '.a{}', 'project/README.md': 'Acme' });
  });
  afterEach(closePages);

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('is off, and only who can edit the canvas and open the system turns it on', async () => {
    const canvas = await canvasOf();
    assert.deepEqual((await canvas.ask('status')).body.auto, { on: false, may: true });
    // Opening a page syncs nothing.
    await canvas.open();
    await wait(200);
    assert.equal(await canvas.copy(), '{"color":"old"}');
    // On this computer only its owner opens the system: a guest who edits is not offered it, nor let.
    for (const role of ['viewer', 'editor'] as const) {
      const cookie = await canvas.guest(role);
      assert.equal((await canvas.ask('status', guest(cookie))).body.auto, undefined);
      assert.equal((await canvas.ask('auto-on', guest(cookie))).status, 403);
    }
    assert.equal(existsSync(join(canvas.root, SETTINGS)), false);
    assert.equal(await canvas.copy(), '{"color":"old"}');
  });

  it('syncs when it is turned on, in the history as an automatic sync, and says so to everyone', async () => {
    const canvas = await canvasOf();
    const { status, body } = await canvas.ask('auto-on');
    assert.equal(status, 200);
    assert.deepEqual(body, { state: 'current', changed: 0, removed: 0, open: 'http://127.0.0.1:1/system', auto: { on: true, may: true, by: 'Ada' } });
    assert.equal(await canvas.copy(), '{"color":"new"}');
    const versions = ((await (await fetch(new URL(API.history, canvas.page))).json()) as { versions: Array<{ author: { kind: string; name: string } }> }).versions;
    assert.deepEqual(versions.map(({ author }) => [author.kind, author.name]), [['person', 'Automatic sync \u00b7 Ada'], ['system', '']], 'the copy as it was can be brought back');
    assert.deepEqual(touched.map(({ author, paths }) => ({ author, paths: [...paths].sort() })), [{ author: 'owner', paths: ['project/canvas.json', 'project/ds/acme/tokens.json'] }]);
    // A viewer sees that it is on, not whose it is.
    assert.deepEqual((await canvas.ask('status', guest(await canvas.guest('viewer')))).body.auto, { on: true, may: false });
  });

  it('brings only the canvas that has it on up to date, when anyone opens it', async () => {
    const [on, off] = [await canvasOf(), await canvasOf('slides')];
    await writeFiles(join(on.root, 'project', 'ds', 'acme'), { 'notes.txt': 'only here' });
    await on.ask('auto-on');
    await off.ask('sync');
    await writeFiles(system, { 'project/tokens.json': '{"color":"newer"}' });
    // Nobody has either open: nothing is copied.
    await wait(200);
    assert.equal(await on.copy(), '{"color":"new"}');
    await off.open();
    await on.open(await on.guest('viewer'));
    await until('the copy synced on open', async () => (await on.copy()) === '{"color":"newer"}');
    assert.equal(await off.copy(), '{"color":"new"}');
    assert.equal((await off.ask('status')).body.state, 'behind');
    assert.equal(await on.copy('notes.txt'), 'only here');
  });

  it('follows the system while a page is open, once it stops changing', async () => {
    const deck = await canvasOf('slides');
    await deck.open();
    await deck.ask('auto-on');
    await writeFiles(system, { 'project/tokens.json': '{"color":"live"}' });
    await until('the copy synced while open', async () => (await deck.copy()) === '{"color":"live"}');
    closePages();
    await wait(150);
    await writeFiles(system, { 'project/tokens.json': '{"color":"later"}' });
    await wait(250);
    assert.equal(await deck.copy(), '{"color":"live"}', 'nobody has it open');
  });

  it('stops when it is turned off, and leaves the copy as it is', async () => {
    const canvas = await canvasOf();
    await canvas.open();
    await canvas.ask('auto-on');
    assert.deepEqual((await canvas.ask('auto-off')).body.auto, { on: false, may: true });
    await writeFiles(system, { 'project/tokens.json': '{"color":"after"}' });
    await wait(250);
    assert.equal(await canvas.copy(), '{"color":"new"}');
    assert.equal((await canvas.ask('status')).body.state, 'behind');
  });

  it('pauses rather than write over a copy changed here, until it is synced or put back', async () => {
    const canvas = await canvasOf();
    await canvas.ask('auto-on');
    const file = join(canvas.root, 'project', 'ds', 'acme', 'tokens.json');
    await writeFile(file, '{"color":"mine"}');
    await writeFiles(system, { 'project/tokens.json': '{"color":"newer"}', 'project/README.md': 'Acme 2' });
    await canvas.open();
    await wait(250);
    assert.equal(await canvas.copy(), '{"color":"mine"}');
    assert.equal(await canvas.copy('README.md'), 'Acme', 'the update is not copied by halves');
    assert.deepEqual((await canvas.ask('status')).body.auto, { on: true, may: true, by: 'Ada', pause: 'edited' });
    // Put back: it goes on by itself.
    await writeFile(file, '{"color":"new"}');
    await until('synced after the change was undone', async () => (await canvas.copy()) === '{"color":"newer"}');
    // Synced over: that copy is what the next update is compared with.
    await writeFile(file, '{"color":"mine again"}');
    assert.equal((await canvas.ask('status')).body.auto?.pause, 'edited');
    const synced = (await canvas.ask('sync')).body;
    assert.deepEqual([synced.state, synced.auto?.pause], ['current', undefined]);
    await writeFiles(system, { 'project/tokens.json': '{"color":"newest"}' });
    await until('synced after a Sync', async () => (await canvas.copy()) === '{"color":"newest"}');
  });

  it('pauses when the update names files the copy does not have', async () => {
    const canvas = await canvasOf();
    await canvas.ask('auto-on');
    await writeFiles(system, { 'project/fonts/New.woff2': 'font', 'project/styles.css': '@font-face{font-family:New;src:url("./fonts/New.woff2")}', 'project/tokens.json': '{"color":"newer"}' });
    await canvas.open();
    await wait(250);
    assert.equal(await canvas.copy('styles.css'), '.a{}');
    assert.equal(await canvas.copy(), '{"color":"new"}');
    assert.equal((await canvas.ask('status')).body.auto?.pause, 'files');
    // Installed again, by an agent: the files are there, and it goes on.
    await writeFiles(join(canvas.root, 'project', 'ds', 'acme'), { 'fonts/New.woff2': 'font' });
    await until('synced once the file is there', async () => (await canvas.copy('styles.css')).includes('New.woff2') && (await canvas.copy()) === '{"color":"newer"}');
  });

  it('leaves the syncing to the site an artifact is published to', async () => {
    const canvas = await canvasOf();
    await canvas.ask('auto-on');
    published = true;
    await writeFiles(system, { 'project/tokens.json': '{"color":"newer"}' });
    await canvas.open();
    await wait(200);
    assert.equal(await canvas.copy(), '{"color":"new"}');
    assert.equal((await canvas.ask('status')).body.auto?.pause, 'site');
    const other = await canvasOf();
    assert.equal((await other.ask('status')).body.auto, undefined);
    assert.equal((await other.ask('auto-on')).status, 409);
  });

  // Access was looked up as a sync began and the system read after: what was written once it was gone got copied.
  it('copies nothing of a system that stops being openable while it is being synced', async () => {
    // Looks at the system only when a page opens, so that look is the one the system is taken away after.
    const lazy = serverOf(600_000);
    await lazy.listen();
    try {
      const canvas = await canvasOf('design', SYSTEM_URL, lazy);
      await canvas.ask('auto-on');
      await writeFiles(system, { 'project/tokens.json': '{"color":"newer"}' });
      afterLook = async () => {
        opens = false;
        await writeFiles(system, { 'project/tokens.json': '{"color":"secret"}' });
      };
      await canvas.open();
      await until('the sync looked', async () => afterLook === undefined);
      // Waits its turn behind the sync.
      await canvas.ask('auto-off');
      assert.equal(await canvas.copy(), '{"color":"new"}');
    } finally {
      closePages();
      await lazy.stop();
    }
  });

  it('does not follow a record that was pointed at another system', async () => {
    const canvas = await canvasOf();
    await canvas.ask('auto-on');
    const index = join(canvas.root, 'project', 'canvas.json');
    await writeFile(index, (await readFile(index, 'utf8')).replace(SYSTEM_URL, OTHER_URL));
    await writeFiles(system, { 'project/tokens.json': '{"color":"other"}' });
    await canvas.open();
    await wait(200);
    assert.equal(await canvas.copy(), '{"color":"new"}');
    assert.deepEqual((await canvas.ask('status')).body.auto, { on: false, may: true });
  });

  it('goes on after a record that names a folder is given its address', async () => {
    const canvas = await canvasOf('design', system);
    assert.equal((await canvas.ask('auto-on')).body.auto?.on, true);
    assert.equal(JSON.parse(await readFile(join(canvas.root, 'project', 'canvas.json'), 'utf8')).designSystems[0].artifact, SYSTEM_URL);
    await writeFiles(system, { 'project/tokens.json': '{"color":"newer"}' });
    await canvas.open();
    await until('the copy synced', async () => (await canvas.copy()) === '{"color":"newer"}');
  });

  // Writing a name into the setting would sync with that person's access.
  it('keeps its setting where a page cannot write', async () => {
    const canvas = await canvasOf();
    const forged = JSON.stringify({ v: 1, autoSync: { acme: { source: 'art_system000001', by: { kind: 'owner', id: 'owner' }, name: 'Ada', files: {} } } });
    const cookie = await canvas.guest('editor');
    for (const path of ['_agent/design-systems.json', 'project/../_agent/design-systems.json', '_AGENT/design-systems.json']) {
      for (const init of [{}, guest(cookie)]) {
        const save = (files: unknown): Promise<Response> => fetch(new URL(API.publish, canvas.page), { ...init, method: 'POST', body: JSON.stringify({ files }), headers: { ...((init as { headers?: Record<string, string> }).headers ?? {}), 'content-type': 'application/json' } });
        assert.equal((await save({ 'project/notes.txt': { content: 'mine' } })).status, 200, 'the same request to a file of the canvas');
        const res = await save({ [path]: { content: forged } });
        assert.ok(res.status >= 400, `${path}: ${res.status}`);
      }
    }
    assert.equal(existsSync(join(canvas.root, SETTINGS)), false);
  });
});

/**
 * On Windows a file someone else has in hand can refuse even to be looked at, for a moment. Read as "not there", it made
 * a copy pass for changed by hand (paused), missing, or behind right after it was synced.
 */
describe('automatic sync when a file refuses to be read', () => {
  const by = { kind: 'owner', id: 'owner' };
  let dir: string;
  let project: string;
  let found: FoundSource;

  /** The `nth` call that looks at or reads a file of the copy or the system is refused, and `times - 1` after it. */
  function refuse(nth: number, times = 1, of: (path: string) => boolean = (path) => path.includes(join('ds', 'acme')) || path.startsWith(join(dir, 'system'))): { calls: number } {
    const seen = { calls: 0 };
    for (const name of ['lstatSync', 'statSync', 'readFileSync', 'readdirSync'] as const) {
      const real = fs[name] as (...args: unknown[]) => unknown;
      mock.method(fs, name, (...args: unknown[]) => {
        if (of(String(args[0])) && ++seen.calls >= nth && seen.calls < nth + times) throw Object.assign(new Error(`EPERM: operation not permitted, ${name}`), { code: 'EPERM' });
        return real(...args);
      });
    }
    syncBuiltinESMExports();
    return seen;
  }
  const restore = (): void => {
    mock.restoreAll();
    syncBuiltinESMExports();
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-auto-sync-refused-'));
    project = join(dir, 'canvas', 'project');
    await writeFiles(join(dir, 'system', 'project'), { 'tokens.json': '{"color":"new"}', 'styles.css': '.a{}' });
    found = { label: SYSTEM_URL, url: SYSTEM_URL, files: folderFiles(join(dir, 'system', 'project')) };
  });
  afterEach(async () => {
    restore();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const installed = async (): Promise<void> => {
    await rm(join(dir, 'canvas'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await writeFiles(project, {
      'canvas.json': JSON.stringify({ designSystems: [{ title: 'Acme', namespace: 'acme', artifact: SYSTEM_URL, copiedAt: '2026-01-01T00:00:00Z' }] }),
      'ds/acme/tokens.json': '{"color":"old"}',
      'ds/acme/styles.css': '.a{}',
    });
  };
  const turnOn = () => turnOnAutoSync(join(dir, 'canvas'), 'design', readRecords(project, 'canvas.json')[0]!, by, 'Ada', found, async () => true);

  it('syncs all the same, whichever look is refused once', async () => {
    await installed();
    const all = refuse(Infinity);
    await turnOn();
    restore();
    assert.ok(all.calls > 20, `${all.calls} looks`);
    const setting = readAutoSync(join(dir, 'canvas'));
    for (let nth = 1; nth <= all.calls; nth++) {
      await installed();
      const seen = refuse(nth);
      const results = await turnOn();
      restore();
      assert.ok(seen.calls >= nth);
      assert.deepEqual(results?.map((r) => [r.copied, r.missing, r.removed]), [[['tokens.json'], undefined, []]], `look ${nth}`);
      assert.equal(await readFile(join(project, 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"new"}', `look ${nth}`);
      assert.deepEqual(readAutoSync(join(dir, 'canvas')), setting, `look ${nth}`);
    }
  });

  /** The first `times` renames onto each file of the canvas are refused, as they are while it is open elsewhere. */
  function refuseRenames(times: number): string[] {
    const refused: string[] = [];
    const seen = new Map<string, number>();
    const real = fs.renameSync;
    mock.method(fs, 'renameSync', (from: string, to: string) => {
      const nth = (seen.get(to) ?? 0) + 1;
      seen.set(to, nth);
      if (to.startsWith(project) && nth <= times) {
        refused.push(to);
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      }
      real(from, to);
    });
    syncBuiltinESMExports();
    return refused;
  }
  const left = async (): Promise<string[]> => (await readdir(project, { recursive: true })).filter((name) => name.endsWith('.tmp'));

  it('copies all the same when a file of the copy cannot be replaced at once', async () => {
    await installed();
    const refused = refuseRenames(1);
    const results = await turnOn();
    restore();
    assert.deepEqual(refused, [join(project, 'ds', 'acme', 'tokens.json'), join(project, 'canvas.json')]);
    assert.deepEqual(results?.map((r) => r.copied), [['tokens.json']]);
    assert.equal(await readFile(join(project, 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"new"}');
    assert.notEqual(readRecords(project, 'canvas.json')[0]!.copiedAt, '2026-01-01T00:00:00Z');
    assert.deepEqual(await left(), []);
  });

  it('leaves the copy, and nothing beside it, when the file goes on refusing', async () => {
    await installed();
    refuseRenames(Infinity);
    await assert.rejects(Promise.resolve(turnOn()), { code: 'EPERM' });
    restore();
    assert.equal(await readFile(join(project, 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"old"}');
    assert.deepEqual(await left(), []);
  });

  it('says that the files could not be read when they go on refusing, not that the copy differs', async () => {
    await installed();
    const record = readRecords(project, 'canvas.json')[0]!;
    refuse(1, Infinity);
    await assert.rejects(compareSystem(project, record, async () => found), { code: 'EPERM' });
    restore();
    assert.deepEqual((await compareSystem(project, record, async () => found)).changed, ['tokens.json']);
  });

  it('keeps the other systems\u2019 settings when the file they are in is refused', async () => {
    await installed();
    const root = join(dir, 'canvas');
    const setting = (source: string): AutoSyncSetting => ({ source, by, name: 'Ada', files: {} });
    await writeAutoSync(root, 'other', setting('art_system000002'));
    const isSettings = (path: string): boolean => path.endsWith(SETTINGS);
    refuse(1, 1, isSettings);
    await writeAutoSync(root, 'acme', setting('art_system000001'));
    restore();
    assert.deepEqual([...readAutoSync(root).keys()].sort(), ['acme', 'other']);
    refuse(1, Infinity, isSettings);
    await assert.rejects(writeAutoSync(root, 'acme', null), { code: 'EPERM' });
    restore();
    assert.deepEqual([...readAutoSync(root).keys()].sort(), ['acme', 'other']);
  });
});
