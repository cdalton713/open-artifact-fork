import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serveMcp } from '../src/mcp.ts';
import {
  LEGACY_SHARE_ENDPOINTS,
  adoptLegacyEnvNames,
  adoptLegacyEnvelope,
  adoptLegacyFetchPath,
  adoptLegacyManifest,
  adoptLegacyRequest,
  adoptLegacyStorage,
  currentActionName,
  currentArtifactsUrl,
  currentMcpUiUri,
  currentPath,
  currentStorageKey,
  fetchCurrentOrLegacy,
  headerOrLegacy,
  isReservedActionName,
  legacyActionName,
  legacyHeaderName,
  legacyPath,
  legacyServerUrl,
  legacyStorageKey,
  legacyUrl,
  markerOf,
  readStorageMigrating,
  withLegacyEnvNames,
  withLegacyEnvelope,
  withLegacyHeaderNames,
  withLegacyMarker,
  type PeerNames,
  type StorageList,
} from '../src/legacy-wire.ts';
import * as root from '../src/index.ts';
import { DEFAULT_SHARE_ENDPOINT, webShareAccountUrl } from '../src/share.ts';

test('legacy-wire is exported from the package root too', () => {
  assert.equal(root.currentPath, currentPath);
  assert.equal(root.withLegacyEnvelope, withLegacyEnvelope);
});

test('an older path prefix is read as the new one; the new one has an older spelling', () => {
  assert.equal(currentPath('/api/open-artifact.session.attach'), '/api/open-artifacts.session.attach');
  assert.equal(currentPath('/__open-artifact/health'), '/__open-artifacts/health');
  assert.equal(currentPath('/_open-artifact/app.js'), '/_open-artifacts/app.js');
  assert.equal(currentPath('/api/open-artifacts.list'), '/api/open-artifacts.list');
  assert.equal(currentPath('/mcp'), '/mcp');
  assert.equal(legacyPath('/api/open-artifacts.list'), '/api/open-artifact.list');
  assert.equal(legacyPath('/__open-artifacts/actions/x'), '/__open-artifact/actions/x');
  assert.equal(legacyPath('/mcp'), null);
  assert.equal(legacyUrl('http://127.0.0.1:9/api/open-artifacts.list?x=1#h'), 'http://127.0.0.1:9/api/open-artifact.list?x=1#h');
  assert.equal(legacyUrl('/__open-artifacts/health'), '/__open-artifact/health');
  assert.equal(legacyUrl('https://example.com/other'), null);
});

test('a Node request with older names reads as one with the new ones', () => {
  const req = {
    url: '/api/open-artifact.session.attach?wait=1',
    headers: { 'x-open-artifact-harness': 'dsh', 'x-open-artifact-agent': 'a', 'x-open-artifacts-agent': 'b', host: 'x' } as Record<string, string | string[] | undefined>,
  };
  assert.equal(adoptLegacyRequest(req), true);
  assert.equal(req.url, '/api/open-artifacts.session.attach?wait=1');
  assert.equal(req.headers['x-open-artifacts-harness'], 'dsh');
  // The new name, when the request sets it, wins.
  assert.equal(req.headers['x-open-artifacts-agent'], 'b');
  const current = { url: '/api/open-artifacts.list', headers: {} };
  assert.equal(adoptLegacyRequest(current), false);
  assert.equal(current.url, '/api/open-artifacts.list');
});

test('a fetch Request at an older path is moved; its headers are left as they are', () => {
  const request = new Request('https://host.example/api/open-artifact.list?a=1', { headers: { 'X-Open-Artifact-Client': 'cli' } });
  const moved = adoptLegacyFetchPath(request);
  assert.equal(moved.url, 'https://host.example/api/open-artifacts.list?a=1');
  assert.equal(moved.headers.get('x-open-artifacts-client'), null);
  assert.equal(moved.headers.get('x-open-artifact-client'), 'cli');
  const same = new Request('https://host.example/api/open-artifacts.list');
  assert.equal(adoptLegacyFetchPath(same), same);
});

test('header names: the older spelling, read from an answer, sent beside the new one', () => {
  assert.equal(legacyHeaderName('X-Open-Artifacts-Agent'), 'X-Open-Artifact-Agent');
  assert.equal(legacyHeaderName('x-open-artifacts-type-publisher'), 'x-open-artifact-type-publisher');
  assert.equal(legacyHeaderName('Content-Type'), null);
  assert.equal(headerOrLegacy(new Headers({ 'X-Open-Artifact-Type-Publisher': 'acme' }), 'X-Open-Artifacts-Type-Publisher'), 'acme');
  assert.equal(headerOrLegacy(new Headers({ 'X-Open-Artifacts-Type-Publisher': 'new', 'X-Open-Artifact-Type-Publisher': 'old' }), 'X-Open-Artifacts-Type-Publisher'), 'new');
  assert.equal(headerOrLegacy(new Headers(), 'X-Open-Artifacts-Type-Publisher'), null);
  assert.deepEqual(withLegacyHeaderNames({ 'X-Open-Artifacts-Client': 'cli', Accept: 'json' }), {
    'X-Open-Artifacts-Client': 'cli',
    Accept: 'json',
    'X-Open-Artifact-Client': 'cli',
  });
});

test('fetchCurrentOrLegacy: a 404 at the new path is tried at the older one, and the peer is remembered', async () => {
  const seen: string[] = [];
  const older = async (url: string): Promise<Response> => {
    seen.push(url);
    return new Response(url.includes('/api/open-artifact.') ? 'old' : 'nope', { status: url.includes('/api/open-artifact.') ? 200 : 404 });
  };
  const peer: PeerNames = {};
  const first = await fetchCurrentOrLegacy(older, 'http://h/api/open-artifacts.list', undefined, peer);
  assert.equal(await first.text(), 'old');
  assert.equal(peer.legacy, true);
  assert.deepEqual(seen, ['http://h/api/open-artifacts.list', 'http://h/api/open-artifact.list']);
  await fetchCurrentOrLegacy(older, 'http://h/api/open-artifacts.get', undefined, peer);
  assert.equal(seen.at(-1), 'http://h/api/open-artifact.get', 'an older peer is called at the older path at once');

  // A current peer: its 404s are its own.
  const current: string[] = [];
  const newer = async (url: string): Promise<Response> => {
    current.push(url);
    return new Response('', { status: url.endsWith('missing') ? 404 : 200 });
  };
  const peer2: PeerNames = {};
  await fetchCurrentOrLegacy(newer, 'http://h/api/open-artifacts.list', undefined, peer2);
  assert.equal(peer2.legacy, false);
  const missing = await fetchCurrentOrLegacy(newer, 'http://h/api/open-artifacts.missing', undefined, peer2);
  assert.equal(missing.status, 404);
  assert.deepEqual(current, ['http://h/api/open-artifacts.list', 'http://h/api/open-artifacts.missing']);

  // A 404 at both: the first answer, the peer still unknown.
  const peer3: PeerNames = {};
  const both = await fetchCurrentOrLegacy(async () => new Response('', { status: 404 }), 'http://h/api/open-artifacts.x', undefined, peer3);
  assert.equal(both.status, 404);
  assert.equal(peer3.legacy, undefined);

  // A path with no new prefix is fetched once.
  let calls = 0;
  await fetchCurrentOrLegacy(async () => (calls++, new Response('', { status: 404 })), 'http://h/mcp', undefined, {});
  assert.equal(calls, 1);
});

test('markers: read under either key, sent under both', () => {
  assert.equal(markerOf({ openArtifacts: 1 }), 1);
  assert.equal(markerOf({ openArtifact: 1 }), 1);
  assert.equal(markerOf({ openArtifacts: 2, openArtifact: 1 }), 2);
  assert.equal(markerOf(null), undefined);
  assert.deepEqual(withLegacyMarker({ openArtifacts: 1, version: '0.23.0' }), { openArtifacts: 1, version: '0.23.0', openArtifact: 1 });
});

test('postMessage envelopes: an older one is adopted; one sent carries both keys', () => {
  assert.deepEqual(adoptLegacyEnvelope({ openArtifact: 'ready', id: 1 }), { openArtifact: 'ready', id: 1, openArtifacts: 'ready' });
  const current = { openArtifacts: 'ready' };
  assert.equal(adoptLegacyEnvelope(current), current);
  const other = { type: 'x' };
  assert.equal(adoptLegacyEnvelope(other), other);
  assert.equal(adoptLegacyEnvelope('text'), 'text');
  assert.equal(adoptLegacyEnvelope(null), null);
  // A non-string older key is not an envelope.
  const odd = { openArtifact: 1 };
  assert.equal(adoptLegacyEnvelope(odd), odd);
  assert.deepEqual(withLegacyEnvelope({ openArtifacts: 'place', x: 1 }), { openArtifacts: 'place', x: 1, openArtifact: 'place' });
});

test('reserved action names: either spelling is reserved; a type server URL has an older spelling', () => {
  assert.equal(currentActionName('open-artifact.db.read'), 'open-artifacts.db.read');
  assert.equal(currentActionName('open-artifacts.db.read'), 'open-artifacts.db.read');
  assert.equal(currentActionName('export'), 'export');
  assert.equal(legacyActionName('open-artifacts.comments.list'), 'open-artifact.comments.list');
  assert.equal(legacyActionName('export'), null);
  assert.ok(isReservedActionName('open-artifact.db.read'));
  assert.ok(isReservedActionName('open-artifacts.db.read'));
  assert.ok(!isReservedActionName('export'));
  assert.equal(
    legacyServerUrl('https://example.com/types/poll/__open-artifacts/actions/open-artifacts.db.read?x=1'),
    'https://example.com/types/poll/__open-artifact/actions/open-artifact.db.read?x=1',
    'after a remote type\'s base path',
  );
  assert.equal(legacyServerUrl('http://127.0.0.1:5/api/open-artifacts.list'), null, 'not a type server route');
  assert.equal(
    legacyServerUrl('http://127.0.0.1:5/__open-artifacts/actions/open-artifacts.db.read?x=1'),
    'http://127.0.0.1:5/__open-artifact/actions/open-artifact.db.read?x=1',
  );
  assert.equal(legacyServerUrl('http://127.0.0.1:5/__open-artifacts/actions/export'), 'http://127.0.0.1:5/__open-artifact/actions/export');
});

test('an artifact-type.json written for an older version: openArtifact and engines.openArtifact are read', () => {
  const old = { name: 'x', openArtifact: { store: 'files', exports: ['md'] }, engines: { openArtifact: '>=1', node: '>=22' } };
  const adopted = adoptLegacyManifest(old) as Record<string, any>;
  assert.deepEqual(adopted.openArtifacts, { store: 'files', exports: ['md'] });
  assert.deepEqual(adopted.engines, { openArtifact: '>=1', node: '>=22', openArtifacts: '>=1' });
  assert.equal(old.hasOwnProperty('openArtifacts'), false, 'the file read is not changed');
  const current = { openArtifacts: { store: 'db' }, openArtifact: { store: 'files' } };
  assert.equal(adoptLegacyManifest(current), current, 'the new key wins');
  assert.equal(adoptLegacyManifest(null), null);
});

test('addresses: open-artifact:// and ui://open-artifact/ read as the new ones', () => {
  assert.equal(currentArtifactsUrl('open-artifact://artifact/art_0abcdefghi1234'), 'open-artifacts://artifact/art_0abcdefghi1234');
  assert.equal(currentArtifactsUrl('open-artifact://type/page'), 'open-artifacts://type/page');
  assert.equal(currentArtifactsUrl('open-artifacts://type/page'), 'open-artifacts://type/page');
  assert.equal(currentMcpUiUri('ui://open-artifact/card.html'), 'ui://open-artifacts/card.html');
  assert.equal(currentMcpUiUri('ui://other/x'), 'ui://other/x');
});

test('environment: OPEN_ARTIFACT_* is read as OPEN_ARTIFACTS_*; a child gets both', () => {
  const env: Record<string, string | undefined> = { OPEN_ARTIFACT_PORT: '1', OPEN_ARTIFACT_HOME: '/old', OPEN_ARTIFACTS_HOME: '/new', PATH: '/bin' };
  assert.equal(adoptLegacyEnvNames(env), env);
  assert.equal(env.OPEN_ARTIFACTS_PORT, '1');
  assert.equal(env.OPEN_ARTIFACTS_HOME, '/new', 'a new name already set wins');
  assert.deepEqual(withLegacyEnvNames({ OPEN_ARTIFACTS_TOKEN: 't', OTHER: 'o' }), { OPEN_ARTIFACTS_TOKEN: 't', OTHER: 'o', OPEN_ARTIFACT_TOKEN: 't' });
});

/** A Web Storage stand-in. */
function memoryStorage(initial: Record<string, string> = {}, options: { throwOnSet?: boolean } = {}): StorageList & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (options.throwOnSet) throw new Error('QuotaExceededError');
      map.set(key, value);
    },
    removeItem: (key) => void map.delete(key),
  };
}

test('browser storage: a key from before the rename moves to its new key once', () => {
  assert.equal(legacyStorageKey('open-artifacts.docs.left-unsaved.x'), 'open-artifact.docs.left-unsaved.x');
  assert.equal(legacyStorageKey('other'), null);
  assert.equal(currentStorageKey('open-artifact.docs.x'), 'open-artifacts.docs.x');
  assert.equal(currentStorageKey('open-artifact-theme'), 'open-artifacts-theme');
  assert.equal(currentStorageKey('open-artifacts.docs.x'), null);

  const storage = memoryStorage({ 'open-artifact.docs.left-unsaved.a': 'draft', 'open-artifact.theme': 'dark', 'open-artifacts.theme': 'light', other: '1' });
  adoptLegacyStorage(storage);
  assert.equal(storage.map.get('open-artifacts.docs.left-unsaved.a'), 'draft');
  assert.equal(storage.map.has('open-artifact.docs.left-unsaved.a'), false);
  assert.equal(storage.map.get('open-artifacts.theme'), 'light', 'a new key already set is kept');
  assert.equal(storage.map.get('open-artifact.theme'), 'dark', 'and the older value is not lost');
  assert.equal(storage.map.get('other'), '1');
  adoptLegacyStorage(null);
  adoptLegacyStorage(memoryStorage({ 'open-artifact.x': '1' }, { throwOnSet: true }));
});

test('readStorageMigrating reads the older key once and moves it', () => {
  const storage = memoryStorage({ 'open-artifact.docs.left-unsaved.a': 'draft' });
  assert.equal(readStorageMigrating(storage, 'open-artifacts.docs.left-unsaved.a'), 'draft');
  assert.deepEqual([...storage.map.keys()], ['open-artifacts.docs.left-unsaved.a']);
  assert.equal(readStorageMigrating(storage, 'open-artifacts.none'), null);
  assert.equal(readStorageMigrating(null, 'open-artifacts.x'), null);
  const full = memoryStorage({ 'open-artifact.x': 'v' }, { throwOnSet: true });
  assert.equal(readStorageMigrating(full, 'open-artifacts.x'), 'v', 'a full storage still reads the value');
});

test('share accounts: an account page for the older official origins is on the new site', () => {
  for (const endpoint of LEGACY_SHARE_ENDPOINTS) assert.equal(webShareAccountUrl(endpoint), webShareAccountUrl(DEFAULT_SHARE_ENDPOINT));
});

test('MCP resources/read: a view kept from before the rename (ui://open-artifact/…) is the same resource, under the address asked', async () => {
  const read: string[] = [];
  const endpoint = {
    version: '1.0.0',
    apps: () => true,
    instructions: () => '',
    tools: () => [],
    call: async () => ({ content: [] }),
    resources: { list: () => [], read: (uri: string) => (read.push(uri), uri === 'ui://open-artifacts/card.html' ? { uri, mimeType: 'text/html', text: '<p>card</p>' } : null) },
  };
  const older = (await serveMcp({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'ui://open-artifact/card.html' } }, endpoint)) as { result: { contents: { uri: string; text: string }[] } };
  assert.deepEqual(older.result.contents, [{ uri: 'ui://open-artifact/card.html', mimeType: 'text/html', text: '<p>card</p>' }]);
  const current = (await serveMcp({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'ui://open-artifacts/card.html' } }, endpoint)) as { result: { contents: { uri: string }[] } };
  assert.equal(current.result.contents[0]!.uri, 'ui://open-artifacts/card.html');
  assert.deepEqual(read, ['ui://open-artifacts/card.html', 'ui://open-artifacts/card.html']);
  const missing = (await serveMcp({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://open-artifact/other.html' } }, endpoint)) as { error?: unknown };
  assert.ok(missing.error);
});
