/**
 * Collections (`collections.ts`), through the daemon's `collections.*` routes, against the fake share service with
 * collections (`e2e/lib/fake-share-server.mjs`) and one without:
 *
 * - the store: `collections.json`, ids, cleaned titles, the limits, items, sections, cover, delete;
 * - the views: each item's summary (`null` when gone or in the trash), what a source suggests, `follow: auto`;
 * - the agent's rules: sharing, `follow auto` and changing a shared one refused; an add to a shared one waits;
 * - sharing: uploads with no page of their own, reuse, the list, re-sending what changed, the revoked members
 *   forgotten, a member's own link given and taken, stopping a member, the shared settings, the trash, stopping the
 *   collection, the quota, a site without collections, a share that ended elsewhere;
 * - `ShareTarget.collections`, and `Artifact list` naming the collections.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  COLLECTION_ID,
  COLLECTIONS_ROUTES,
  SHARES_ROUTES,
  SITES_ROUTES,
  type CollectionShareFacts,
  type CollectionShareView,
  type CollectionView,
  type DaemonState,
  type SharesView,
  type SiteSignInResult,
  type SiteSignInStart,
} from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

let team: FakeShareServer;
let plain: FakeShareServer;
let daemon: Daemon;
let state: DaemonState;
const project = tempDir('open-artifacts-collections-project-');

type Answer<T> = T & { code?: string; message?: string; fix?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<Answer<T>> =>
  api<Answer<T>>(state, name, body, { ...(query ? { query } : {}), ...(headers ? { headers } : {}) });

const AGENT = { 'X-Open-Artifacts-Agent': 'claude-code%20session%20s1' };
const log = (): string => readFileSync(join(files.logs(), 'daemon.log'), 'utf8');

function artifact(title: string, options: { project?: string; session?: string } = {}): string {
  const root = tempDir('open-artifacts-collection-art-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  const record = daemon.store.create({ root, type: 'slides', title, ...(options.session ? { owner: { harness: 'claude-code', session: options.session, workspace: null } } : {}) });
  return options.project ? daemon.store.update(record.id, { project: options.project, updatedAt: record.updatedAt }).id : record.id;
}

async function addSite(fake: FakeShareServer, name: string): Promise<void> {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: fake.origin, name, browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await until(() => fake.approve());
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: name, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
}

const create = async (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<{ collection: CollectionView }>> => call(COLLECTIONS_ROUTES.create, body, undefined, headers);
const items = (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<{ collection: CollectionView; waiting?: string[] }>> => call(COLLECTIONS_ROUTES.items, body, undefined, headers);
const share = (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<CollectionShareView>> => call(COLLECTIONS_ROUTES.share, body, undefined, headers);
const get = async (id: string): Promise<CollectionView> => (await call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.get, undefined, { id })).collection;
/** The service's page of a share: `/a/<id>`. */
const page = async (fake: FakeShareServer, shareId: string): Promise<number> => (await fetch(`${fake.origin}/a/${shareId}`)).status;

before(async () => {
  process.env.OPEN_ARTIFACTS_SHARE_AUTO_MS = '50';
  team = await startFakeShareServer({
    discovery: (origin: string) => ({
      open_artifacts: 1,
      site: { name: 'Team Share', account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, collections: true },
    }),
  });
  plain = await startFakeShareServer({
    discovery: (origin: string) => ({ open_artifacts: 1, site: { name: 'Plain' }, snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true } }),
  });
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
  await addSite(team, 'team');
  await addSite(plain, 'plain');
});

after(async () => {
  delete process.env.OPEN_ARTIFACTS_SHARE_AUTO_MS;
  daemon?.close();
  await team?.close();
  await plain?.close();
});

test('the store: collections.json, an id, a cleaned title, items, sections, cover, delete', async () => {
  const a = artifact('Alpha');
  const b = artifact('Beta');
  const made = await create({ title: '  Q3\u0007 review\n', description: 'Line one\nLine two', artifacts: [a, `open-artifacts://artifact/${b}`, a] });
  assert.equal(made.code, undefined, JSON.stringify(made));
  const c = made.collection;
  assert.match(c.id, COLLECTION_ID);
  assert.equal(c.title, 'Q3  review');
  assert.equal(c.description, 'Line one\nLine two');
  assert.deepEqual(c.items.map((i) => i.artifact), [a, b]);
  assert.equal(c.follow, 'suggest');
  assert.equal(c.items[0]!.summary?.title, 'Alpha');
  assert.ok(existsSync(files.collections()));
  assert.equal(JSON.parse(readFileSync(files.collections(), 'utf8')).version, 1);
  assert.equal((await create({ title: 'x'.repeat(300) })).collection.title.length, 200);
  assert.equal((await create({ title: '  \u0001 ' })).code, 'invalid_argument');
  assert.equal((await create({ title: 'Nope', artifacts: ['art_nothere'] })).code, 'not_found');

  let view = (await call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.update, { id: c.id, sections: ['Intro', 'Later'], cover: b })).collection;
  assert.deepEqual(view.sections, ['Intro', 'Later']);
  assert.equal(view.cover, b);
  assert.equal((await call(COLLECTIONS_ROUTES.update, { id: c.id, sections: ['A', 'A'] })).code, 'invalid_argument');
  view = (await items({ id: c.id, items: [{ artifact: b, section: 'Later' }, { artifact: a, hidden: true }] })).collection;
  // In the order shown: before the first section, then each section's.
  assert.deepEqual(view.items.map((i) => [i.artifact, i.section ?? null, i.hidden ?? false]), [[a, null, true], [b, 'Later', false]]);
  assert.deepEqual(JSON.parse(readFileSync(files.collections(), 'utf8')).collections.find((x: { id: string }) => x.id === c.id).items.map((i: { artifact: string }) => i.artifact), [a, b], 'kept so');
  assert.equal((await items({ id: c.id, items: [{ artifact: a, section: 'Nowhere' }] })).code, 'invalid_argument');
  assert.equal((await items({ id: c.id, add: [a], remove: [b] })).code, 'invalid_argument', 'one at a time');
  view = (await call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.update, { id: c.id, sections: ['Intro'] })).collection;
  assert.equal(view.items[0]!.section, undefined, 'its section gone: before the first section');
  view = (await items({ id: c.id, remove: [b] })).collection;
  assert.deepEqual(view.items.map((i) => i.artifact), [a]);
  assert.equal(view.cover, undefined, 'the cover went with it');

  const listed = await call<{ collections: CollectionView[] }>(COLLECTIONS_ROUTES.list, undefined, { artifact: a });
  assert.ok(listed.collections.some((x) => x.id === c.id));
  assert.equal((await call(COLLECTIONS_ROUTES.get, undefined, { id: 'col_000000000000' })).code, 'collection_unknown');
  assert.deepEqual(await call(COLLECTIONS_ROUTES.delete, { id: c.id }), { deleted: true });
  assert.equal((await call(COLLECTIONS_ROUTES.get, undefined, { id: c.id })).code, 'collection_unknown');
});

test('views: a missing artifact, what a project suggests, follow auto', async () => {
  const one = artifact('P one', { project });
  // Made in another millisecond: the source's artifacts are in the order they were made.
  await new Promise((done) => setTimeout(done, 5));
  const two = artifact('P two', { project });
  const c = (await create({ title: 'Project', source: { kind: 'project', project } })).collection;
  assert.deepEqual(c.items.map((i) => i.artifact), [one, two], 'every artifact of the source');
  const three = artifact('P three', { project });
  let view = await get(c.id);
  assert.deepEqual(view.suggested.map((s) => s.id), [three]);
  view = (await items({ id: c.id, dismiss: [three] })).collection;
  assert.deepEqual(view.suggested, []);
  view = (await items({ id: c.id, add: [three] })).collection;
  assert.equal(view.items.at(-1)!.artifact, three);

  daemon.store.remove(two);
  view = await get(c.id);
  assert.equal(view.items.find((i) => i.artifact === two)!.summary, null);
  daemon.store.restore(two);

  // A session's collection follows that session.
  const s1 = artifact('S one', { session: 'sess-1' });
  artifact('Other session', { session: 'sess-2' });
  const bySession = (await create({ title: 'Session', source: { kind: 'session', harness: 'claude-code', session: 'sess-1' } })).collection;
  assert.deepEqual(bySession.items.map((i) => i.artifact), [s1]);

  // follow auto: a new artifact of the source is added by itself, with an audit line.
  assert.equal((await call(COLLECTIONS_ROUTES.update, { id: c.id, follow: 'auto' })).code, undefined);
  const four = artifact('P four', { project });
  daemon.collections.created(daemon.store.require(four));
  view = await get(c.id);
  assert.equal(view.items.at(-1)!.artifact, four);
  assert.match(log(), new RegExp(`audit: added ${four} to the collection ${c.id} by itself`));
  // Another project's artifact is not.
  const elsewhere = artifact('Elsewhere', { project: tempDir('open-artifacts-other-project-') });
  daemon.collections.created(daemon.store.require(elsewhere));
  assert.ok(!(await get(c.id)).items.some((i) => i.artifact === elsewhere));
});

test("the agent's rules", async () => {
  const a = artifact('Agent A');
  const b = artifact('Agent B');
  const made = await create({ title: 'By an agent', artifacts: [a] }, AGENT);
  assert.equal(made.code, undefined);
  const id = made.collection.id;
  assert.equal((await create({ title: 'Auto', follow: 'auto', source: { kind: 'project', project } }, AGENT)).code, 'not_granted');
  assert.equal((await call(COLLECTIONS_ROUTES.update, { id, follow: 'auto' }, undefined, AGENT)).code, 'not_granted');
  assert.equal((await items({ id, add: [b] }, AGENT)).collection.items.length, 2, 'shared nowhere: changed');
  assert.equal((await share({ id, site: 'team' }, AGENT)).code, 'not_granted');
  assert.equal((await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' }, undefined, AGENT)).code, 'not_granted');
  assert.equal((await call(COLLECTIONS_ROUTES.shareSettings, { id, site: 'team', auto: true }, undefined, AGENT)).code, 'not_granted');
  // Reads are open.
  assert.equal((await call(COLLECTIONS_ROUTES.shareStatus, undefined, { id }, AGENT)).code, undefined);

  // Shared by the person: an agent's add waits; the rest is refused.
  assert.equal((await share({ id, site: 'team' })).code, undefined);
  const c = artifact('Agent C');
  const waited = await items({ id, add: [c] }, AGENT);
  assert.deepEqual(waited.waiting, [c]);
  assert.ok(!waited.collection.items.some((i) => i.artifact === c));
  assert.deepEqual(waited.collection.suggested.map((s) => s.id), [c]);
  assert.equal((await items({ id, remove: [a] }, AGENT)).code, 'not_granted');
  assert.equal((await items({ id, dismiss: [c] }, AGENT)).code, 'not_granted');
  assert.equal((await items({ id, items: [{ artifact: a }] }, AGENT)).code, 'not_granted');
  assert.equal((await call(COLLECTIONS_ROUTES.update, { id, title: 'Renamed' }, undefined, AGENT)).code, 'not_granted');
  assert.equal((await call(COLLECTIONS_ROUTES.delete, { id }, undefined, AGENT)).code, 'collection_shared');
  assert.equal((await call(COLLECTIONS_ROUTES.delete, { id })).code, 'collection_shared');
  // The person adds it.
  assert.ok((await items({ id, add: [c] })).collection.items.some((i) => i.artifact === c));
  assert.deepEqual((await get(id)).suggested, []);
  await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' });
});

test('sharing a collection: uploads with no page of their own, reuse, the list, what changed, members', async () => {
  const own = artifact('Own link');
  const m1 = artifact('Member one');
  const m2 = artifact('Member two');
  // Shared on its own first: reused as it is.
  assert.equal((await call(SHARES_ROUTES.start, { id: own, site: 'team' })).code, undefined);
  const ownShare = daemon.store.require(own).share!.id;
  const c = (await create({ title: 'Shared one', artifacts: [m1, own, m2] })).collection;
  await call(COLLECTIONS_ROUTES.update, { id: c.id, sections: ['First'], cover: own });

  const facts = await call<CollectionShareFacts>(COLLECTIONS_ROUTES.shareFacts, undefined, { id: c.id, site: 'team' });
  assert.equal(facts.can_share, true, JSON.stringify(facts));
  assert.deepEqual(facts.reused, [own]);
  assert.deepEqual(facts.uploads.map((u) => u.artifact), [m1, m2]);
  assert.deepEqual(facts.places, { needed: 2, left: 99 });
  assert.ok(facts.terms_url);

  let view = await share({ id: c.id, site: 'team' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.progress.team?.phase, 'done');
  const kept = view.collection.shares.team!;
  assert.match(kept.url, /\/c\/[0-9a-f]+$/);
  const remote = team.collections.get(kept.id)!;
  const s1 = daemon.store.require(m1).share!;
  const s2 = daemon.store.require(m2).share!;
  assert.deepEqual(remote.items.map((i) => i.share), [s1.id, ownShare, s2.id], 'in order');
  assert.equal(remote.cover, ownShare);
  assert.equal(s1.visibility, 'collection');
  assert.equal(team.shares.get(s1.id)!.visibility, 'collection');
  assert.equal(await page(team, s1.id), 404, 'no page of its own');
  assert.equal(await page(team, ownShare), 200);
  assert.equal((await fetch(`${kept.url}/${s1.id}`)).status, 200, 'its address inside the collection');
  assert.deepEqual(kept.members, { [m1]: s1.id, [own]: ownShare, [m2]: s2.id });
  const states = Object.fromEntries(view.collection.items.map((i) => [i.artifact, i.shared?.team]));
  assert.equal(states[m1]?.state, 'on');
  assert.equal(states[m1]?.url, `${kept.url}/${s1.id}`);
  assert.equal(states[m1]?.ownLink, false);
  assert.equal(states[own]?.ownLink, true);

  // The Share panel and the list: the collections it is in, and a member's address inside the first.
  let shares = await call<SharesView>(SHARES_ROUTES.get, undefined, { id: m1 });
  let target = shares.sites.find((s) => s.site.id === 'team')!.target!;
  assert.deepEqual(target.collections, [{ id: c.id, title: 'Shared one' }]);
  assert.equal(target.visibility, 'collection');
  assert.equal(target.url, `${kept.url}/${s1.id}`);
  const listed = await daemon.tools.call('Artifact', { action: 'list', scope: 'all' }, { harness: 'claude-code', session: 'lister', workspace: project });
  const row = (listed.artifacts as Array<{ url: string; collections?: Array<{ id: string }> }>).find((a) => a.url.endsWith(m1));
  assert.deepEqual(row?.collections?.map((x) => x.id), [c.id]);

  // Re-sharing sends what changed: one new artifact is uploaded, the list is put again.
  const m3 = artifact('Member three');
  await items({ id: c.id, add: [m3], section: 'First' });
  const uploadsBefore = team.uploads.length;
  view = await share({ id: c.id, site: 'team' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.collection.shares.team!.id, kept.id, 'the same collection');
  assert.equal(remote.items.length, 4);
  assert.equal(remote.items.at(-1)!.section, 'First');
  assert.ok(team.uploads.length > uploadsBefore);
  assert.ok(team.requests.some((r) => r.method === 'PUT' && /\/collections\/[^/]+\/items$/.test(r.path)));

  // A member given a link of its own, then taken away again.
  shares = await call<SharesView>(SHARES_ROUTES.settings, { id: m1, site: 'team', visibility: 'link' });
  assert.equal(shares.code, undefined, JSON.stringify(shares));
  assert.equal(await page(team, s1.id), 200);
  target = shares.sites.find((s) => s.site.id === 'team')!.target!;
  assert.equal(target.visibility, undefined);
  assert.equal(target.url, s1.url);
  shares = await call<SharesView>(SHARES_ROUTES.stop, { id: m1, site: 'team', keepInCollections: true });
  assert.equal(shares.code, undefined, JSON.stringify(shares));
  assert.equal(await page(team, s1.id), 404);
  assert.equal(daemon.store.require(m1).share?.visibility, 'collection');
  assert.equal((await call(SHARES_ROUTES.stop, { id: m1, site: 'team', keepInCollections: true })).code, 'invalid_argument', 'it has no link of its own');
  // Refused for an artifact in no shared collection.
  const lone = artifact('Lone');
  await call(SHARES_ROUTES.start, { id: lone, site: 'team' });
  assert.equal((await call(SHARES_ROUTES.settings, { id: lone, site: 'team', visibility: 'collection' })).code, 'invalid_argument');

  // Stopping a member altogether: it is hidden in the collection, and no longer a member.
  shares = await call<SharesView>(SHARES_ROUTES.stop, { id: m2, site: 'team' });
  assert.equal(shares.code, undefined);
  assert.equal(team.shares.get(s2.id)!.status, 'revoked');
  view = await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id: c.id });
  assert.equal(view.collection.items.find((i) => i.artifact === m2)!.hidden, true);
  assert.equal(view.collection.shares.team!.members[m2], undefined);
  assert.equal(view.collection.items.find((i) => i.artifact === m2)!.shared?.team?.state, 'left_out');

  // Taking a member with no page of its own out, then sending: the service ends it, and it is forgotten here.
  const s3 = daemon.store.require(m3).share!;
  await items({ id: c.id, remove: [m3] });
  view = await share({ id: c.id, site: 'team' });
  assert.deepEqual(view.collection.shares.team!.members[m3], undefined);
  assert.equal(team.shares.get(s3.id)!.status, 'revoked');
  assert.equal(daemon.store.require(m3).share ?? null, null, 'forgotten in its record');

  // The settings of every member.
  view = await call<CollectionShareView>(COLLECTIONS_ROUTES.shareSettings, { id: c.id, site: 'team', allow_copy: false, auto: true });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(team.shares.get(s1.id)!.allow_copy, false);
  assert.equal(team.shares.get(ownShare)!.allow_copy, false);
  assert.equal(daemon.store.require(m1).share!.auto, true);
  assert.equal(view.collection.shares.team!.auto, true);
  assert.match(log(), new RegExp(`audit: automatic updates on, copying not allowed for the collection ${c.id} on team`));

  // A member in the trash: the list goes again without it, and the service ends it.
  daemon.store.remove(m1);
  await until(() => team.shares.get(s1.id)!.status === 'revoked');
  await until(() => daemon.store.trashed(m1)?.share === null);
  daemon.store.restore(m1);
  assert.equal((await get(c.id)).items.find((i) => i.artifact === m1)!.shared?.team?.state, 'waiting');

  // Stopping the collection: its link goes; members with no page of their own end; one with its own link stays.
  view = await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStop, { id: c.id, site: 'team' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.collection.shares.team, undefined);
  assert.equal(remote.status, 'revoked');
  assert.equal((await fetch(kept.url)).status, 404);
  assert.equal(team.shares.get(ownShare)!.status, 'live');
  assert.equal(daemon.store.require(own).share?.id, ownShare);
  assert.match(log(), new RegExp(`audit: stopped sharing the collection ${c.id} on team`));
  assert.match(log(), new RegExp(`audit: shared the collection ${c.id} on team`));
  // Deleted once shared nowhere.
  assert.deepEqual(await call(COLLECTIONS_ROUTES.delete, { id: c.id }), { deleted: true });
});

test('refusals: a site without collections, the quota, a share that ended elsewhere, another person’s shares', async () => {
  const a = artifact('Refusals A');
  const c = (await create({ title: 'Refusals', artifacts: [a] })).collection;
  assert.equal((await share({ id: c.id, site: 'plain' })).code, 'collections_unsupported');
  assert.equal(daemon.store.require(a).share ?? null, null, 'nothing uploaded');

  // The places the uploads take, and those left (the account allows 100).
  const many = [artifact('Q1'), artifact('Q2'), artifact('Q3')];
  const big = (await create({ title: 'Too many', artifacts: many })).collection;
  const usage = [...team.shares.values()].filter((s) => s.owner !== 'usr_other' && (s.status === 'live' || s.status === 'pending')).length;
  const facts = await call<CollectionShareFacts>(COLLECTIONS_ROUTES.shareFacts, undefined, { id: big.id, site: 'team' });
  assert.deepEqual(facts.places, { needed: 3, left: 100 - usage });

  // Ended elsewhere: a fresh status says so, and the next send makes it anew.
  assert.equal((await share({ id: c.id, site: 'team' })).code, undefined);
  const first = (await get(c.id)).shares.team!;
  team.takeDownCollection(first.id, 'A test.');
  let view = await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id: c.id, fresh: '1' });
  assert.equal(view.collection.shares.team, undefined);
  assert.equal(view.collection.ended?.team?.status, 'removed');
  assert.equal(view.collection.ended?.team?.reason, 'A test.');
  view = await share({ id: c.id, site: 'team' });
  assert.notEqual(view.collection.shares.team!.id, first.id);
  assert.equal(view.collection.ended, undefined);

  // The service lists only the caller's own live shares.
  const token = [...team.tokens.keys()][0]!;
  const foreign = team.addForeignShare();
  const put = await fetch(`${team.origin}/api/v1/collections/${view.collection.shares.team!.id}/items`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ items: [{ share: foreign }] }),
  });
  assert.equal(put.status, 404);
  assert.equal(((await put.json()) as { error: { share: string } }).error.share, foreign);
  await call(COLLECTIONS_ROUTES.shareStop, { id: c.id, site: 'team' });
});

test('the quota is checked before anything goes up', async () => {
  const tight = await startFakeShareServer({
    accountLimits: { shares: 1 },
    discovery: (origin: string) => ({ open_artifacts: 1, site: { name: 'Tight' }, snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, collections: true } }),
  });
  try {
    await addSite(tight, 'tight');
    const c = (await create({ title: 'Tight', artifacts: [artifact('T1'), artifact('T2')] })).collection;
    const refused = await share({ id: c.id, site: 'tight' });
    assert.equal(refused.code, 'quota_exceeded');
    assert.equal(tight.uploads.length, 0);
    const facts = await call<CollectionShareFacts>(COLLECTIONS_ROUTES.shareFacts, undefined, { id: c.id, site: 'tight' });
    assert.equal(facts.can_share, false);
    assert.equal(facts.refusal?.code, 'quota_exceeded');
  } finally {
    await call(SITES_ROUTES.remove, { site: 'tight', force: true });
    await tight.close();
  }
});

test('follow auto on a shared collection with automatic updates: the new artifact goes up by itself', async () => {
  const dir = tempDir('open-artifacts-auto-project-');
  const first = artifact('Auto one', { project: dir });
  const c = (await create({ title: 'Auto shared', source: { kind: 'project', project: dir }, follow: 'auto' })).collection;
  assert.deepEqual(c.items.map((i) => i.artifact), [first]);
  assert.equal((await share({ id: c.id, site: 'team', auto: true })).code, undefined);
  const next = artifact('Auto two', { project: dir });
  daemon.collections.created(daemon.store.require(next));
  await until(async () => (await get(c.id)).shares.team?.members[next], 10_000);
  assert.equal(daemon.store.require(next).share?.visibility, 'collection');
  assert.match(log(), new RegExp(`audit: shared ${next} on team as a member of the collection ${c.id} by itself`));
  await call(COLLECTIONS_ROUTES.shareStop, { id: c.id, site: 'team' });
});
