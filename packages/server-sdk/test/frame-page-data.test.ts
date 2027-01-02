/**
 * What a page saves in its database and asks about people, from the page's own call to the files on disk:
 * `set(data, { merge: true })`, data JSON cannot carry, `user.profiles(ids, { roles: true })`, and a page that is not
 * inside its frame shell. The runtime runs in a vm; the core serves viewers of four levels, as a site does.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import vm from 'node:vm';
import { roleWords } from '../src/frame/access.ts';
import { mountFrameCore, replyBytes, type FrameCore } from '../src/frame/core.ts';
import { DbStore } from '../src/frame/db.ts';
import type { CapabilityDecl } from '../src/frame/declaration.ts';
import type { FrameEnv, FramePerson, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { clientScriptFromSource } from '../src/frame/local.ts';
import type { FramePageRuntime } from '../src/frame/page-api.ts';
import type { FrameEvent } from '../src/frame/wire.ts';

const SHELL = 'https://inner.site.example.test';
const RUNTIME = clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'runtime.ts'));

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const folder = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'oa-frame-page-data-'));
  roots.push(root);
  return root;
};

type Json = Record<string, unknown>;
type Answer = { result?: unknown; error?: { code: string; message: string } };

const viewer = (id: string, level: FrameViewer['level'], more: Partial<FrameViewer> = {}): FrameViewer => ({ id: `u_${id}`, name: id, email: null, avatarUrl: null, color: '#785ee8', level, guest: false, canComment: level !== 'view', ...more });
const VIEWERS = {
  owner: viewer('owner', 'owner'),
  editor: viewer('editor', 'admin'),
  member: viewer('member', 'interact', { canComment: false }),
  commenter: viewer('commenter', 'view', { canComment: true }),
  reader: viewer('reader', 'view'),
};
type Who = keyof typeof VIEWERS;
const PEOPLE: FramePerson[] = [
  ...Object.values(VIEWERS).map(({ id, name, email, avatarUrl, level, canComment }) => ({ id, name, email, avatarUrl, level, canComment })),
  { id: 'u_lan', name: 'Lan', email: null, avatarUrl: null, level: 'view', guest: true },
  ...Array.from({ length: 40 }, (_, i): FramePerson => ({ id: `u_extra${i}`, name: `Extra ${i}`, email: null, avatarUrl: null, level: 'view' })),
];

function site(capabilities: Record<string, CapabilityDecl>): { core: FrameCore; root: string; ask(who: Who, cap: string, method: string, arg: Json): Promise<Answer>; heard(who: Who): string[] } {
  const root = folder();
  const env: FrameEnv = {
    id: 'art_pagedata0001',
    title: 'Page data',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: 'https://page.site.example.test', connectSrc: [], frameSrc: 'https://*.page.site.example.test' },
    viewer: (req) => VIEWERS[String(req.headers['x-viewer']) as Who],
    reader: () => null,
    pageOrigin: () => 'https://page.site.example.test',
    people: async () => PEOPLE,
    withholdIdentity: true,
    admit: () => true,
    type: { label: 'type', fingerprint: () => 'fp', declaration: () => ({ key: 'k', capabilities, monitoring: {} }), manifest: () => ({}), indexHtml: () => '<!doctype html><title>t</title>', file: () => null },
    client: { file: () => ({ size: 0, mtimeMs: null, body: Buffer.alloc(0) }) },
    watch: null,
    restricted: true,
    contentSecurityPolicy: "default-src 'self'",
    page: false,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: null,
    agentHook: { thread: async () => ({ status: 'failed', via: 'failed' }), request: async () => ({ status: 'failed', via: 'failed' }) },
  };
  const core = mountFrameCore(root, env);
  const headers = (who: Who): Record<string, string> => ({ origin: SHELL, 'x-viewer': who, 'content-type': 'application/json' });
  return {
    core,
    root,
    async ask(who, cap, method, arg) {
      const reply = await core.request({ method: 'POST', url: '/api/frame/cap', headers: headers(who), body: async () => Buffer.from(JSON.stringify({ cap, method, args: [arg], client: `${who}client01` })) });
      assert.ok(!('events' in reply));
      return JSON.parse(Buffer.from(replyBytes(reply.body) ?? new Uint8Array()).toString('utf8')) as Answer;
    },
    heard(who) {
      const paths: string[] = [];
      const send = (event: FrameEvent): void => void (event.t === 'db' && paths.push(...event.paths));
      core.connect({ method: 'GET', url: `/api/frame/events?c=${who}client02`, headers: headers(who), body: async () => new Uint8Array() }, `${who}client02`, { send, end: () => {} });
      return paths;
    },
  };
}

interface Page {
  runtime: FramePageRuntime;
  /** Runs an expression in the page's own realm. */
  own<T>(expression: string): T;
  /** The capability calls the page sent, and what answers them. */
  calls: { cap: string; method: string; arg: Json }[];
}

/** The page runtime with a shell around it that answers every call from `answer`; `framed: false`: opened by itself. */
function page(answer: (cap: string, method: string, arg: Json) => unknown = () => ({}), framed = true): Page {
  const calls: Page['calls'] = [];
  let hear: ((event: { source: unknown; origin: string; data: unknown }) => void) | undefined;
  const noop = (): void => undefined;
  const element = (): Json => ({ style: {}, appendChild: noop, remove: noop, setAttribute: noop, addEventListener: noop });
  const say = (data: Json): void => queueMicrotask(() => hear?.({ source: shell, origin: SHELL, data }));
  const shell = {
    postMessage(message: { __frame_cap?: boolean; id?: string; cap?: string; method?: string; args?: Json[] }) {
      if (!message.__frame_cap) return;
      const { id, cap = '', method = '', args = [] } = message;
      calls.push({ cap, method, arg: args[0]! });
      void Promise.resolve(answer(cap, method, args[0]!)).then((result) => say({ __frame_cap_r: true, id, result }));
    },
  };
  const win: Json = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL, id: 'art_x', grants: ['db', 'user'], stubs: [], contract: '0.2.92' },
    location: { pathname: '/_f/abc/' },
    document: { readyState: 'complete', addEventListener: noop, removeEventListener: noop, createElement: element, documentElement: element(), body: element(), querySelectorAll: () => [] },
    addEventListener: (type: string, listener: typeof hear) => { if (type === 'message') hear = listener; },
    removeEventListener: noop, navigator: {}, crypto: globalThis.crypto, performance: { now: () => 0 },
    TextEncoder, TextDecoder, queueMicrotask, URL, Blob, MessageChannel, structuredClone, setTimeout, clearTimeout, console, requestAnimationFrame: noop,
  };
  win.window = win;
  win.self = win;
  win.parent = framed ? shell : win;
  const realm = vm.createContext(win);
  vm.runInContext(RUNTIME, realm);
  if (framed) hear?.({ source: shell, origin: SHELL, data: { __frame_init: { capabilities: { db: {}, user: { config: { id: 'u_editor', canEdit: true, profile: true } } } } } });
  return { runtime: win.openArtifacts as FramePageRuntime, own: <T>(expression: string) => vm.runInContext(`(${expression})`, realm) as T, calls };
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const codeOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => 'resolved', (error: { code?: unknown }) => error.code);

describe('set(data, { merge: true })', () => {
  it('keeps what the data does not name, by the rules of update', () => {
    const db = new DbStore(folder());
    db.set('settings/main', { theme: 'dark', size: { w: 1, h: 2 }, tags: ['a', 'b'], old: 1 });
    db.merge('settings/main', { size: { h: 3 }, tags: ['c'], old: { __delete__: true }, font: 'serif' });
    assert.deepEqual(db.readDoc('settings/main'), { theme: 'dark', size: { w: 1, h: 3 }, tags: ['c'], font: 'serif' });
  });

  it('writes the data as it is when there is no document, where update refuses', () => {
    const db = new DbStore(folder());
    assert.throws(() => db.update('settings/new', { a: 1 }));
    db.merge('settings/new', { a: { b: 1 }, gone: { __delete__: true } });
    assert.deepEqual(db.readDoc('settings/new'), { a: { b: 1 } }, 'and a removal in it removes nothing');
  });

  it('refuses data that is no object, a result over the limit, and a file it cannot read', () => {
    const root = folder();
    const db = new DbStore(root);
    const code = (run: () => unknown): unknown => {
      try {
        return run();
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
    };
    for (const data of [null, 'text', [1], 3]) assert.equal(code(() => db.merge('notes/a', data)), 'invalid_argument', JSON.stringify(data));
    db.set('notes/a', { text: 'x'.repeat(200_000) });
    assert.equal(code(() => db.merge('notes/a', { more: 'y'.repeat(100_000) })), 'too_large');
    assert.deepEqual(Object.keys(db.readDoc('notes/a')!), ['text'], 'the document stays as it was');

    db.set('notes/half', { a: 1 });
    const file = join(root, 'db', 'notes', 'half.json');
    writeFileSync(file, '{"a": 1, "b"');
    assert.equal(code(() => db.merge('notes/half', { c: 1 })), 'invalid_argument');
    assert.equal(readFileSync(file, 'utf8'), '{"a": 1, "b"');
  });

  it('is checked and announced as any write', async () => {
    const { core, root, ask, heard } = site({ db: { rules: [{ path: 'staff', read: 'admin', write: 'admin' }] } });
    try {
      const events = heard('reader');
      const write = (who: Who, path: string, data: Json, merge?: unknown) => ask(who, 'db', 'set', { path, data, ...(merge === undefined ? {} : { merge }) });
      assert.deepEqual(await write('member', 'notes/a', { n: 1, by: 'member' }), { result: {} });
      assert.deepEqual(await write('member', 'notes/a', { n: 2 }, true), { result: {} });
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'db', 'notes', 'a.json'), 'utf8')), { n: 2, by: 'member' });
      assert.deepEqual(events, ['notes/a', 'notes/a']);
      assert.equal((await write('reader', 'notes/a', { n: 3 }, true)).error?.code, 'invalid_argument', 'who only reads merges nothing either');
      assert.equal((await write('member', 'staff/a', { n: 3 }, true)).error?.code, 'invalid_argument', 'nor past a rule');
      assert.ok(!existsSync(join(root, 'db', 'staff')));
      // Anything but `true` is a plain set.
      for (const merge of ['yes', 1, {}]) {
        await write('member', 'notes/a', { n: 1, by: 'member' });
        await write('member', 'notes/a', { n: 2 }, merge);
        assert.deepEqual((await ask('member', 'db', 'get', { path: 'notes/a' })).result, { exists: true, data: { n: 2 } });
      }
    } finally {
      core.close();
    }
  });

  it('leaves the page only when merge is exactly true', async () => {
    const { runtime, own, calls } = page();
    const doc = (await runtime.use('db'))!.doc('settings/main');
    await doc.set({ a: 1 });
    await doc.set({ a: 1 }, {});
    await doc.set({ a: 1 }, { merge: false });
    await doc.set({ a: 1 }, own('{ merge: "yes" }'));
    await doc.set({ a: 1 }, own('{ merge: true, mergeFields: ["a"] }'));
    assert.deepEqual(calls.map((call) => plain(call.arg)), [
      ...Array.from({ length: 4 }, () => ({ path: 'settings/main', data: { a: 1 } })),
      { path: 'settings/main', data: { a: 1 }, merge: true },
    ]);
  });
});

describe('data a document cannot hold', () => {
  const REFUSED = ['{ seen: new Map([["a", 1]]) }', '{ seen: new Set([1]) }', '{ bytes: new Uint8Array(3) }', '{ deep: [{ file: new Blob(["x"]) }] }', '(() => { const a = {}; a.a = a; return a; })()', '{ n: 1n }'];

  it('is refused in the page by every call that saves, before anything leaves', async () => {
    const { runtime, own, calls } = page();
    const db = (await runtime.use('db'))!;
    const doc = db.doc('notes/a');
    for (const expression of REFUSED) {
      const data = (): never => own<never>(expression);
      const saves = { set: () => doc.set(data()), merge: () => doc.set(data(), { merge: true }), update: () => doc.update(data()), add: () => db.collection('notes').add(data()), acquire: () => doc.acquire({ data: data() }) };
      for (const [name, save] of Object.entries(saves)) assert.equal(await codeOf(save()), 'invalid_argument', `${name}: ${expression}`);
    }
    assert.deepEqual(calls, []);
  });

  it('is not a date, a class of the page or an empty object: those save as JSON has them', async () => {
    const { runtime, own, calls } = page();
    const doc = (await runtime.use('db'))!.doc('notes/a');
    await doc.set(own('{ at: new Date(0), point: new (class Point { constructor() { this.x = 1; } })(), none: {}, list: [], gone: undefined }'));
    assert.deepEqual(plain(calls[0]!.arg), { path: 'notes/a', data: { at: '1970-01-01T00:00:00.000Z', point: { x: 1 }, none: {}, list: [] } });
  });
});

describe('user.profiles(ids, { roles: true })', () => {
  it('gives a rank with every rank below it, and commenter beside the ladder', () => {
    assert.deepEqual(roleWords('view', false), ['viewer']);
    assert.deepEqual(roleWords('view', true), ['viewer', 'commenter']);
    assert.deepEqual(roleWords('interact', false), ['viewer', 'contributor']);
    assert.deepEqual(roleWords('interact', true), ['viewer', 'contributor', 'commenter']);
    assert.deepEqual(roleWords('admin', false), ['viewer', 'contributor', 'editor', 'commenter']);
    assert.deepEqual(roleWords('owner', true), ['viewer', 'contributor', 'editor', 'manager', 'owner', 'commenter']);
  });

  const rolesOf = async (ask: ReturnType<typeof site>['ask'], who: Who, ids: string[], roles: unknown = true): Promise<Record<string, unknown>> => {
    const people = (await ask(who, 'user', 'profiles', { ids, roles })).result as Record<string, { roles: unknown }>;
    return Object.fromEntries(Object.entries(people).map(([id, person]) => [id, person.roles]));
  };

  it('tells an editor who asked, and says nothing of oneself, a guest or a stranger', async () => {
    const { core, ask } = site({ user: { scopes: ['profile'] } });
    try {
      const ids = ['u_owner', 'u_editor', 'u_member', 'u_commenter', 'u_reader', 'u_lan', 'u_nobody'];
      assert.deepEqual(await rolesOf(ask, 'editor', ids), {
        u_owner: roleWords('owner', true), u_editor: null, u_member: ['viewer', 'contributor'], u_commenter: ['viewer', 'commenter'], u_reader: ['viewer'], u_lan: null,
      });
      assert.deepEqual(await rolesOf(ask, 'owner', ['u_editor']), { u_editor: roleWords('admin', true) });
      for (const roles of [false, null, 'yes']) assert.deepEqual(await rolesOf(ask, 'editor', ['u_owner'], roles), { u_owner: null });
      for (const who of ['member', 'commenter', 'reader'] as const) assert.deepEqual(await rolesOf(ask, who, ['u_owner']), { u_owner: null }, who);
      const found = (await ask('editor', 'user', 'search', { q: 'owner', roles: true })).result as { roles: unknown }[];
      assert.deepEqual(found.map((person) => person.roles), [null], 'a search says nothing of roles');
    } finally {
      core.close();
    }
  });

  it('answers 32 people a call, counting each once and oneself too; past that the names still come', async () => {
    const { core, ask } = site({ user: { scopes: ['profile'] } });
    try {
      const extra = Array.from({ length: 31 }, (_, i) => `u_extra${i}`);
      const told = await rolesOf(ask, 'editor', ['u_editor', ...extra, ...extra]);
      assert.equal(Object.values(told).filter((roles) => roles !== null).length, 31);
      const people = (await ask('editor', 'user', 'profiles', { ids: ['u_editor', ...extra, 'u_extra31'], roles: true })).result as Record<string, { name: string; roles: unknown }>;
      assert.equal(Object.keys(people).length, 33);
      assert.ok(Object.values(people).every((person) => person.name && person.roles === null));
    } finally {
      core.close();
    }
  });

  it('needs the profile scope', async () => {
    const { core, ask } = site({ user: {} });
    try {
      assert.deepEqual(await rolesOf(ask, 'editor', ['u_owner']), { u_owner: null });
    } finally {
      core.close();
    }
  });

  it('is asked by the page only with roles: true', async () => {
    const { runtime, own, calls } = page();
    const user = (await runtime.use('user'))!;
    await user.profiles('u_owner');
    await user.profiles(['u_owner'], own('{ roles: 1 }'));
    await user.profiles(['u_owner'], { roles: true });
    assert.deepEqual(calls.map((call) => plain(call.arg)), [{ ids: ['u_owner'] }, { ids: ['u_owner'] }, { ids: ['u_owner'], roles: true }]);
  });
});

describe('a page opened by itself, outside its frame shell', () => {
  it('has the runtime and no capability: use() answers null, and the page goes on', async () => {
    const { runtime, calls } = page(undefined, false);
    for (const name of ['db', 'user', 'artifact', 'comments', 'room'] as const) assert.equal(await runtime.use(name), null, name);
    assert.deepEqual(calls, []);
  });
});
