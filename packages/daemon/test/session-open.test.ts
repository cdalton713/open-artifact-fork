/**
 * Opening an existing owner session or activating its app on this computer (`session-open.ts`,
 * `POST /api/open-artifacts.artifacts.open_session`).
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ArtifactDetail, ArtifactView, DaemonState, HarnessOpenSession, OpenSessionResult, StartSessionResult } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { addUserProfile, openSessionOf, openSessionScheme, sanitizeAdapterProfile, shippedProfilesDir, validOpenSession } from '../src/harness-profiles.ts';
import { SessionOpener, sessionLinkUrl } from '../src/session-open.ts';

const SHIPPED = shippedProfilesDir();
const profiles = tempDir('open-artifacts-open-session-profiles-');
const scripts = tempDir('open-artifacts-open-session-scripts-');
const fakeScript = join(scripts, 'start.mjs');
writeFileSync(fakeScript, `console.log(JSON.stringify({ id: 'sess-42' }));\n`);

writeFileSync(
  join(profiles, 'deeplink.json'),
  JSON.stringify({
    name: 'deeplink',
    title: 'Deep Link App',
    agentName: 'DeepLink',
    hookDialect: 'antigravity',
    start: { command: [[process.execPath, fakeScript]], args: ['${text}'], session: 'id' },
    openSession: { url: 'deeplink://threads/${session}' },
  }),
);
writeFileSync(
  join(profiles, 'bundleapp.json'),
  JSON.stringify({
    name: 'bundleapp',
    title: 'Bundle App',
    agentName: 'Bundle',
    hookDialect: 'antigravity',
    start: { command: [[process.execPath, fakeScript]], args: ['${text}'], session: 'id' },
    openSession: { app: { darwinBundleId: 'com.example.bundleapp' } },
  }),
);
writeFileSync(
  join(profiles, 'plainapp.json'),
  JSON.stringify({
    name: 'plainapp',
    title: 'Plain App',
    start: { command: [[process.execPath, fakeScript]], args: ['${text}'], session: 'id' },
  }),
);

process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;

test('validOpenSession and openSessionScheme: custom-scheme ${session} URLs and safe macOS bundle ids only', () => {
  assert.equal(openSessionScheme('codex://threads/${session}'), 'codex');
  assert.equal(openSessionScheme('my-app://open?id=${session}&focus=1'), 'my-app');
  // Disallowed schemes, missing or repeated placeholders, or unknown placeholders are rejected.
  assert.equal(openSessionScheme('https://example.com/${session}'), null);
  assert.equal(openSessionScheme('file:///${session}'), null);
  assert.equal(openSessionScheme('open-artifacts://artifact/${session}'), null);
  assert.equal(openSessionScheme('codex://threads/static'), null);
  assert.equal(openSessionScheme('codex://threads/${session}/${session}'), null);
  assert.equal(openSessionScheme('codex://threads/${session}?x=${other}'), null);

  assert.deepEqual(validOpenSession({ url: 'codex://threads/${session}' }), { url: 'codex://threads/${session}' });
  assert.deepEqual(validOpenSession({ app: { darwinBundleId: 'com.google.antigravity' } }), { app: { darwinBundleId: 'com.google.antigravity' } });
  assert.deepEqual(validOpenSession({ url: 'ag://c/${session}', app: { darwinBundleId: 'com.google.antigravity' } }), {
    url: 'ag://c/${session}',
    app: { darwinBundleId: 'com.google.antigravity' },
  });
  assert.equal(validOpenSession({}), null);
  assert.equal(validOpenSession({ app: {} }), null);
  assert.equal(validOpenSession({ app: { darwinBundleId: '-flag' } }), null);
  assert.equal(validOpenSession({ app: { darwinBundleId: 'com.example/bad' } }), null);
  assert.equal(validOpenSession({ url: 'javascript:${session}' }), null);

  // Never accepted from an adapter profile.
  assert.deepEqual(sanitizeAdapterProfile({ title: 'X', openSession: { url: 'codex://threads/${session}' } }), {
    profile: { title: 'X' },
    dropped: ['openSession'],
  });
  assert.throws(() => addUserProfile({ name: 'bad-open', openSession: { url: 'http://evil/${session}' } }), /"openSession" is/);
});

test('shipped profiles declare openSession for Antigravity (macOS app activation), Codex and Claude Code (deep link of the session)', () => {
  process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = SHIPPED;
  try {
    assert.deepEqual(openSessionOf('antigravity'), { app: { darwinBundleId: 'com.google.antigravity' } });
    assert.deepEqual(openSessionOf('codex'), { url: 'codex://threads/${session}' });
    assert.deepEqual(openSessionOf('claude-code'), { url: 'claude://resume?session=${session}' });
  } finally {
    process.env.OPEN_ARTIFACTS_HARNESS_PROFILES = profiles;
  }
});

test('SessionOpener: prefers session deep link over app activation, falls back cleanly, and respects env disable', async () => {
  const openedLinks: string[] = [];
  const openedApps: string[] = [];
  const specs: Record<string, HarnessOpenSession> = {
    both: { url: 'both://c/${session}', app: { darwinBundleId: 'com.example.both' } },
    appOnly: { app: { darwinBundleId: 'com.example.only' } },
  };
  let schemes = new Set<string>(['both']);
  let bundles = new Set<string>(['com.example.both', 'com.example.only']);
  let clock = 1000;
  const opener = new SessionOpener({
    openSessionOf: (h) => specs[h] ?? null,
    handled: async (list) => new Set(list.filter((s) => schemes.has(s))),
    hasBundle: async (list) => new Set(list.filter((b) => bundles.has(b))),
    openLink: async (url) => (openedLinks.push(url), true),
    openApp: async (bundle) => (openedApps.push(bundle), true),
    platform: 'darwin',
    env: {},
    now: () => clock,
  });

  // Deep link wins when session is safe and scheme is handled.
  assert.equal(await opener.warm({ harness: 'both', session: 'abc/123', workspace: null }), 'session');
  assert.equal(opener.peek({ harness: 'both', session: 'abc/123', workspace: null }), 'session');
  assert.deepEqual(await opener.open({ harness: 'both', session: 'abc/123', workspace: null }), { opened: true, mode: 'session' });
  assert.deepEqual(openedLinks, [sessionLinkUrl('both://c/${session}', 'abc/123')]);
  assert.equal(openedLinks[0], 'both://c/abc%2F123');

  // Unsafe session id (--flag) or missing session falls back to activating the app instead of passing an option.
  assert.equal(await opener.warm({ harness: 'both', session: '--evil', workspace: null }), 'app');
  assert.deepEqual(await opener.open({ harness: 'both', session: null, workspace: null }), { opened: true, mode: 'app' });
  assert.deepEqual(openedApps, ['com.example.both']);

  // App-only profile opens the bundle.
  assert.equal(await opener.warm({ harness: 'appOnly', session: 's1', workspace: null }), 'app');
  assert.deepEqual(await opener.open({ harness: 'appOnly', session: 's1', workspace: null }), { opened: true, mode: 'app' });
  assert.deepEqual(openedApps, ['com.example.both', 'com.example.only']);

  // After TTL, an uninstalled scheme falls back to the app.
  clock += 120_000;
  schemes = new Set();
  assert.equal(await opener.warm({ harness: 'both', session: 's1', workspace: null }), 'app');

  // Uninstalled bundle returns null and fails open.
  clock += 120_000;
  bundles = new Set();
  assert.equal(await opener.warm({ harness: 'appOnly', session: 's1', workspace: null }), null);
  assert.equal((await opener.open({ harness: 'appOnly', session: 's1', workspace: null })).opened, false);

  // OPEN_ARTIFACTS_APP_LINKS=off disables opening completely.
  const disabled = new SessionOpener({ openSessionOf: (h) => specs[h] ?? null, env: { OPEN_ARTIFACTS_APP_LINKS: 'off' } });
  assert.equal(await disabled.warm({ harness: 'both', session: 's1', workspace: null }), null);
  assert.equal((await disabled.open({ harness: 'both', session: 's1', workspace: null })).opened, false);
});

// ---- daemon route and ArtifactView.owner.openable ----

const openedUrls: string[] = [];
const openedBundles: string[] = [];
let daemon: Daemon;
let state: DaemonState;
const home = tempDir('open-artifacts-open-session-ws-');
let seq = 0;

before(async () => {
  const sessionOpener = new SessionOpener({
    handled: async (list) => new Set(list.filter((s) => s === 'deeplink')),
    hasBundle: async (list) => new Set(list.filter((b) => b === 'com.example.bundleapp')),
    openLink: async (url) => (openedUrls.push(url), true),
    openApp: async (bundle) => (openedBundles.push(bundle), true),
    platform: 'darwin',
    env: {},
  });
  daemon = await startDaemon({
    port: 0,
    quiet: true,
    shellDir: tempDir('open-artifacts-shell-'),
    homeDir: tempDir('open-artifacts-no-home-'),
    sessionOpener,
  });
  state = (await readDaemon())!;
});
after(() => daemon.close());

async function post<T>(name: string, body: unknown, headers: Record<string, string> = { origin: state.url }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function get<T>(name: string, query = ''): Promise<T> {
  return (await (await fetch(`${state.url}/api/open-artifacts.${name}${query}`)).json()) as T;
}

async function makeArtifact(title: string): Promise<ArtifactView> {
  const out = await post<ArtifactView>('artifacts.create', { type: 'design', title, folder: join(home, `a-${++seq}`) });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  return out.body;
}

test('artifacts.start + GET artifact report owner.openable and artifacts.open_session jumps to session or app', async () => {
  const deep = await makeArtifact('Deep Link Doc');
  const startedDeep = await post<StartSessionResult>('artifacts.start', { id: deep.id, adapter: 'profile:deeplink', text: 'Build it' });
  assert.equal(startedDeep.status, 200, JSON.stringify(startedDeep.body));
  assert.equal(startedDeep.body.artifact.owner?.openable, 'session');
  assert.equal(startedDeep.body.artifact.owner?.working, true);
  assert.equal(startedDeep.body.artifact.owner?.live, true);
  assert.equal(startedDeep.body.artifact.owner?.status, 'running');

  const detail = await get<ArtifactDetail>('artifact', `?id=${deep.id}`);
  assert.equal(detail.owner?.openable, 'session');

  const jumpDeep = await post<OpenSessionResult>('artifacts.open_session', { id: deep.id });
  assert.deepEqual(jumpDeep, { status: 200, body: { opened: true, mode: 'session' } });
  assert.deepEqual(openedUrls, ['deeplink://threads/sess-42']);

  const bundled = await makeArtifact('Bundle App Doc');
  const startedBundled = await post<StartSessionResult>('artifacts.start', { id: bundled.id, adapter: 'profile:bundleapp', text: 'Build it' });
  assert.equal(startedBundled.status, 200);
  assert.equal(startedBundled.body.artifact.owner?.openable, 'app');

  const jumpApp = await post<OpenSessionResult>('artifacts.open_session', { id: bundled.id });
  assert.deepEqual(jumpApp, { status: 200, body: { opened: true, mode: 'app' } });
  assert.deepEqual(openedBundles, ['com.example.bundleapp']);
});

test('artifacts.open_session refuses GET, cross-origin, agent calls, unowned artifacts, and apps without openSession', async () => {
  const unowned = await makeArtifact('Unowned');
  assert.equal((await fetch(`${state.url}/api/open-artifacts.artifacts.open_session?id=${unowned.id}`)).status, 400);
  assert.equal((await post('artifacts.open_session', { id: unowned.id })).status, 409);

  const plain = await makeArtifact('Plain');
  const started = await post<StartSessionResult>('artifacts.start', { id: plain.id, adapter: 'profile:plainapp', text: 'Go' });
  assert.equal(started.body.artifact.owner?.openable, undefined);
  assert.equal((await post('artifacts.open_session', { id: plain.id })).status, 502);
  assert.equal((await post('artifacts.open_session', { id: plain.id }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('artifacts.open_session', { id: plain.id }, { origin: state.url, 'x-open-artifacts-agent': '1' })).status, 403);
});
