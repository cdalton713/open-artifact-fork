/**
 * The daemon still answers the names from before Open Artifact became Open Artifacts, and speaks them to a peer that
 * may be older: the health marker at `/__open-artifact/health` (a 0.22 harness-kit's `readDaemon`), the Harness API's
 * older subprotocol and polling paths (with the older wake kind for them), `X-Open-Artifact-*` headers, an older
 * `open-artifact://` address, a type server or self-hosted remote that answers only the older paths, and a share
 * token kept for the share service's older addresses.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHARE_ENDPOINT,
  HARNESS_PATH,
  HARNESS_SUBPROTOCOL,
  LEGACY_HARNESS_SUBPROTOCOL,
  LEGACY_WAKE_SOURCE_KIND,
  TYPE_SERVER_ROUTES,
  WAKE_SOURCE_KIND,
  type DaemonState,
} from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { BOOT_PLACEHOLDER, startDaemon, type Daemon } from '../src/daemon.ts';
import { localArtifactIdOf } from '../src/harness-embed.ts';
import { linksForPeer, wakeForPeer } from '../src/harness.ts';
import { files, writeJson } from '../src/paths.ts';
import { linkDevice, namesOfHost } from '../src/remote.ts';
import { TypeServers } from '../src/servers.ts';
import { capabilitiesUsed } from '../src/type-authoring.ts';
import { ArtifactStore } from '../src/store.ts';
import { readTypeFolder } from '../src/types.ts';
import { WebShareHub, sameService } from '../src/web-share.ts';

let daemon: Daemon;
let state: DaemonState;

before(async () => {
  const shellDir = tempDir('open-artifacts-shell-');
  writeFileSync(join(shellDir, 'index.html'), `<!doctype html><script>window.__OPEN_ARTIFACTS_BOOT__ = ${BOOT_PLACEHOLDER};</script>`);
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

/** A WebSocket to the Harness API asking for `protocols`; resolves once open. */
async function harnessSocket(protocols: string[]): Promise<WebSocket> {
  const ws = new WebSocket(`${state.url.replace(/^http/, 'ws')}${HARNESS_PATH}`, protocols);
  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', () => resolveOpen(), { once: true });
    ws.addEventListener('error', () => rejectOpen(new Error('no connection')), { once: true });
  });
  return ws;
}

test('health: /__open-artifact/health answers as /__open-artifacts/health, marked under both keys', async () => {
  for (const path of ['/__open-artifact/health', '/__open-artifacts/health']) {
    const response = await fetch(`${state.url}${path}`);
    assert.equal(response.status, 200, path);
    const body = (await response.json()) as Record<string, unknown>;
    // A 0.22 harness-kit finds a running daemon by `openArtifact === 1`.
    assert.equal(body.openArtifact, 1, path);
    assert.equal(body.openArtifacts, 1, path);
  }
});

test('Harness API: an adapter asking only for the older subprotocol gets it, and its connection speaks the older names', async () => {
  const older = await harnessSocket([LEGACY_HARNESS_SUBPROTOCOL]);
  const current = await harnessSocket([HARNESS_SUBPROTOCOL, LEGACY_HARNESS_SUBPROTOCOL]);
  try {
    assert.equal(older.protocol, LEGACY_HARNESS_SUBPROTOCOL);
    assert.equal(current.protocol, HARNESS_SUBPROTOCOL, 'the new name when both are asked for');
    const hello = (ws: WebSocket, harness: string) =>
      new Promise<unknown>((resolveHello) => {
        ws.addEventListener('message', (event) => resolveHello(JSON.parse(String(event.data))), { once: true });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { harness, token: state.token, kit: { name: '@open-artifact/harness-kit', version: '0.22.0' } } }));
      });
    assert.equal(((await hello(older, 'old-socket')) as { result?: { protocol?: number } }).result?.protocol, 1);
    assert.equal(((await hello(current, 'new-socket')) as { result?: { protocol?: number } }).result?.protocol, 1);
    const adapters = [...(daemon.harnesses as unknown as { connections: Set<{ harness: string | null; legacyNames?: boolean }> }).connections];
    assert.equal(adapters.find((c) => c.harness === 'old-socket')?.legacyNames, true);
    assert.equal(adapters.find((c) => c.harness === 'new-socket')?.legacyNames, false);
  } finally {
    older.close();
    current.close();
  }
});

test('polling: session.attach at /api/open-artifact. with X-Open-Artifact-Harness is the older names; at the new path, the new ones', async () => {
  const attach = async (path: string, header: string, session: string) => {
    const response = await fetch(`${state.url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', [header]: 'poller' },
      body: JSON.stringify({ session, workspace: TEST_HOME }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as { key: string };
  };
  const polls = (daemon.harnesses as unknown as { polls: Map<string, { legacyNames: boolean }> }).polls;
  const old = await attach('/api/open-artifact.session.attach', 'X-Open-Artifact-Harness', 'poll-old');
  assert.equal(polls.get(old.key)?.legacyNames, true);
  const current = await attach('/api/open-artifacts.session.attach', 'X-Open-Artifacts-Harness', 'poll-new');
  assert.equal(polls.get(current.key)?.legacyNames, false);
  // The poller's latest attach says which names it speaks.
  await attach('/api/open-artifacts.session.attach', 'X-Open-Artifact-Harness', 'poll-old');
  assert.equal(polls.get(old.key)?.legacyNames, false);
});

test('wakeForPeer: the older kind for a connection that came in by the older names, nothing else changed', () => {
  const wake = { text: 'hi', source: { kind: WAKE_SOURCE_KIND, artifact: 'a' } };
  assert.equal(wakeForPeer({ legacyNames: false }, wake), wake);
  assert.equal(wakeForPeer(null, wake), wake);
  assert.deepEqual(wakeForPeer({ legacyNames: true }, wake), { text: 'hi', source: { kind: LEGACY_WAKE_SOURCE_KIND, artifact: 'a' } });
  assert.equal(wake.source.kind, WAKE_SOURCE_KIND, 'the wake given is not changed');
  const other = { text: 'x', source: { kind: 'something.else' } };
  assert.equal(wakeForPeer({ legacyNames: true }, other), other);
});

test('linksForPeer: a kit from before the rename is sent its own scheme, so its owns() still knows our links', () => {
  const message = JSON.stringify({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: JSON.stringify({ url: 'open-artifacts://artifact/a1', type_url: 'open-artifacts://type/slides' }) }] } });
  const sent = linksForPeer(message);
  assert.ok(!sent.includes('open-artifacts://'));
  assert.deepEqual(JSON.parse(JSON.parse(sent).result.content[0].text), { url: 'open-artifact://artifact/a1', type_url: 'open-artifact://type/slides' });
  const plain = JSON.stringify({ jsonrpc: '2.0', id: 4, result: { ok: true } });
  assert.equal(linksForPeer(plain), plain);
});

test('Harness API: a connection by the older subprotocol gets links as open-artifact://; one by the new, as they are', async () => {
  const older = await harnessSocket([LEGACY_HARNESS_SUBPROTOCOL]);
  const current = await harnessSocket([HARNESS_SUBPROTOCOL]);
  try {
    const say = (ws: WebSocket, harness: string) =>
      new Promise<void>((resolveHello) => {
        ws.addEventListener('message', () => resolveHello(), { once: true });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { harness, token: state.token } }));
      });
    await say(older, 'old-links');
    await say(current, 'new-links');
    const conns = [...(daemon.harnesses as unknown as { connections: Set<{ harness: string | null; notify(method: string, params: unknown): void }> }).connections];
    const heard = (ws: WebSocket) => new Promise<string>((resolveText) => ws.addEventListener('message', (event) => resolveText(String(event.data)), { once: true }));
    const oldHeard = heard(older);
    const newHeard = heard(current);
    for (const conn of conns) if (conn.harness === 'old-links' || conn.harness === 'new-links') conn.notify('event', { url: 'open-artifacts://artifact/a1' });
    assert.equal(JSON.parse(await oldHeard).params.url, 'open-artifact://artifact/a1');
    assert.equal(JSON.parse(await newHeard).params.url, 'open-artifacts://artifact/a1');
  } finally {
    older.close();
    current.close();
  }
});

test('an open-artifact:// address is one of ours', () => {
  const hosts = ['127.0.0.1:7777'];
  assert.equal(localArtifactIdOf('open-artifact://artifact/art_0abcdefghi1234', hosts), 'art_0abcdefghi1234');
  assert.equal(localArtifactIdOf('open-artifacts://artifact/art_0abcdefghi1234', hosts), 'art_0abcdefghi1234');
});

/** A stub HTTP server; `answer` gets each request and returns [status, JSON body]. */
async function stub(answer: (req: IncomingMessage) => [number, unknown]): Promise<{ server: Server; origin: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    const [status, body] = answer(req);
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

test('a type server on an SDK from before the rename: its older routes answer after a 404, then at once', async () => {
  // Under a base path, as a remote type's address may be; the reserved action keeps its older name too.
  const far = await stub((req) => {
    if (req.url === '/far/__open-artifact/actions') return [200, { actions: [{ name: 'export', description: 'Export.' }] }];
    if (req.url === '/far/__open-artifact/open') return [200, { url: '/far/page' }];
    return [404, { error: 'not found' }];
  });
  const dir = join(tempDir('open-artifacts-types-'), 'old-far');
  mkdirSync(dir);
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: 'Old far', entry: { url: `${far.origin}/far/{id}`, open: true, actions: true } }));
  const type = readTypeFolder(dir, { root: dir, scope: 'user', trusted: true })!;
  assert.deepEqual(type.problems, []);
  const servers = new TypeServers({ daemonUrl: () => state.url, tokenFor: () => 't', version: '0.0.0', log: () => undefined });
  try {
    const actions = await servers.actions(type);
    assert.deepEqual(actions?.map((a) => a.name), ['export']);
    assert.deepEqual(far.seen, ['GET /far/__open-artifacts/actions', 'GET /far/__open-artifact/actions']);
    const opened = await servers.open(type, { id: 'art_0abcdefghi1234', root: dir, title: 'x' }, { shell: state.url });
    assert.equal(opened.url, `${far.origin}/far/page`);
    assert.equal(far.seen.at(-1), `POST /far/__open-artifact/open`, 'known older: asked at the older path at once');
    assert.equal(far.seen.filter((line) => line.includes(TYPE_SERVER_ROUTES.open)).length, 0);
  } finally {
    servers.stop(type.id);
    far.server.close();
  }
});

test('a self-hosted remote from before the rename: link.device at /api/open-artifact. after a 404', async () => {
  const host = await stub((req) =>
    req.url === '/api/open-artifact.link.device'
      ? [200, { device_code: 'd', user_code: 'ABCD-EFGH', verification_uri: 'https://example.com/link', expires_in: 600, interval: 1 }]
      : [404, { error: 'not found' }],
  );
  try {
    const start = await linkDevice(host.origin, { client: { name: 'test' } });
    assert.equal(start.user_code, 'ABCD-EFGH');
    assert.deepEqual(host.seen, ['POST /api/open-artifacts.link.device', 'POST /api/open-artifact.link.device']);
    assert.equal(namesOfHost(host.origin).legacy, true);
  } finally {
    host.server.close();
  }
});

test('share: the older official addresses are the same service; a token kept for one signs in the new one', async () => {
  assert.deepEqual(sameService('https://openartifact.net'), ['https://openartifact.net', DEFAULT_SHARE_ENDPOINT, 'https://app.openartifact.net']);
  assert.deepEqual(sameService(DEFAULT_SHARE_ENDPOINT), [DEFAULT_SHARE_ENDPOINT, 'https://openartifact.net', 'https://app.openartifact.net']);
  assert.deepEqual(sameService('https://share.example.com'), ['https://share.example.com']);

  const user = { id: 'u1', name: 'Ada', email: 'ada@example.com' };
  const device = { id: 'd1', name: 'laptop' };
  writeJson(files.shareAccounts(), { version: 1, accounts: { 'https://app.openartifact.net': { token: 'old-token', user, device, signedInAt: new Date().toISOString() } } }, 0o600);
  const asked: Array<{ url: string; auth: string | null }> = [];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ user, device }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const hub = new WebShareHub({
    store: new ArtifactStore(),
    settings: () => ({ ...DEFAULT_SETTINGS, share: { endpoint: DEFAULT_SHARE_ENDPOINT } }),
    version: '0.23.0',
    browse: null,
    log: () => undefined,
    watch: false,
    fetch: fetchStub,
  });
  try {
    const view = await hub.account(undefined, true);
    assert.equal(view.endpoint, DEFAULT_SHARE_ENDPOINT);
    assert.equal(view.signedIn, true);
    assert.ok(asked.length > 0 && asked.every((a) => a.url.startsWith(DEFAULT_SHARE_ENDPOINT) && a.auth === 'Bearer old-token'), JSON.stringify(asked));
  } finally {
    hub.close();
  }
});

test('a page that imports /_/openartifact:<name>, the prefix before the rename, is seen to use that capability', () => {
  const html = `<script type="module">import db from '/_/openartifact:db'; import use from "/_/openartifact:use"; import room from '/_/openartifacts:room@0.2.92';</script>`;
  assert.deepEqual(capabilitiesUsed(html), { inferred: ['db', 'room'], stubbed: [], unknown: [] });
});
