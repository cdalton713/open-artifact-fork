/**
 * When a snapshot's link expires, from the command line and through the daemon's routes, against two fake share
 * services: one whose discovery document says it ends links (`snapshot.expires`, 30 days at most) and an older one that
 * does not. `--expires <n>h|<n>d|never` on a first share and on a shared one, with `--site` and without; what the
 * command says of it (the question, the status, the lists); what it refuses; the same in an agent session; the site's
 * card (`shares.get`) and the artifact's view; and copying from a link that has expired.
 */

import { tempDir } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LIBRARY_ROUTES, SHARES_ROUTES, SITES_ROUTES, type ArtifactView, type DaemonState, type SharesView, type SiteSignInResult, type SiteSignInStart } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const DAY = 86_400;
let modern: FakeShareServer;
let older: FakeShareServer;
let daemon: Daemon;
let state: DaemonState;

const cli = (args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> => runTestCli(args, { env });

function artifact(title: string): string {
  const root = tempDir('open-artifacts-cli-expiry-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  return daemon.store.create({ root, type: 'slides', title }).id;
}

const about = (iso: string | null | undefined, seconds: number): void => {
  assert.ok(Math.abs(Date.parse(iso ?? '') - (Date.now() + seconds * 1000)) < 120_000, `${iso} is not about ${seconds} s from now`);
};

type Answer<T> = T & { code?: string; message?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>): Promise<Answer<T>> => api<Answer<T>>(state, name, body, query ? { query } : {});

async function signIn(site: string, route: string, body: unknown, fake: FakeShareServer): Promise<void> {
  const started = await call<SiteSignInStart>(route, body);
  assert.equal(started.code, undefined, JSON.stringify(started));
  assert.ok(fake.approve());
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
}

before(async () => {
  const discovery = (expires?: unknown) => (origin: string) => ({
    open_artifacts: 1,
    site: { name: 'Team Share', account_url: `${origin}/account` },
    snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, ...(expires ? { expires } : {}) },
  });
  modern = await startFakeShareServer({ expiry: { max: 30 * DAY }, discovery: discovery({ max: 30 * DAY }) });
  older = await startFakeShareServer({ discovery: discovery() });
  process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = modern.origin;
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
  await signIn('official', SITES_ROUTES.signIn, { site: 'official', browse: false }, modern);
  await signIn('older', SITES_ROUTES.add, { url: older.origin, name: 'older', browse: false }, older);
});

after(async () => {
  daemon?.close();
  delete process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL;
  await modern?.close();
  await older?.close();
});

test('a first share with --expires: the question says when, the link ends then, and the status and the list say it', async () => {
  const id = artifact('Launch plan');
  const asked = await cli(['share', id, '--expires', '36h']);
  assert.equal(asked.code, 1);
  assert.match(asked.stderr, /Its link ends by itself 36 hours after it is shared\./);
  assert.match(asked.stderr, new RegExp(`open-artifacts share ${id} --expires 36h --yes`));
  assert.equal(daemon.store.require(id).share ?? null, null);

  const shared = await cli(['share', id, '--expires', '36h', '--yes']);
  assert.equal(shared.code, 0, shared.stderr);
  assert.match(shared.stdout, /^Its link ends by itself at \d{4}-\d\d-\d\d \d\d:\d\d /m);
  about(daemon.store.require(id).share?.expires_at, 36 * 3600);
  assert.match((await cli(['share', 'list'])).stdout, /\tlive until \d{4}-\d\d-\d\d \d\d:\d\d\tLaunch plan\t/);

  const view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  const card = view.sites.find((c) => c.site.id === 'official')!;
  assert.deepEqual(card.site.caps.snapshot?.expires, { max: 30 * DAY });
  assert.equal(card.target?.expires_at, daemon.store.require(id).share?.expires_at);
  const listed = await call<{ artifacts: ArtifactView[] }>(LIBRARY_ROUTES.artifacts);
  assert.equal(listed.artifacts.find((a) => a.id === id)?.webShare?.expires_at, card.target?.expires_at);
});

test('--expires on a shared artifact changes only its end; never takes it away', async () => {
  const id = artifact('Roadmap');
  assert.equal((await cli(['share', id, '--yes'])).code, 0);
  const url = daemon.store.require(id).share!.url;
  let run = await cli(['share', id, '--expires', '7d']);
  assert.equal(run.code, 0, run.stderr);
  about(daemon.store.require(id).share?.expires_at, 7 * DAY);
  assert.equal(daemon.store.require(id).share?.url, url);
  run = await cli(['share', id, '--expires', 'never']);
  assert.equal(run.code, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /ends by itself/);
  assert.equal(daemon.store.require(id).share?.expires_at, undefined);

  // The same by the site's name.
  run = await cli(['share', id, '--site', 'official', '--expires', '2d']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /^Its link ends by itself 2 days from now\.$/m);
  assert.match(run.stdout, /\tends \d{4}-\d\d-\d\d \d\d:\d\d/);
  about(daemon.store.require(id).share?.expires_at, 2 * DAY);
  assert.match((await cli(['share', 'list', '--site', 'official'])).stdout, /\(ends \d{4}-\d\d-\d\d \d\d:\d\d\)\tRoadmap\t/);
});

test('a first share on a named site takes --expires with its other options', async () => {
  const id = artifact('Handbook');
  const run = await cli(['share', id, '--site', 'official', '--no-copy', '--expires', '30d', '--auto', 'on', '--yes']);
  assert.equal(run.code, 0, run.stderr);
  const share = daemon.store.require(id).share!;
  about(share.expires_at, 30 * DAY);
  assert.equal(share.allow_copy, false);
  assert.equal(share.auto, true);
  assert.equal((await cli(['share', id, '--auto', 'off'])).code, 0);
  assert.equal(daemon.store.require(id).share?.expires_at, share.expires_at, 'another setting leaves it as it was');
});

test('what is not a time, more than the site takes, a site that ends no link, a share that is not a snapshot: refused, nothing shared', async () => {
  const id = artifact('Notes');
  for (const [value, said] of [
    ['7', /a number of hours \(12h\) or days \(7d\) from now, or never, not 7\./],
    ['30m', /not 30m/],
    ['0d', /not 0d/],
    ['3651d', /from 1 hour to 3650 days, or never/],
  ] as const) {
    const run = await cli(['share', id, '--expires', value, '--yes']);
    assert.equal(run.code, 1, value);
    assert.match(run.stderr, said);
  }
  const long = await cli(['share', id, '--expires', '31d', '--yes']);
  assert.equal(long.code, 1);
  assert.match(long.stderr, /after 30 days at most/);
  const none = await cli(['share', id, '--site', 'older', '--expires', '1d', '--yes']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /cannot end a link by itself/);
  const local = await cli(['share', id, '--site', 'local', '--expires', '1d']);
  assert.equal(local.code, 1);
  assert.match(local.stderr, /Only the link of a snapshot can end by itself/);
  const status = await cli(['share', id, '--status', '--expires', '1d']);
  assert.equal(status.code, 1);
  assert.equal(daemon.store.require(id).share ?? null, null);
  assert.equal(older.shares.size, 0);
  // The route refuses the same, whoever asks it.
  const raw = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', expires_in: '1d' });
  assert.equal(raw.code, 'invalid_argument');
  // Without a time the older site shares as before.
  assert.equal((await cli(['share', id, '--site', 'older', '--yes'])).code, 0);
});

test('a site that ends links since it was last read is asked again before a time is refused', async () => {
  const id = artifact('Agenda');
  const site = daemon as unknown as { sites: { snapshotExpiry(endpoint: string): Promise<unknown> } };
  const before = older.requests.filter((q) => q.path === '/.well-known/open-artifacts').length;
  assert.equal(await site.sites.snapshotExpiry(older.origin), null);
  assert.ok(older.requests.filter((q) => q.path === '/.well-known/open-artifacts').length > before);
  assert.equal(daemon.store.require(id).share ?? null, null);
});

test('in an agent session changing when a link expires is the person’s, as the other settings are', async () => {
  const id = artifact('Budget');
  assert.equal((await cli(['share', id, '--yes'])).code, 0);
  const run = await cli(['share', id, '--expires', 'never'], { CLAUDECODE: '1' });
  assert.equal(run.code, 1);
  assert.match(run.stderr, /is the person's decision/);
  assert.match(run.stderr, /--expires never/);
});

test('an expired link: the status says so, the update refuses with what to do, and copying from it says it expired', async () => {
  const id = artifact('Quarterly plan');
  assert.equal((await cli(['share', id, '--expires', '1h', '--yes'])).code, 0);
  const share = daemon.store.require(id).share!;
  modern.runOut(share.id);
  const copied = await cli(['import', `${share.url}/copy`]);
  assert.equal(copied.code, 1);
  assert.match(copied.stderr, /has expired, so it cannot be copied/);
  const status = await cli(['share', id, '--status']);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /is not shared to the web\.\nIts link \S+ has expired\. Sharing it again gives a new link\./);
  const update = await cli(['share', id, '--update']);
  assert.equal(update.code, 1);
  const site = await cli(['share', id, '--site', 'official', '--status']);
  assert.match(site.stdout, /official\tended \(expired\)\t/);
  assert.match((await cli(['share', 'list', '--all'])).stdout, /\texpired\tQuarterly plan\t/);
});
