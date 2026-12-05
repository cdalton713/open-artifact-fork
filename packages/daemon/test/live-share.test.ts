/**
 * Changing a live share's access from this computer (`shares.ts`, `link.ts`), against fake Link hosts:
 *
 * - `ShareSiteView.manage`: `here` (the site has `link.share`, the token the `share` scope), `reconnect` (the route,
 *   not the scope: connected before the site offered it), `site` (no route);
 * - with `here`: the card's real general access, widest link role, links and people, and `sharing`; a slow site never
 *   holds the panel up;
 * - `shares.settings { sharing }` and `shares.start { access, role }` through `link.share`, the site's refusals passed
 *   on with their code and sentence, and refused inside an agent's session;
 * - connecting again (`sites.signin` on a connected site): `reconnect: 'share'`, the published artifacts stay linked,
 *   a cancelled or refused approval leaves the old token, and `open-artifacts site login` says why it asks again.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { SHARES_ROUTES, SITES_ROUTES, type DaemonState, type SharesView, type ShareSiteView, type SiteSignInResult, type SiteSignInStart, type SitesView } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { FakeHost } from './fake-host.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

let lab: FakeHost;
let old: FakeHost;
let before_: FakeHost;
let daemon: Daemon;
let state: DaemonState;

type Answer<T> = T & { code?: string; message?: string; fix?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<Answer<T>> =>
  api<Answer<T>>(state, name, body, { ...(query ? { query } : {}), ...(headers ? { headers } : {}) });

const AGENT = { 'X-Open-Artifacts-Agent': 'claude-code%20session%20s1' };

const log = (): string => readFileSync(join(files.logs(), 'daemon.log'), 'utf8');
const remotes = (): Record<string, { refreshToken?: string | null }> => JSON.parse(readFileSync(files.remotes(), 'utf8')).remotes;

function artifact(title: string): string {
  const root = tempDir('open-artifacts-live-share-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  return daemon.store.create({ root, type: 'slides', title }).id;
}

/** Adds a live site and approves its sign-in at the fake host. */
async function addSite(host: FakeHost, name: string): Promise<void> {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: host.url, name, browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await until(() => !!host.lastDevice());
  host.lastDevice()!.state = 'approved';
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: name, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
}

const card = (view: SharesView, site: string): ShareSiteView => [...view.sites, ...view.lingering].find((c) => c.site.id === site)!;

before(async () => {
  lab = await new FakeHost().start();
  lab.share = true;
  old = await new FakeHost().start();
  before_ = await new FakeHost().start();
  before_.share = true;
  // Connected before the site offered sharing: its approval gave the `link` scope only.
  before_.deviceScopes = ['link'];
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
  await addSite(lab, 'lab');
  await addSite(old, 'old');
  await addSite(before_, 'before');
});

after(async () => {
  daemon?.close();
  lab?.close();
  old?.close();
  before_?.close();
});

test('where a live share is managed: here, reconnect or on the site', async () => {
  const onLab = artifact('On lab');
  const onOld = artifact('On old');
  const onBefore = artifact('On before');
  assert.equal((await call(SHARES_ROUTES.start, { id: onLab, site: 'lab' })).code, undefined);
  assert.equal((await call(SHARES_ROUTES.start, { id: onOld, site: 'old' })).code, undefined);
  assert.equal((await call(SHARES_ROUTES.start, { id: onBefore, site: 'before' })).code, undefined);

  const here = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id: onLab }), 'lab');
  assert.equal(here.manage, 'here');
  assert.ok(here.sharing?.cloud, 'the site sharing state');
  assert.equal(here.target?.access, 'restricted');
  assert.deepEqual(Object.keys(here.target?.links ?? {}).sort(), ['commenter', 'editor', 'viewer']);
  assert.equal(here.target?.people, 0);
  assert.equal(here.target?.role, undefined);

  const site = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id: onOld }), 'old');
  assert.equal(site.manage, 'site');
  assert.equal(site.sharing, undefined);
  assert.equal(site.target?.links, undefined);

  const reconnect = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id: onBefore }), 'before');
  assert.equal(reconnect.manage, 'reconnect');
  assert.equal(reconnect.sharing, undefined);
  const sites = await call<SitesView>(SITES_ROUTES.list);
  assert.equal(sites.sites.find((s) => s.id === 'before')?.reconnect, true);
  assert.equal(sites.sites.find((s) => s.id === 'lab')?.reconnect, undefined);
  assert.equal(sites.sites.find((s) => s.id === 'old')?.reconnect, undefined);
});

test('reading and changing access, links and members from here', async () => {
  const id = artifact('Changed here');
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'lab' })).code, undefined);
  let view = await call<SharesView>(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { access: 'link', links: { commenter: true } } });
  assert.equal(view.code, undefined, JSON.stringify(view));
  let target = card(view, 'lab').target!;
  assert.equal(target.access, 'link');
  assert.equal(target.role, 'commenter');
  assert.match(target.url ?? '', /\/s\/[0-9a-f]+$/, 'the link to give people');
  assert.equal(lab.sharing.get(id)?.access, 'link');
  assert.equal(lab.sharing.get(id)?.links.commenter?.on, true);

  view = await call<SharesView>(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { members: { 'email:bo@example.com': 'editor', 'user:u_ann': 'viewer' } } });
  target = card(view, 'lab').target!;
  assert.equal(target.people, 2);
  assert.deepEqual(card(view, 'lab').sharing?.cloud?.members.map((m) => m.id).sort(), ['email:bo@example.com', 'user:u_ann']);

  // A guest who joined through the commenter link, then removed from here.
  const guest = lab.addGuest(id, 'commenter', 'Cy');
  view = await call<SharesView>(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { members: { 'user:u_ann': null } } });
  assert.equal(card(view, 'lab').target!.people, 2, 'one member and one guest');
  view = await call<SharesView>(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { guests: { [guest]: null }, access: 'restricted' } });
  target = card(view, 'lab').target!;
  assert.equal(target.people, 1);
  assert.equal(target.access, 'restricted');
  assert.equal(target.url, daemon.store.require(id).remote!.url, 'restricted: its address on the site');

  // The list's summary is the site's last answer, and never a link's token.
  const listed = await call<{ shares: Array<{ artifact: string | null; target: { url: string | null; access: string } }> }>(SHARES_ROUTES.list, undefined, { site: 'lab' });
  const mine = listed.shares.find((s) => s.artifact === id)!;
  assert.equal(mine.target.access, 'restricted');
  assert.doesNotMatch(mine.target.url ?? '', /\/s\//);
  assert.match(log(), new RegExp(`audit: its sharing on lab for ${id} on lab, asked by`));
});

test("the site's refusals are passed on with their code and sentence", async () => {
  const id = artifact('Refused');
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'lab' })).code, undefined);
  lab.publicAccess = false;
  lab.linkMaxRole = 'commenter';
  try {
    let answer = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { access: 'public' } });
    assert.equal(answer.code, 'not_granted');
    assert.equal(answer.message, 'This host does not allow public artifacts.');
    answer = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { links: { editor: true } } });
    assert.equal(answer.code, 'not_granted');
    assert.equal(answer.message, 'Links on this host give at most commenter.');
    answer = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { members: { 'user:u_kim': 'editor' } } });
    assert.equal(answer.code, 'invalid_argument');
    assert.equal(answer.message, 'The owner is not a member: they always have access.');
    answer = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { guests: { g_none: null } } });
    assert.equal(answer.code, 'not_found');
    assert.equal(answer.message, 'No guest g_none.');
    answer = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { members: { 'nobody:x': 'viewer' } } });
    assert.equal(answer.code, 'invalid_argument');
    // Nothing changed on the site.
    assert.equal(lab.sharing.get(id)?.access ?? 'restricted', 'restricted');
  } finally {
    lab.publicAccess = true;
    lab.linkMaxRole = 'editor';
  }
  // This network's sharing is not a site's.
  assert.equal((await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { lan: true } })).code, 'invalid_argument');
  // Inside an agent's session: the person's decision.
  const agent = await call(SHARES_ROUTES.settings, { id, site: 'lab', sharing: { access: 'link' } }, undefined, AGENT);
  assert.equal(agent.code, 'not_granted');

  // A site without the route, and one whose token lacks the scope.
  const onOld = artifact('Old site');
  assert.equal((await call(SHARES_ROUTES.start, { id: onOld, site: 'old' })).code, undefined);
  assert.equal((await call(SHARES_ROUTES.settings, { id: onOld, site: 'old', sharing: { access: 'link' } })).code, 'unsupported');
  const onBefore = artifact('Before');
  assert.equal((await call(SHARES_ROUTES.start, { id: onBefore, site: 'before' })).code, undefined);
  const missing = await call(SHARES_ROUTES.settings, { id: onBefore, site: 'before', sharing: { access: 'link' } });
  assert.equal(missing.code, 'scope_missing');
  assert.match(missing.fix ?? '', /open-artifacts site login before/);
});

test('shares.start with access and role: published, then one change; refused before publishing where it cannot be done', async () => {
  const id = artifact('Start with access');
  const view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'lab', access: 'link', role: 'editor' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  const target = card(view, 'lab').target!;
  assert.equal(target.access, 'link');
  assert.equal(target.role, 'editor');
  assert.equal(lab.sharing.get(id)?.links.editor?.on, true);
  assert.equal(lab.shareChanges.filter((c) => c.id === id).length, 1, 'one change');

  const pub = artifact('Start public');
  assert.equal(card(await call<SharesView>(SHARES_ROUTES.start, { id: pub, site: 'lab', access: 'public' }), 'lab').target?.access, 'public');

  const onOld = artifact('Not on old');
  assert.equal((await call(SHARES_ROUTES.start, { id: onOld, site: 'old', access: 'link' })).code, 'unsupported');
  assert.equal(daemon.store.require(onOld).remote ?? null, null, 'not published');
  const onBefore = artifact('Not on before');
  assert.equal((await call(SHARES_ROUTES.start, { id: onBefore, site: 'before', role: 'viewer' })).code, 'scope_missing');
  assert.equal(daemon.store.require(onBefore).remote ?? null, null, 'not published');
});

test('a slow site never holds up the Share panel', async () => {
  const id = artifact('Slow');
  lab.shareDelayMs = 6000;
  try {
    assert.equal((await call(SHARES_ROUTES.start, { id, site: 'lab' })).code, undefined);
    const started = Date.now();
    const view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
    assert.ok(Date.now() - started < 3500, `answered in ${Date.now() - started} ms`);
    const slow = card(view, 'lab');
    assert.equal(slow.manage, 'here');
    assert.equal(slow.sharing, undefined);
    assert.equal(slow.target?.access, 'restricted');
    // The read went on: once the site answers, the panel has it.
    await until(async () => card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'lab').sharing, 12_000);
  } finally {
    lab.shareDelayMs = 0;
  }
});

test('connecting again: published artifacts stay linked; a cancelled or refused approval keeps the old token', async () => {
  const id = artifact('Kept linked');
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'before' })).code, undefined);
  const remoteName = daemon.sites.require('before').remote!;
  const tokenBefore = remotes()[remoteName]?.refreshToken;
  assert.ok(tokenBefore);

  // Cancelled: nothing changes.
  let started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'before', browse: false });
  assert.equal(started.reconnect, 'share');
  assert.equal((await call<{ cancelled: boolean }>(SITES_ROUTES.addCancel, { site: 'before' })).cancelled, true);
  assert.equal(remotes()[remoteName]?.refreshToken, tokenBefore);
  assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'before').manage, 'reconnect');

  // Refused: nothing changes either.
  started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'before', browse: false });
  await until(() => before_.lastDevice()?.state === 'pending');
  before_.lastDevice()!.state = 'denied';
  const refused = await call(SITES_ROUTES.addWait, { site: 'before', ms: 5000 });
  assert.ok(refused.code, JSON.stringify(refused));
  assert.equal(remotes()[remoteName]?.refreshToken, tokenBefore);
  assert.equal(daemon.store.require(id).remote?.name, remoteName);

  // Approved, now with the scope: a new token, the artifact still linked, managed here.
  before_.deviceScopes = ['link', 'share'];
  try {
    started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'before', browse: false });
    assert.equal(started.reconnect, 'share');
    await until(() => before_.lastDevice()?.state === 'pending');
    before_.lastDevice()!.state = 'approved';
    let result: Answer<SiteSignInResult>;
    do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: 'before', ms: 5000 });
    while (result.status === 'pending');
    assert.equal(result.status, 'done', JSON.stringify(result));
    assert.notEqual(remotes()[remoteName]?.refreshToken, tokenBefore);
    assert.equal(daemon.store.require(id).remote?.name, remoteName);
    assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'before').manage, 'here');
    assert.equal((await call<SitesView>(SITES_ROUTES.list)).sites.find((s) => s.id === 'before')?.reconnect, undefined);
    // Another sign-in now asks nothing new.
    started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'before', browse: false });
    assert.equal(started.reconnect, undefined);
    await call(SITES_ROUTES.addCancel, { site: 'before' });
  } finally {
    before_.deviceScopes = ['link'];
  }
});

test('open-artifacts site login says it asks again so sharing can be changed from here', async () => {
  // A fresh connection without the scope.
  const fresh = await new FakeHost().start();
  fresh.share = true;
  fresh.deviceScopes = ['link'];
  try {
    await addSite(fresh, 'fresh');
    fresh.deviceScopes = ['link', 'share'];
    const child = spawn(process.execPath, [BIN, 'site', 'login', 'fresh', '--no-browser'], {
      env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, OPEN_ARTIFACTS_BROWSER: 'none' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const devices = fresh.devices.size;
    await until(() => fresh.devices.size > devices && fresh.lastDevice()?.state === 'pending', 30_000);
    fresh.lastDevice()!.state = 'approved';
    const code = await new Promise<number | null>((done) => child.on('close', done));
    assert.equal(code, 0, stderr);
    assert.match(stderr, /approve this computer again so it can/);
    assert.match(stdout, /sharing can be changed from this computer now/);
  } finally {
    fresh.close();
  }
});
