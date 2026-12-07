/**
 * The sites artifacts are shared to (`sites.ts`) and an artifact's shares on them (`shares.ts`), through the daemon's
 * `sites.*` and `shares.*` routes, against a fake share service (no discovery document, as the official one today), a
 * second one that has a discovery document and sends account capabilities, and a fake Link host:
 *
 * - the fixed order (this network, the official site, the added ones), what each offers (the discovery document, else
 *   each protocol's own address), kept a day in `site-offers.json`;
 * - adding a site (live first), signing in, the default site, turning a site off (its shares linger), removing one;
 * - one snapshot and one live site per artifact; `ArtifactView.shares`, and the list's sharing filter;
 * - the refusals: an agent session, another origin, a site turned off, an unknown site;
 * - the settings written (the new keys, the older ones left), and a project's `sharing` never read;
 * - the command line: `site …` and `share --site …`, the older spellings still the same.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import {
  LIBRARY_ROUTES,
  SHARES_ROUTES,
  SITES_ROUTES,
  SITE_DISABLED,
  SITE_DISCOVERY_PATH,
  SITE_UNKNOWN,
  type ArtifactView,
  type DaemonState,
  type SharesView,
  type SiteProbe,
  type SiteSignInResult,
  type SiteSignInStart,
  type SitesView,
} from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { loadSettings, projectSettingsOf } from '../src/settings.ts';
import { readSiteOffer } from '../src/sites.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';
import { FakeHost } from './fake-host.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

let plain: FakeShareServer;
let modern: FakeShareServer;
let host: FakeHost;
let daemon: Daemon;
let state: DaemonState;

type Answer<T> = T & { code?: string; message?: string; fix?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<Answer<T>> =>
  api<Answer<T>>(state, name, body, { ...(query ? { query } : {}), ...(headers ? { headers } : {}) });

const AGENT = { 'X-Open-Artifacts-Agent': 'claude-code%20session%20s1' };

function artifact(title: string): string {
  const root = tempDir('open-artifacts-sites-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  return daemon.store.create({ root, type: 'slides', title }).id;
}

const saved = (): Record<string, any> => (existsSync(files.settings()) ? JSON.parse(readFileSync(files.settings(), 'utf8')) : {});
const log = (): string => readFileSync(join(files.logs(), 'daemon.log'), 'utf8');

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function cli(args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, OPEN_ARTIFACTS_BROWSER: 'none', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

/** Adds a site through `sites.add` and approves its sign-in at the fake. */
async function addSite(url: string, name: string, approve: () => void): Promise<SiteSignInStart> {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url, name, browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  approve();
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: name, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
  return started;
}

before(async () => {
  plain = await startFakeShareServer();
  modern = await startFakeShareServer({
    discovery: (origin: string) => ({
      open_artifacts: 1,
      site: { name: 'Team Share', account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true },
    }),
    capabilities: { snapshot: { access: ['link'], roles: ['viewer', 'commenter'] } },
  });
  host = await new FakeHost().start();
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
});

after(async () => {
  daemon?.close();
  host?.close();
  await plain?.close();
  await modern?.close();
});

test('the sites: this network and the official site first; the official one is taken to take snapshots before it is read', async () => {
  const view = await call<SitesView>(SITES_ROUTES.list);
  assert.deepEqual(
    view.sites.map((s) => s.id),
    ['local', 'official'],
  );
  const [local, official] = view.sites;
  assert.equal(local!.url, null);
  assert.equal(local!.state, 'ready');
  assert.equal(local!.builtin, true);
  assert.equal(official!.builtin, true);
  assert.equal(official!.isDefault, true);
  assert.equal(view.defaultSite, 'official');
  assert.deepEqual(official!.caps.snapshot, { access: ['link'], roles: ['viewer'], copy: true });
  assert.equal(official!.state, 'signed_out');
  assert.equal(view.enabled, true);
  assert.equal(view.autoShare, 'manual');
});

test('what a site offers: its discovery document, else each protocol\'s address; redirects, big and broken answers are not taken', async () => {
  const older = await call<SiteProbe>(SITES_ROUTES.probe, { url: plain.origin });
  assert.equal(older.source, 'probe');
  assert.deepEqual(older.caps.snapshot, { access: ['link'], roles: ['viewer'], copy: true });
  assert.equal(older.caps.live, undefined);
  assert.equal(older.suggestedName, '127');
  const team = await call<SiteProbe>(SITES_ROUTES.probe, { url: modern.origin });
  assert.equal(team.source, 'discovery');
  assert.equal(team.name, 'Team Share');
  const link = await call<SiteProbe>(SITES_ROUTES.probe, { url: host.url });
  assert.equal(link.source, 'probe');
  assert.ok(link.caps.live);
  assert.equal(link.caps.snapshot, undefined);
  // A probe changes nothing.
  assert.equal((await call<SitesView>(SITES_ROUTES.list)).sites.length, 2);

  // A hostile server: its discovery document redirects elsewhere, is too big, or is not one; it offers nothing.
  let mode = 'redirect';
  const hostile: Server = createServer((req, res) => {
    if (req.url === SITE_DISCOVERY_PATH) {
      if (mode === 'redirect') return void res.writeHead(302, { location: `${plain.origin}/api/v1/meta` }).end();
      if (mode === 'big') return void res.writeHead(200, { 'content-type': 'application/json' }).end(`{"open_artifacts":1,"pad":"${'x'.repeat(70 * 1024)}"}`);
      return void res.writeHead(200).end('<html>not json');
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => hostile.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(hostile.address() as { port: number }).port}`;
  try {
    for (mode of ['redirect', 'big', 'html']) {
      const offer = await readSiteOffer(origin);
      assert.equal(offer.reachable, true, mode);
      assert.deepEqual(offer.caps, {}, mode);
      assert.match(String(offer.problem), /offers nothing/, mode);
    }
    // The redirect was not followed: the share service it points to was not asked.
    const refused = await call(SITES_ROUTES.add, { url: origin, name: 'hostile' });
    assert.equal(refused.code, 'unsupported');
  } finally {
    hostile.close();
  }
  // Nothing answers: offline, said plainly.
  const offline = await readSiteOffer('http://127.0.0.1:9', fetch, 2000);
  assert.equal(offline.reachable, false);
  assert.match(String(offline.problem), /could not be reached/);
});

test('the routes are refused to another origin, and every change inside an agent session', async () => {
  const other = await fetch(`${state.url}/api/open-artifacts.${SITES_ROUTES.list}`, { headers: { authorization: `Bearer ${state.token}`, origin: 'http://evil.example' } });
  assert.equal(other.status, 403);
  const id = artifact('Agent tries');
  const refusals: Array<[string, unknown]> = [
    [SITES_ROUTES.add, { url: plain.origin }],
    [SITES_ROUTES.signIn, { site: 'official' }],
    [SITES_ROUTES.signOut, { site: 'official' }],
    [SITES_ROUTES.remove, { site: 'x' }],
    [SITES_ROUTES.setDefault, { site: 'official' }],
    [SITES_ROUTES.settings, { enabled: false }],
    [SHARES_ROUTES.start, { id, site: 'local' }],
    [SHARES_ROUTES.update, { id, site: 'local' }],
    [SHARES_ROUTES.stop, { id, site: 'local' }],
    [SHARES_ROUTES.settings, { id, site: 'local' }],
  ];
  for (const [route, body] of refusals) {
    const answer = await call(route, body, undefined, AGENT);
    assert.equal(answer.code, 'not_granted', route);
    assert.match(String(answer.message), /is for the person to decide/, route);
  }
  // Reads are not changes.
  assert.equal((await call<SitesView>(SITES_ROUTES.list, undefined, undefined, AGENT)).code, undefined);
  assert.equal((await call<SharesView>(SHARES_ROUTES.get, undefined, { id }, AGENT)).id, id);
  assert.equal(loadSettings().sharing, undefined);
  // A read sent as a write, and the other way.
  assert.equal((await call(SITES_ROUTES.list, {})).code, 'invalid_argument');
});

test('an unknown site is refused as such', async () => {
  const id = artifact('Nowhere');
  const answer = await call(SHARES_ROUTES.start, { id, site: 'nowhere' });
  assert.equal(answer.code, SITE_UNKNOWN);
  assert.equal((await call(SITES_ROUTES.remove, { site: 'nowhere' })).code, SITE_UNKNOWN);
  assert.equal((await call(SHARES_ROUTES.facts, undefined, { id, site: 'nowhere' })).code, SITE_UNKNOWN);
});

test('adding a snapshot-only site: kept as sharing.sites.<name>.url, signed in, the account\'s capabilities applied', async () => {
  const before = JSON.stringify(saved().share ?? null);
  const started = await addSite(modern.origin, 'team', () => assert.ok(modern.approve()));
  assert.equal(started.sync, 'snapshot');
  assert.equal(saved().sharing.sites.team.url, modern.origin);
  assert.match(saved().sharing.sites.team.addedAt, /^\d{4}-/);
  // Older keys untouched; the credentials file is the share service's own.
  assert.equal(JSON.stringify(saved().share ?? null), before);
  assert.equal(existsSync(files.remotes()) ? Object.keys(JSON.parse(readFileSync(files.remotes(), 'utf8')).remotes ?? {}).includes('team') : false, false);
  const view = await call<SitesView>(SITES_ROUTES.list, undefined, { fresh: '1' });
  const team = view.sites.find((s) => s.id === 'team')!;
  assert.equal(team.name, 'Team Share');
  assert.equal(team.state, 'ready');
  assert.deepEqual(team.signedIn, ['snapshot']);
  assert.equal(team.account?.name, 'Pat');
  // `capabilities` in /me: this account may also give commenters a link.
  assert.deepEqual(team.caps.snapshot?.roles, ['viewer', 'commenter']);
  assert.equal(team.account_url, `${modern.origin}/account`);
  // What it offers is kept for a restart or an offline start.
  const kept = JSON.parse(readFileSync(files.siteOffers(), 'utf8'));
  assert.equal(kept.sites[modern.origin].source, 'discovery');
  assert.ok(!JSON.stringify(kept).includes('oat_'), 'no token is kept with what a site offers');
  // The same address again is refused.
  assert.equal((await call(SITES_ROUTES.add, { url: modern.origin })).code, 'conflict');
  assert.equal((await call(SITES_ROUTES.add, { url: plain.origin, name: 'official' })).code, 'invalid_argument');
  assert.match(log(), /audit: adding the site team \(http:\/\/127\.0\.0\.1:\d+, snapshot\), asked by .*route sites\.add/);
});

test('adding a live site: connected through Link (remotes.json), no url in the settings', async () => {
  const started = await addSite(host.url, 'lab', () => {
    const device = host.lastDevice()!;
    device.state = 'approved';
  });
  assert.equal(started.sync, 'live');
  assert.equal(saved().sharing?.sites?.lab, undefined);
  const view = await call<SitesView>(SITES_ROUTES.list);
  assert.deepEqual(
    view.sites.map((s) => s.id),
    ['local', 'official', 'team', 'lab'],
  );
  const lab = view.sites.find((s) => s.id === 'lab')!;
  assert.deepEqual(lab.signedIn, ['live']);
  assert.equal(lab.state, 'ready');
  // The first live site connected became the default, as `remote add` makes it.
  assert.equal(view.defaultSite, 'lab');
  assert.equal(saved().sharing.defaultSite, 'lab');
  assert.equal(saved().cloud?.default, undefined);
});

test('the default site, and a person\'s choice written to the new key only', async () => {
  assert.equal((await call(SITES_ROUTES.setDefault, { site: 'local' })).code, 'invalid_argument');
  let view = await call<SitesView>(SITES_ROUTES.setDefault, { site: 'team' });
  assert.equal(view.defaultSite, 'team');
  assert.equal(saved().sharing.defaultSite, 'team');
  view = await call<SitesView>(SITES_ROUTES.setDefault, { site: null });
  // None: the person chose no default site (written as ""), so a share names its site.
  assert.equal(saved().sharing.defaultSite, '');
  assert.equal(view.defaultSite, null);
  assert.equal((await call(SHARES_ROUTES.facts, undefined, { id: artifact('No default') })).code, 'invalid_argument');
  view = await call<SitesView>(SITES_ROUTES.setDefault, { site: 'team' });
  assert.equal(view.defaultSite, 'team');
  view = await call<SitesView>(SITES_ROUTES.settings, { autoShare: 'manual' });
  assert.equal(saved().sharing.autoShare, 'manual');
  assert.match(log(), /audit: default site team, asked by .*route sites\.default/);
});

test('sharing on the sites: a snapshot, a live share, ArtifactView.shares and the sharing filter', async () => {
  const id = artifact('Everywhere');
  const untouched = artifact('Nowhere yet');
  // A snapshot on the default site (team).
  let view = await call<SharesView>(SHARES_ROUTES.start, { id });
  assert.equal(view.code, undefined, JSON.stringify(view));
  const record = daemon.store.require(id);
  assert.equal(record.share?.endpoint, modern.origin);
  const team = view.sites.find((c) => c.site.id === 'team')!;
  assert.equal(team.target?.sync, 'snapshot');
  assert.equal(team.target?.url, record.share!.url);
  assert.equal(team.target?.state, 'on');
  assert.ok(team.snapshot?.share);
  // A second snapshot on another site is refused, naming the first.
  await addSite(plain.origin, 'older', () => assert.ok(plain.approve()));
  const second = await call(SHARES_ROUTES.start, { id, site: 'older' });
  assert.equal(second.code, 'conflict');
  assert.match(String(second.message), /on team already/);
  // The live share on lab: access and roles are the site's for now.
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'lab', access: 'public' })).code, 'unsupported');
  view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'lab' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(daemon.store.require(id).remote?.name, 'lab');
  const lab = view.sites.find((c) => c.site.id === 'lab')!;
  assert.equal(lab.target?.sync, 'live');
  assert.equal(lab.target?.access, 'restricted');
  assert.equal(lab.live?.view_url, daemon.store.require(id).remote!.url);
  // Every site that is on has a card, in the fixed order, shared or not.
  assert.deepEqual(
    view.sites.map((c) => c.site.id),
    ['local', 'official', 'team', 'lab', 'older'],
  );
  assert.deepEqual(view.lingering, []);
  assert.deepEqual(view.sites.find((c) => c.site.id === 'older')!.offers, []);
  // What lists show, in the sites' order; the older fields as they were.
  const listed = await call<{ artifacts: ArtifactView[] }>(LIBRARY_ROUTES.artifacts);
  const shown = listed.artifacts.find((a) => a.id === id)!;
  assert.deepEqual(
    shown.shares?.map((s) => [s.site, s.sync]),
    [
      ['team', 'snapshot'],
      ['lab', 'live'],
    ],
  );
  assert.equal(shown.webShare?.endpoint, modern.origin);
  assert.equal(shown.remote?.name, 'lab');
  assert.equal(shown.shared, false);
  const one = await call<ArtifactView>(LIBRARY_ROUTES.artifact, undefined, { id });
  assert.equal(one.shares?.length, 2);
  // The sharing filter counts a share on any site.
  const shared = await call<{ artifacts: ArtifactView[] }>(LIBRARY_ROUTES.artifacts, undefined, { sharing: 'shared' });
  assert.ok(shared.artifacts.some((a) => a.id === id));
  assert.ok(!shared.artifacts.some((a) => a.id === untouched));
  const priv = await call<{ artifacts: ArtifactView[] }>(LIBRARY_ROUTES.artifacts, undefined, { sharing: 'private' });
  assert.ok(priv.artifacts.some((a) => a.id === untouched));
  assert.ok(!priv.artifacts.some((a) => a.id === id));
  assert.equal((await call(LIBRARY_ROUTES.artifacts, undefined, { sharing: 'maybe' })).code, 'invalid_argument');
  // shares.list, of one site and of all.
  const all = await call<{ shares: Array<{ artifact: string | null; target: { site: string } }> }>(SHARES_ROUTES.list);
  assert.deepEqual(all.shares.filter((s) => s.artifact === id).map((s) => s.target.site), ['team', 'lab']);
  const onLab = await call<{ shares: Array<{ artifact: string | null }> }>(SHARES_ROUTES.list, undefined, { site: 'lab' });
  assert.deepEqual(onLab.shares.map((s) => s.artifact), [id]);
  // The facts before a first share.
  const facts = await call<{ sync: string; snapshot?: { endpoint: string } }>(SHARES_ROUTES.facts, undefined, { id: untouched, site: 'older' });
  assert.equal(facts.sync, 'snapshot');
  assert.equal(facts.snapshot?.endpoint, plain.origin);
  // An update on each.
  assert.equal((await call<SharesView>(SHARES_ROUTES.update, { id, site: 'team' })).code, undefined);
  assert.equal((await call<SharesView>(SHARES_ROUTES.update, { id, site: 'lab' })).code, undefined);
  assert.equal((await call(SHARES_ROUTES.update, { id: untouched, site: 'team' })).code, 'not_found');
  assert.match(log(), /audit: shared art_\w+ on team \(snapshot\), asked by .*route shares\.start/);
  assert.match(log(), /audit: shared art_\w+ on lab \(live\), asked by .*route shares\.start/);
});

test('a site turned off: no card, its shares linger and can be stopped, nothing new there; the default goes', async () => {
  const id = daemon.store.list().find((r) => r.title === 'Everywhere')!.id;
  assert.equal((await call(SITES_ROUTES.settings, { site: 'local', enabled: false })).code, 'invalid_argument');
  let sites = await call<SitesView>(SITES_ROUTES.settings, { site: 'team', enabled: false });
  assert.equal(sites.sites.find((s) => s.id === 'team')!.enabled, false);
  assert.equal(saved().sharing.sites.team.enabled, false);
  // It was the default: the key goes (not "none"), and the official site is used.
  assert.equal(saved().sharing.defaultSite, undefined);
  assert.equal(sites.defaultSite, 'official');
  let view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  assert.ok(!view.sites.some((c) => c.site.id === 'team'));
  assert.deepEqual(view.lingering.map((c) => c.site.id), ['team']);
  assert.ok(view.lingering[0]!.target?.url);
  // Nothing new there.
  const other = artifact('Not on a site that is off');
  for (const [route, body] of [
    [SHARES_ROUTES.start, { id: other, site: 'team' }],
    [SHARES_ROUTES.update, { id, site: 'team' }],
    [SHARES_ROUTES.settings, { id, site: 'team', auto: true }],
  ] as const) {
    const answer = await call(route, body);
    assert.equal(answer.code, SITE_DISABLED, route);
  }
  assert.equal((await call(SITES_ROUTES.setDefault, { site: 'team' })).code, SITE_DISABLED);
  // The older route is refused there too, but what is shared is still listed and stopped.
  assert.equal((await call(SITES_ROUTES.signIn, { site: 'team' })).code, SITE_DISABLED);
  view = await call<SharesView>(SHARES_ROUTES.refresh, { id, site: 'team' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  view = await call<SharesView>(SHARES_ROUTES.stop, { id, site: 'team' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(daemon.store.require(id).share ?? null, null);
  assert.deepEqual(view.lingering, []);
  // On again; then off with its shares stopped.
  sites = await call<SitesView>(SITES_ROUTES.settings, { site: 'team', enabled: true });
  assert.equal(sites.sites.find((s) => s.id === 'team')!.enabled, true);
  assert.equal(saved().sharing.sites.team.enabled, undefined);
  assert.equal((await call<SharesView>(SHARES_ROUTES.start, { id, site: 'team' })).code, undefined);
  const stopped = await call<SitesView & { stopped: string[] }>(SITES_ROUTES.settings, { site: 'team', enabled: false, stopShares: true });
  assert.deepEqual(stopped.stopped, [id]);
  assert.equal(daemon.store.require(id).share ?? null, null);
  assert.match(log(), /audit: the site team turned off, stopped sharing art_\w+ there, asked by/);
  await call(SITES_ROUTES.settings, { site: 'team', enabled: true });
  // The official site can be turned off too.
  sites = await call<SitesView>(SITES_ROUTES.settings, { site: 'official', enabled: false });
  assert.equal(sites.sites.find((s) => s.id === 'official')!.enabled, false);
  assert.notEqual(sites.defaultSite, 'official');
  await call(SITES_ROUTES.settings, { site: 'official', enabled: true });
});

test('sharing turned off as a whole: nothing new on the web; this network still works', async () => {
  const id = artifact('Off as a whole');
  await call(SITES_ROUTES.settings, { enabled: false });
  assert.equal(saved().sharing.enabled, false);
  const answer = await call(SHARES_ROUTES.start, { id, site: 'older' });
  assert.equal(answer.code, 'share_disabled');
  const view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  assert.equal(view.enabled, false);
  assert.equal(view.sites.find((c) => c.site.id === 'older')?.refusal?.code, 'share_disabled');
  await call(SITES_ROUTES.settings, { enabled: true });
  assert.equal(saved().sharing.enabled, true);
});

test('shares.refresh of a snapshot the service took down asks it again: restored live with its files, it is taken back at its link', async () => {
  const id = artifact('Taken down on older');
  assert.equal((await call<SharesView>(SHARES_ROUTES.start, { id, site: 'older' })).code, undefined);
  const share = daemon.store.require(id).share!;
  assert.ok(plain.takeDown(share.id, 'Reported.'));
  let view = await call<SharesView>(SHARES_ROUTES.refresh, { id, site: 'older' });
  assert.equal(view.ended?.older?.status, 'removed');
  assert.equal(daemon.store.require(id).share ?? null, null);
  // Not restored yet: asked again, still taken down.
  view = await call<SharesView>(SHARES_ROUTES.refresh, { id, site: 'older' });
  assert.equal(view.ended?.older?.status, 'removed');
  assert.ok(plain.restore(share.id, { kept: true }));
  // No site named: the one it was taken down on.
  view = await call<SharesView>(SHARES_ROUTES.refresh, { id });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.ended, undefined);
  assert.equal(view.sites.find((c) => c.site.id === 'older')?.target?.url, share.url);
  assert.equal(daemon.store.require(id).share?.id, share.id);
  assert.equal(plain.shares.size, [...plain.shares.values()].filter((s) => s.status !== 'pending').length, 'no new share was made');
  await call(SHARES_ROUTES.stop, { id, site: 'older' });
});

test('removing a site: built-in ones never; one with snapshots on it only after they stop; a live one as remote remove', async () => {
  assert.equal((await call(SITES_ROUTES.remove, { site: 'official' })).code, 'invalid_argument');
  assert.equal((await call(SITES_ROUTES.remove, { site: 'local' })).code, 'invalid_argument');
  const id = artifact('On older');
  assert.equal((await call<SharesView>(SHARES_ROUTES.start, { id, site: 'older' })).code, undefined);
  const refused = await call(SITES_ROUTES.remove, { site: 'older' });
  assert.equal(refused.code, 'conflict');
  assert.match(String(refused.message), new RegExp(id));
  await call(SHARES_ROUTES.stop, { id, site: 'older' });
  const removed = await call<SitesView & { unlinked: string[] }>(SITES_ROUTES.remove, { site: 'older' });
  assert.equal(removed.code, undefined, JSON.stringify(removed));
  assert.ok(!removed.sites.some((s) => s.id === 'older'));
  assert.equal(saved().sharing.sites.older, undefined);
  // Live: what is published there is left local only with force.
  const everywhere = daemon.store.list().find((r) => r.title === 'Everywhere')!.id;
  assert.equal(daemon.store.require(everywhere).remote?.name, 'lab');
  assert.equal((await call(SITES_ROUTES.remove, { site: 'lab' })).code, 'conflict');
  const gone = await call<SitesView & { unlinked: string[] }>(SITES_ROUTES.remove, { site: 'lab', force: true });
  assert.deepEqual(gone.unlinked, [everywhere]);
  assert.equal(daemon.store.require(everywhere).remote ?? null, null);
  assert.ok(!gone.sites.some((s) => s.id === 'lab'));
});

test('the settings: older keys read, a project\'s sharing never; config takes the old and new keys', async () => {
  // A project's settings file cannot set sharing.
  assert.ok(projectSettingsOf({ sharing: { enabled: false }, share: { enabled: false } }).ignored.includes('sharing'));
  // config: the new keys, and the older ones written as them.
  let run = await cli(['config', 'set', 'sharing.defaultSite', 'team']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(saved().sharing.defaultSite, 'team');
  run = await cli(['config', 'set', 'sharing.defaultSite', 'local']);
  assert.equal(run.code, 1);
  run = await cli(['config', 'set', 'sharing.autoShare', 'sometimes']);
  assert.equal(run.code, 1);
  run = await cli(['config', 'set', 'share.enabled', 'false']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(saved().sharing.enabled, false);
  assert.equal(saved().share?.enabled, undefined);
  run = await cli(['config', 'get', 'sharing.enabled']);
  assert.match(run.stdout, /false/);
  run = await cli(['config', 'unset', 'share.enabled']);
  assert.equal(saved().sharing.enabled, undefined);
  // share.endpoint makes its address the default site: an existing one by its address.
  run = await cli(['config', 'set', 'share.endpoint', modern.origin]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(saved().sharing.defaultSite, 'team');
  run = await cli(['config', 'get', 'share.endpoint']);
  assert.equal(run.stdout.trim(), modern.origin);
  assert.equal(daemon.sites.defaultSnapshotEndpoint(), modern.origin);
});

test('the command line: site list | status | default | disable | enable, share --site, and the agent refusals', async () => {
  let run = await cli(['site', 'list']);
  assert.equal(run.code, 0, run.stderr);
  const lines = run.stdout.trim().split('\n');
  assert.match(lines[0]!, /^local\tThis network\t\(this computer\)\tready/);
  assert.match(lines[1]!, /^official\t/);
  assert.ok(lines.some((l) => /^team\tTeam Share\t.*\tdefault$/.test(l)), run.stdout);
  run = await cli(['site', 'list', '--json']);
  assert.equal((JSON.parse(run.stdout) as SitesView).defaultSite, 'team');
  run = await cli(['site', 'status', 'team']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /team: Team Share .*the default site/);
  assert.match(run.stdout, /Signed in as Pat/);
  run = await cli(['site', 'status', 'nowhere']);
  assert.equal(run.code, 1);
  // share --site: the snapshot, asked first unless --yes.
  const id = artifact('From the command line');
  run = await cli(['share', id, '--site', 'team']);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /Nothing was shared: there is no terminal to ask at/);
  run = await cli(['share', id, '--site', 'team', '--yes']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Shared on team\./);
  assert.equal(daemon.store.require(id).share?.endpoint, modern.origin);
  run = await cli(['share', id, '--status', '--site', 'team']);
  assert.match(run.stdout, /team\tsnapshot\tshared\thttp/);
  run = await cli(['share', 'list', '--site', 'team']);
  assert.match(run.stdout, new RegExp(`team\\tsnapshot\\t.*\\t${id}`));
  // The older spelling: the share service, its output as it was.
  run = await cli(['share', id, '--status']);
  assert.match(run.stdout, new RegExp(`^${id} is shared: `));
  // Inside an agent session: refused here, with the person's command to run.
  for (const args of [
    ['site', 'add', 'https://x.example'],
    ['site', 'remove', 'team'],
    ['site', 'default', 'official'],
    ['site', 'disable', 'team'],
    ['site', 'login', 'team'],
    ['share', id, '--stop', '--site', 'team'],
    ['share', id, '--update', '--site', 'team'],
    ['share', artifact('Agent'), '--site', 'local'],
  ]) {
    run = await cli(args, { CLAUDECODE: '1' });
    assert.equal(run.code, 1, args.join(' '));
    assert.match(run.stderr, /is the person's decision, and this command runs inside an agent session/, args.join(' '));
  }
  // Reading is not.
  run = await cli(['site', 'list'], { CLAUDECODE: '1' });
  assert.equal(run.code, 0, run.stderr);
  run = await cli(['share', id, '--status', '--site', 'team'], { CLAUDECODE: '1' });
  assert.equal(run.code, 0, run.stderr);
  // The person: stop, disable and enable.
  run = await cli(['share', id, '--stop', '--site', 'team']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(daemon.store.require(id).share ?? null, null);
  run = await cli(['site', 'disable', 'team']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /team is turned off\./);
  run = await cli(['site', 'enable', 'team']);
  assert.equal(run.code, 0, run.stderr);
  run = await cli(['site', 'default', '--clear']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /No default site|The default site is official/);
  // No token in any answer or log line.
  assert.ok(!/oat_[A-Za-z0-9]/.test(log()), 'no device token in the log');
});

test('what sites offer survives a restart, without the network', async () => {
  daemon.close();
  await modern.close();
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
  const view = await call<SitesView>(SITES_ROUTES.list);
  const team = view.sites.find((s) => s.id === 'team')!;
  // Read from site-offers.json: its own name, and what this account may do there.
  assert.equal(team.name, 'Team Share');
  assert.deepEqual(team.caps.snapshot?.roles, ['viewer', 'commenter']);
  // Read again now: offline, and what was known is kept.
  const fresh = await call<SitesView>(SITES_ROUTES.list, undefined, { fresh: '1' });
  const offline = fresh.sites.find((s) => s.id === 'team')!;
  assert.equal(offline.state, 'offline');
  assert.equal(offline.name, 'Team Share');
  await until(() => true, 10);
});

test('install presets: OPEN_ARTIFACTS_DEFAULT_SITE, and OPEN_ARTIFACTS_OFFICIAL_SITE=0 locks the official site off', async () => {
  const { readPreset } = await import('../src/preset.ts');
  const { SiteRegistry } = await import('../src/sites.ts');
  const preset = readPreset({ OPEN_ARTIFACTS_DEFAULT_SITE: 'b', OPEN_ARTIFACTS_OFFICIAL_SITE: 'off' });
  assert.equal(preset.defaultSite, 'b');
  assert.equal(preset.officialSite, false);
  assert.equal(readPreset({ OPEN_ARTIFACTS_OFFICIAL_SITE: '1' }).officialSite, undefined);
  let settings: Record<string, any> = { sharing: { sites: { a: { url: 'https://a.example', addedAt: '2026-01-01T00:00:00Z' }, b: { url: 'https://b.example', addedAt: '2026-01-02T00:00:00Z' } } } };
  const saves: unknown[] = [];
  const registry = new SiteRegistry({
    settings: () => settings as never,
    store: { list: () => [] } as never,
    link: { remotes: { list: () => ({}), get: () => undefined }, presetProblem: null, pendingSignIn: () => null } as never,
    webShare: { signedInUser: () => null, pendingSignIn: () => null } as never,
    preset: () => preset,
    save: (patch) => void saves.push(patch),
    sharedOnLan: () => false,
    log: () => undefined,
    officialUrl: 'https://official.example',
  });
  const official = registry.get('official')!;
  assert.equal(official.enabled, false);
  assert.equal(official.lockedOff, true);
  assert.deepEqual(registry.entries().map((e) => e.id), ['local', 'official', 'a', 'b']);
  // The preset's default while the person chose nothing; the official site is off, so not it.
  assert.equal(registry.defaultId(), 'b');
  assert.throws(() => registry.setSite('official', { enabled: true }), /set up without the official site/);
  assert.equal(saves.length, 0);
  // The person's choice, even "none", wins over the preset; with two sites on and the official one off, none is used.
  settings = { sharing: { ...settings.sharing, defaultSite: '' } };
  assert.equal(registry.defaultId(), null);
  const view = await registry.list();
  assert.equal(view.sites.find((s) => s.id === 'official')!.preset, true);
});
