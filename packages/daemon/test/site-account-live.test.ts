/**
 * A site that offers live artifacts to some accounts only (`sites.ts`): its discovery document has no `live`, and the
 * signed-in account's `capabilities` (`GET /api/v1/me`) name its Link endpoint (`live.api`). The daemon uses it as the
 * site's `liveUrl` while that account is signed in: after a refresh, for the Link sign-in and for matching a known
 * site; never an address on another origin, never after signing out, never for another account. A discovery
 * document's own live address wins. The Link endpoint never receives the snapshot token. A site that names it only to a
 * client asking for `account-live` (`X-Open-Artifacts-Features`) names it to this one, and gives an older one no `live`.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import {
  ACCOUNT_LIVE_FEATURE,
  CLIENT_FEATURES_HEADER,
  SITES_ROUTES,
  WEB_SHARE_ROUTES,
  type DaemonState,
  type SiteProbe,
  type SiteSignInResult,
  type SiteSignInStart,
  type SiteView,
  type SitesView,
} from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { SiteRegistry } from '../src/sites.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';
import { FakeHost } from './fake-host.ts';

let share: FakeShareServer;
let own: FakeShareServer;
let gated: FakeShareServer;
let host: FakeHost;
let gatedHost: FakeHost;
let daemon: Daemon;
let state: DaemonState;

type Answer<T> = T & { code?: string; message?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>): Promise<Answer<T>> => api<Answer<T>>(state, name, body, query ? { query } : {});

const LIVE_CAPS = { access: ['restricted', 'link'], roles: ['viewer', 'commenter', 'editor'], people: ['email'] };

/** The account's capabilities, its live artifacts at `api` (none named: `undefined`). */
const capabilities = (api?: string): unknown => ({ snapshot: { access: ['link'], roles: ['viewer'] }, live: { ...LIVE_CAPS, ...(api ? { protocol: 1, api } : {}) } });

const discovery = (origin: string): unknown => ({
  open_artifacts: 1,
  site: { name: 'Team' },
  snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'] },
});

async function site(id: string, fresh = false): Promise<SiteView> {
  const view = await call<SitesView>(SITES_ROUTES.list, undefined, fresh ? { fresh: '1' } : undefined);
  const found = view.sites.find((s) => s.id === id);
  assert.ok(found, JSON.stringify(view));
  return found;
}

async function wait(name: string): Promise<SiteSignInResult> {
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: name, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
  return result;
}

async function snapshotSignIn(name: string, fake: FakeShareServer): Promise<void> {
  const started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: name, sync: 'snapshot', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  assert.ok(fake.approve());
  await wait(name);
}

const keptAccount = (origin: string): Record<string, unknown> | undefined => JSON.parse(readFileSync(files.siteOffers(), 'utf8')).sites[origin]?.account;

before(async () => {
  host = await new FakeHost().start();
  share = await startFakeShareServer({ discovery, capabilities: capabilities('https://evil.example/link') });
  // A site whose own discovery document names its live artifacts (on its own origin).
  own = await startFakeShareServer({
    discovery: (origin: string) => ({ ...(discovery(origin) as object), live: { protocol: 1, api: `${origin}/link`, ...LIVE_CAPS } }),
    capabilities: capabilities(`${host.url}/api/open-artifacts.link.`),
  });
  // A site that says where the account's live artifacts are only to a client that asks for it (`account-live`).
  gatedHost = await new FakeHost().start();
  gated = await startFakeShareServer({ discovery, capabilities: capabilities(`${gatedHost.url}/api/open-artifacts.link.`), accountLiveFeature: true });
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
});

after(async () => {
  daemon?.close();
  host?.close();
  gatedHost?.close();
  await share?.close();
  await own?.close();
  await gated?.close();
});

test('an address on another origin in the account\'s capabilities is ignored; the capabilities still count', async () => {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: share.origin, name: 'team', browse: false });
  assert.equal(started.sync, 'snapshot', JSON.stringify(started));
  assert.ok(share.approve());
  await wait('team');
  const team = await site('team', true);
  assert.deepEqual(team.signedIn, ['snapshot']);
  assert.deepEqual(team.caps.live, LIVE_CAPS);
  assert.equal(team.liveUrl, undefined);
  assert.ok(!readFileSync(files.siteOffers(), 'utf8').includes('oat_'), 'no token is kept');
});

test('the account\'s own Link endpoint: picked up by a refresh, matched as the site, and where the Link sign-in goes', async () => {
  share.setCapabilities(capabilities(`${host.url}/api/open-artifacts.link.`));
  // Without a refresh, what was read is kept (a day).
  assert.equal((await site('team')).liveUrl, undefined);
  const team = await site('team', true);
  assert.equal(team.liveUrl, host.url);
  // The Link endpoint is this site: not added again, and a probe of it names it.
  assert.equal((await call<SiteProbe>(SITES_ROUTES.probe, { url: host.url })).known, 'team');
  assert.equal((await call(SITES_ROUTES.add, { url: host.url, name: 'again' })).code, 'conflict');
  // Kept for the account it was read for.
  assert.equal(keptAccount(share.origin)?.meUser, 'usr_1');
});

test('signing out: the account\'s Link endpoint is no longer used; another account does not inherit it', async () => {
  const out = await call<SitesView>(SITES_ROUTES.signOut, { site: 'team' });
  assert.deepEqual(out.sites.find((s) => s.id === 'team')?.signedIn, []);
  let team = await site('team');
  assert.equal(team.liveUrl, undefined);
  assert.equal(team.caps.live, undefined);
  assert.equal(keptAccount(share.origin)?.me, undefined);

  // Signed in again, then out through the share service's own route (what was read for the account stays in the
  // file): not used while nobody is signed in.
  await snapshotSignIn('team', share);
  assert.equal((await site('team', true)).liveUrl, host.url);
  await call(WEB_SHARE_ROUTES.signOut, { endpoint: share.origin });
  assert.equal(keptAccount(share.origin)?.meUser, 'usr_1');
  assert.equal((await site('team')).liveUrl, undefined);

  // Another account signs in, and the site cannot be asked what it has: the first account's is not used.
  share.setUser({ id: 'usr_2', name: 'Sam' });
  share.failNext('GET', /^\/api\/v1\/me$/, { status: 503 });
  await snapshotSignIn('team', share);
  team = await site('team');
  assert.equal(team.account?.name, 'Sam');
  assert.equal(team.liveUrl, undefined);
  assert.equal(keptAccount(share.origin)?.meUser, 'usr_2');
  assert.equal(keptAccount(share.origin)?.me, undefined);
  // Once the site answers for this account, its own is used.
  assert.equal((await site('team', true)).liveUrl, host.url);
});

test('the Link sign-in goes to the account\'s Link endpoint', async () => {
  const started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'team', sync: 'live', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  assert.equal(started.sync, 'live');
  const device = host.lastDevice();
  assert.ok(device);
  device.state = 'approved';
  await wait('team');
  const remotes = JSON.parse(readFileSync(files.remotes(), 'utf8')).remotes;
  assert.equal(new URL(remotes.team.host).origin, host.url);
  const team = await site('team');
  assert.deepEqual([...team.signedIn].sort(), ['live', 'snapshot']);
  assert.equal(team.url, share.origin);
  assert.equal(team.liveUrl, host.url);
  // Read again (`link.hello` there): the Link endpoint was only ever sent its own tokens, never the snapshot one.
  await site('team', true);
  const sent = host.authorizations.filter(Boolean);
  assert.ok(sent.length > 0, 'the Link endpoint was called with its own token');
  const snapshotTokens = [...share.tokens.keys()];
  assert.ok(snapshotTokens.length > 0);
  for (const authorization of host.authorizations) {
    for (const token of snapshotTokens) assert.ok(!authorization.includes(token), 'no snapshot token is sent to the Link endpoint');
  }
});

test('a discovery document\'s own live address wins over the account\'s', async () => {
  // A registry of its own, reading what was kept: three sites, each signed in as the account the file names.
  const x = 'https://x.example.com';
  const y = 'https://y.example.com';
  const z = 'https://z.example.com';
  const meOn = (origin: string): unknown => capabilities(`https://app.${new URL(origin).hostname}/link`);
  const offer = (origin: string, extra: Record<string, unknown>): Record<string, unknown> => ({ origin, source: 'discovery', at: Date.now(), reachable: true, account: { me: meOn(origin), meUser: 'usr_9' }, ...extra });
  const kept = JSON.parse(readFileSync(files.siteOffers(), 'utf8'));
  kept.sites[x] = offer(x, { caps: { snapshot: { access: ['link'], roles: ['viewer'] }, live: LIVE_CAPS } });
  kept.sites[y] = offer(y, { caps: { snapshot: { access: ['link'], roles: ['viewer'] } } });
  kept.sites[z] = offer(z, { caps: { live: LIVE_CAPS }, liveOrigin: 'https://live.z.example.com' });
  writeFileSync(files.siteOffers(), JSON.stringify(kept));
  const registry = new SiteRegistry({
    settings: () => ({ sharing: { sites: { x: { url: x }, y: { url: y }, z: { url: z } } } }) as never,
    store: { list: () => [] } as never,
    link: { remotes: { list: () => ({}), get: () => null }, presetProblem: null, pendingSignIn: () => null } as never,
    webShare: { signedInUser: () => ({ id: 'usr_9', name: 'Kim' }), pendingSignIn: () => null } as never,
    preset: () => ({}) as never,
    save: () => undefined,
    sharedOnLan: () => false,
    log: () => undefined,
  });
  const liveUrl = (id: string): string | null => registry.entries().find((e) => e.id === id)!.liveUrl;
  // The site offers live artifacts at its own address: that, not the account's.
  assert.equal(liveUrl('x'), x);
  // It offers none itself: the account's.
  assert.equal(liveUrl('y'), 'https://app.y.example.com');
  // Its document names another: that one.
  assert.equal(liveUrl('z'), 'https://live.z.example.com');
});

test('a site that names the account\'s Link endpoint only to a client asking for account-live: this client gets it, an older one gets no live', async () => {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: gated.origin, name: 'gated', browse: false });
  assert.equal(started.sync, 'snapshot', JSON.stringify(started));
  assert.ok(gated.approve());
  await wait('gated');
  const view = await site('gated', true);
  assert.deepEqual(view.caps.live, LIVE_CAPS);
  assert.equal(view.liveUrl, gatedHost.url);
  const mes = gated.requests.filter((q) => q.method === 'GET' && q.path === '/api/v1/me');
  assert.ok(mes.length > 0 && mes.every((q) => q.features === ACCOUNT_LIVE_FEATURE), JSON.stringify(mes));
  // An older client: the same token, without the header. The account's capabilities come without live.
  const token = [...gated.tokens.keys()][0]!;
  const me = async (headers: Record<string, string>): Promise<{ capabilities?: { live?: { api?: string } } }> => {
    const response = await fetch(`${gated.origin}/api/v1/me`, { headers: { Authorization: `Bearer ${token}`, ...headers } });
    assert.equal(response.status, 200);
    return (await response.json()) as { capabilities?: { live?: { api?: string } } };
  };
  const older = await me({});
  assert.ok(older.capabilities, 'the rest of the capabilities still come');
  assert.equal(older.capabilities?.live, undefined);
  // Another client's list: tokens it does not know are ignored, the one it knows counts.
  const listed = await me({ [CLIENT_FEATURES_HEADER]: `something-else, ${ACCOUNT_LIVE_FEATURE}` });
  assert.equal(listed.capabilities?.live?.api, `${gatedHost.url}/api/open-artifacts.link.`);
  assert.equal((await me({ [CLIENT_FEATURES_HEADER]: 'something-else' })).capabilities?.live, undefined);
});
