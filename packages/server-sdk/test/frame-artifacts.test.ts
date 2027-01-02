/**
 * A page's `artifacts`: `artifacts.info({link})` tells what is read of another artifact of the person's without showing
 * it (its id, type and title, a version, and a doc's tabs with their words), or says why not (`invalid_argument`,
 * `not_found`, `unsupported`). It is granted only to a page, or a type's page, that declares it, where the environment
 * reads artifacts (this computer's daemon), and only to the owner: never to a guest of the network, a restricted page
 * (a type somebody else wrote), nor within a copied page's limit that leaves it out. Then the same on this computer: frame-host asks the daemon's
 * `artifact.outline`.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ArtifactOutline } from '@openartifactsai/protocol';
import { FrameCore, mountFrameCore, replyBytes } from '../src/frame/core.ts';
import type { FrameArtifacts, FrameEnv, FrameReply, FrameRequest, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { localFrameEnv, localTypeSource } from '../src/frame/index.ts';
import type { FrameSession } from '../src/frame/wire.ts';
import type { SiteContext, TypeApi } from '../src/index.ts';

const SHELL = 'https://inner.artifacts.example.test';
const PAGE = 'https://page.artifacts.example.test';
const SELF = 'art_readerself01';
const BOOK: ArtifactOutline = {
  id: 'art_readerbook01',
  type: 'docs',
  title: 'Volume one',
  version: '12',
  updated: '2031-03-04T05:06:07.000Z',
  words: 7,
  parts: [
    { id: 'a5c269d4-60e4', name: 'Chapter one', rev: 4, words: 3 },
    { id: 'b1f0c2d3-71a5', name: 'Chapter two', parent: 'a5c269d4-60e4', rev: 9, words: 4 },
  ],
};
const DECK: ArtifactOutline = { id: 'art_readerdeck01', type: 'slides', title: 'Spring deck', version: '' };
const OWNER: FrameViewer = { id: 'local', name: 'Owner', email: null, avatarUrl: null, color: '#785ee8', level: 'owner', guest: false, canComment: true };

/** The artifacts an environment reads, as the daemon would answer them. */
function reads(): FrameArtifacts & { asked: string[] } {
  const known: Record<string, ArtifactOutline> = {
    [`open-artifacts://artifact/${BOOK.id}`]: BOOK,
    [`http://localhost:4319/a/${BOOK.id}`]: BOOK,
    [`open-artifacts://artifact/${DECK.id}`]: DECK,
  };
  const asked: string[] = [];
  return {
    asked,
    outline: async (link) => {
      asked.push(link);
      return known[link] ?? null;
    },
  };
}

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A page artifact's folder, with the capabilities its `.artifact.json` declares. */
function pageRoot(capabilities: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-artifacts-'));
  roots.push(root);
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: SELF, type: 'page', capabilities }));
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><title>Embedder</title></head><body>page</body></html>');
  return root;
}

function envFor(over: Partial<FrameEnv> = {}): FrameEnv {
  return {
    id: SELF,
    title: 'Embedder',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: () => OWNER,
    reader: () => OWNER,
    pageOrigin: () => PAGE,
    people: () => [],
    withholdIdentity: false,
    admit: () => true,
    type: {
      label: 'reading type',
      fingerprint: () => 'fp',
      declaration: () => ({ key: 'charts', capabilities: { db: {} }, monitoring: {} }),
      manifest: () => ({}),
      indexHtml: () => '<!doctype html><title>charts</title>',
      file: () => null,
    },
    client: { file: () => null },
    watch: null,
    restricted: false,
    contentSecurityPolicy: null,
    page: true,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: null,
    agentHook: { thread: async () => ({ status: 'delivered' }) as never, request: async () => ({ status: 'delivered' }) as never },
    ...over,
  };
}

const ask = (url: string, method = 'GET', body?: unknown, type = 'application/json'): FrameRequest => ({
  method,
  url,
  headers: { origin: SHELL, ...(body !== undefined ? { 'content-type': type } : {}) },
  body: async () => (body instanceof Uint8Array ? body : Buffer.from(body === undefined ? '' : JSON.stringify(body))),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function answer(core: FrameCore, req: FrameRequest): Promise<any> {
  const r = (await core.request(req)) as FrameReply;
  return JSON.parse(Buffer.from(replyBytes(r.body)!).toString('utf8'));
}

const session = (core: FrameCore, query = ''): Promise<FrameSession> => answer(core, ask(`/api/frame/session${query}`));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cap = (core: FrameCore, c: string, method: string, arg: unknown, query = ''): Promise<any> =>
  answer(core, ask(`/api/frame/cap${query}`, 'POST', { cap: c, method, args: [arg], client: 'artifactsclient1', brokerGen: core.brokerGen }));


const typeOf = (capabilities: Record<string, Record<string, never>>): FrameEnv['type'] => ({ ...envFor().type, declaration: () => ({ key: 'story', capabilities, monitoring: {} }) });

describe('artifacts.info', () => {
  const artifacts = reads();
  const core = mountFrameCore(pageRoot({ artifacts: true }), envFor({ artifacts }));
  after(() => core.close());

  it('tells a doc’s tabs and their words, and any other artifact’s id, type and title', async () => {
    assert.deepEqual((await cap(core, 'artifacts', 'info', { link: BOOK.id })).result, BOOK);
    assert.deepEqual((await cap(core, 'artifacts', 'info', { link: `http://localhost:4319/a/${BOOK.id}` })).result, BOOK);
    assert.deepEqual((await cap(core, 'artifacts', 'info', { link: `open-artifacts://artifact/${DECK.id}` })).result, DECK);
  });

  it('reads the artifact a link names, whatever part or query the link carries', async () => {
    artifacts.asked.length = 0;
    assert.deepEqual((await cap(core, 'artifacts', 'info', { link: `${BOOK.id}#a5c269d4-60e4` })).result, BOOK);
    assert.deepEqual((await cap(core, 'artifacts', 'info', { link: ` http://localhost:4319/a/${BOOK.id}?tab=x#y ` })).result, BOOK);
    assert.deepEqual(artifacts.asked, [`open-artifacts://artifact/${BOOK.id}`, `http://localhost:4319/a/${BOOK.id}`]);
  });

  it('answers not_found for a link that names nothing, and refuses what is no link before reading', async () => {
    assert.equal((await cap(core, 'artifacts', 'info', { link: 'art_nowhere0001' })).error.code, 'not_found');
    artifacts.asked.length = 0;
    for (const link of [undefined, 42, '', ' ', '#tab', 'x'.repeat(4097)]) {
      assert.equal((await cap(core, 'artifacts', 'info', { link })).error?.code, 'invalid_argument', JSON.stringify(link)?.slice(0, 40));
    }
    assert.deepEqual(artifacts.asked, []);
  });

  it('is no method but info', async () => {
    assert.equal((await cap(core, 'artifacts', 'list', {})).error.code, 'invalid_request');
  });
});

describe('the grant of artifacts', () => {
  it('reaches a page that declares it, and not one that does not: embedding an artifact is not reading it', async () => {
    const declared = mountFrameCore(pageRoot({ artifacts: true }), envFor({ artifacts: reads() }));
    const plain = mountFrameCore(pageRoot({ db: true }), envFor({ artifacts: reads(), embeds: { resolve: async () => null } }));
    try {
      assert.ok((await session(declared)).grants.includes('artifacts'));
      const s = await session(plain);
      assert.ok(s.grants.includes('embed'));
      assert.equal(s.grants.includes('artifacts'), false);
      assert.equal((await cap(plain, 'artifacts', 'info', { link: BOOK.id })).error.code, 'not_granted');
    } finally {
      declared.close();
      plain.close();
    }
  });

  it('reaches the page of a type that declares it', async () => {
    const typed = mountFrameCore(pageRoot({}), envFor({ page: false, artifacts: reads(), type: typeOf({ artifacts: {} }) }));
    const undeclared = mountFrameCore(pageRoot({}), envFor({ page: false, artifacts: reads(), type: typeOf({ embed: {} }) }));
    try {
      assert.ok((await session(typed)).grants.includes('artifacts'));
      assert.deepEqual((await cap(typed, 'artifacts', 'info', { link: BOOK.id })).result, BOOK);
      assert.equal((await session(undeclared)).grants.includes('artifacts'), false);
    } finally {
      typed.close();
      undeclared.close();
    }
  });

  it('is nobody’s where nothing reads artifacts (a site): declared, it is neither granted nor a stub', async () => {
    const nowhere = mountFrameCore(pageRoot({ artifacts: true }), envFor());
    try {
      const s = await session(nowhere);
      assert.equal(s.grants.includes('artifacts'), false);
      assert.equal('artifacts' in s.stubs, false);
    } finally {
      nowhere.close();
    }
  });

  it('is the owner’s alone: a guest of the network gets none, whatever their role', async () => {
    const guest: FrameViewer = { ...OWNER, id: 'guest', level: 'admin', network: 'editor' };
    const shared = mountFrameCore(pageRoot({ artifacts: true }), envFor({ artifacts: reads(), viewer: () => guest }));
    try {
      assert.equal((await session(shared)).grants.includes('artifacts'), false);
      assert.equal((await cap(shared, 'artifacts', 'info', { link: BOOK.id })).error.code, 'not_granted');
    } finally {
      shared.close();
    }
  });

  it('is not a restricted page’s: a type somebody else wrote reads nothing, declared or not', async () => {
    const theirs = mountFrameCore(pageRoot({}), envFor({ page: false, restricted: true, artifacts: reads(), type: typeOf({ artifacts: {}, db: {} }) }));
    try {
      const s = await session(theirs);
      assert.ok(s.grants.includes('db'));
      assert.equal(s.grants.includes('artifacts'), false);
      assert.equal('artifacts' in s.stubs, false);
      assert.equal((await cap(theirs, 'artifacts', 'info', { link: BOOK.id })).error.code, 'not_granted');
    } finally {
      theirs.close();
    }
  });

  it('is cut by a copied page’s limit that does not name it', async () => {
    const copied = mountFrameCore(pageRoot({ artifacts: true, db: true }), envFor({ artifacts: reads(), capabilityLimit: ['db', 'embed'] }));
    try {
      const s = await session(copied);
      assert.ok(s.grants.includes('db'));
      assert.equal(s.grants.includes('artifacts'), false);
    } finally {
      copied.close();
    }
  });
});

describe('on this computer', () => {
  it('asks the daemon for the outline, by the asking artifact’s id; no daemon, no artifacts', async () => {
    const asked: unknown[] = [];
    const daemon = {
      available: true,
      artifactInfo: async () => ({ artifacts: {} }),
      artifactOutline: async (id: string, link: string) => {
        asked.push([id, link]);
        return { outline: link.endsWith(BOOK.id) ? BOOK : null };
      },
    } as unknown as TypeApi;
    const ctx = (over: Partial<SiteContext>): SiteContext => ({ id: SELF, title: 'Reader', contentOrigin: 'http://reader.frame.localhost:4319', local: () => true, ...over }) as unknown as SiteContext;
    const root = pageRoot({ artifacts: true });
    const env = localFrameEnv(root, ctx({ daemon }), { typeDir: root, page: true, restricted: false, contentSecurityPolicy: null }, localTypeSource(root));
    assert.deepEqual(await env.artifacts!.outline(`open-artifacts://artifact/${BOOK.id}`), BOOK);
    assert.equal(await env.artifacts!.outline('open-artifacts://artifact/art_nowhere0001'), null);
    assert.deepEqual(asked, [[SELF, `open-artifacts://artifact/${BOOK.id}`], [SELF, 'open-artifacts://artifact/art_nowhere0001']]);
    const alone = localFrameEnv(root, ctx({}), { typeDir: root, page: true, restricted: false, contentSecurityPolicy: null }, localTypeSource(root));
    assert.equal(alone.artifacts, undefined);
  });
});
