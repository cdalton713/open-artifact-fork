/**
 * What a collection tells the daemon's pages, and how a shared one is kept up to date (`collections.ts`), against the
 * fake share service with collections (`e2e/lib/fake-share-server.mjs`):
 *
 * - `collections/changed` and `collections/progress` on the Library event stream, for every change and every send;
 * - a person's change to a collection shared with automatic updates sent by itself (an artifact added, shown again,
 *   taken out, hidden), never one shared nowhere or without them, never shared anew; a refusal said in the progress;
 * - `CollectionSiteShare.behind` (the list, the members), not set by `follow` or anything that is not shared;
 * - the contract's details: hidden artifacts in the facts' `skipped`, every failure in the progress, where a
 *   suggestion comes from, one call that renames a section.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import {
  COLLECTIONS_ROUTES,
  SITES_ROUTES,
  type CollectionShareFacts,
  type CollectionShareView,
  type CollectionView,
  type CollectionsLibraryEvent,
  type DaemonState,
  type SiteSignInResult,
  type SiteSignInStart,
} from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

let team: FakeShareServer;
let daemon: Daemon;
let state: DaemonState;
/** What came on the stream; the collections' events among the rest. */
const events: Array<{ type: string; id?: string; site?: string; removed?: boolean; progress?: Extract<CollectionsLibraryEvent, { type: 'collections/progress' }>['progress'] }> = [];
const stop = new AbortController();

type Answer<T> = T & { code?: string; message?: string; fix?: string };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<Answer<T>> =>
  api<Answer<T>>(state, name, body, { ...(query ? { query } : {}), ...(headers ? { headers } : {}) });

const AGENT = { 'X-Open-Artifacts-Agent': 'claude-code%20session%20s1' };

function artifact(title: string, project?: string): string {
  const root = tempDir('open-artifacts-collection-art-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  const record = daemon.store.create({ root, type: 'slides', title });
  return project ? daemon.store.update(record.id, { project, updatedAt: record.updatedAt }).id : record.id;
}

const create = (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<{ collection: CollectionView }>> => call(COLLECTIONS_ROUTES.create, body, undefined, headers);
const update = (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<{ collection: CollectionView }>> => call(COLLECTIONS_ROUTES.update, body, undefined, headers);
const items = (body: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer<{ collection: CollectionView; waiting?: string[] }>> => call(COLLECTIONS_ROUTES.items, body, undefined, headers);
const share = (body: Record<string, unknown>): Promise<Answer<CollectionShareView>> => call(COLLECTIONS_ROUTES.share, body);
const get = async (id: string): Promise<CollectionView> => (await call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.get, undefined, { id })).collection;
const seen = (type: string, id: string): number => events.filter((e) => e.type === type && e.id === id).length;

before(async () => {
  process.env.OPEN_ARTIFACTS_SHARE_AUTO_MS = '50';
  team = await startFakeShareServer({
    discovery: (origin: string) => ({
      open_artifacts: 1,
      site: { name: 'Team Share' },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, collections: true },
    }),
  });
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: team.origin, name: 'team', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await until(() => team.approve());
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site: 'team', ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
  const response = await fetch(`${state.url}/api/open-artifacts.events`, { headers: { authorization: `Bearer ${state.token}` }, signal: stop.signal });
  assert.equal(response.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('');
          if (data) events.push(JSON.parse(data));
        }
      }
    } catch {
      /* aborted */
    }
  })();
});

after(async () => {
  delete process.env.OPEN_ARTIFACTS_SHARE_AUTO_MS;
  stop.abort();
  daemon?.close();
  await team?.close();
});

test('every change of a collection is on the event stream, and a send’s progress too', async () => {
  const a = artifact('Event A');
  const b = artifact('Event B');
  const made = await create({ title: 'Told', artifacts: [a] });
  const id = made.collection.id;
  await until(() => seen('collections/changed', id) >= 1);
  let count = seen('collections/changed', id);
  await update({ id, title: 'Told again' });
  await until(() => seen('collections/changed', id) > count);
  count = seen('collections/changed', id);
  await items({ id, add: [b] });
  await until(() => seen('collections/changed', id) > count);

  // A send: its progress, phase by phase, then the change.
  count = seen('collections/changed', id);
  const sent = await share({ id, site: 'team' });
  assert.equal(sent.code, undefined, JSON.stringify(sent));
  await until(() => events.some((e) => e.type === 'collections/progress' && e.id === id && e.progress?.phase === 'done'));
  const phases = events.filter((e) => e.type === 'collections/progress' && e.id === id).map((e) => e.progress!.phase);
  assert.ok(phases.includes('uploading') && phases.includes('listing'), phases.join());
  assert.ok(events.every((e) => e.type !== 'collections/progress' || e.site === 'team'));
  await until(() => seen('collections/changed', id) > count);
  // The polling route still answers it.
  assert.equal((await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id })).progress.team?.phase, 'done');

  // An agent's add to the shared collection waits for the person: its suggestions changed.
  count = seen('collections/changed', id);
  const c = artifact('Event C');
  assert.deepEqual((await items({ id, add: [c] }, AGENT)).waiting, [c]);
  await until(() => seen('collections/changed', id) > count);

  // A source's new artifact under `suggest`: suggested now.
  const project = tempDir('open-artifacts-events-project-');
  const bySource = (await create({ title: 'By source', source: { kind: 'project', project } })).collection.id;
  count = seen('collections/changed', bySource);
  const fresh = artifact('New in the project', project);
  daemon.collections.created(daemon.store.require(fresh));
  await until(() => seen('collections/changed', bySource) > count);

  // Stopped, then deleted.
  count = seen('collections/changed', id);
  await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' });
  await until(() => seen('collections/changed', id) > count);
  assert.deepEqual(await call(COLLECTIONS_ROUTES.delete, { id }), { deleted: true });
  await until(() => events.some((e) => e.type === 'collections/changed' && e.id === id && e.removed === true));
});

test('shared with automatic updates: an artifact added, hidden or taken out goes there by itself', async () => {
  const a = artifact('Auto A');
  const b = artifact('Auto B');
  const id = (await create({ title: 'Kept up to date', artifacts: [a] })).collection.id;
  assert.equal((await share({ id, site: 'team', auto: true })).code, undefined);
  const remote = () => team.collections.get((daemon.collections.require(id).shares.team!).id)!;
  assert.equal(remote().items.length, 1);

  // Added: uploaded and listed, without a share call.
  await items({ id, add: [b] });
  await until(() => remote().items.length === 2, 10_000);
  const shareOfB = daemon.store.require(b).share!;
  assert.equal(shareOfB.visibility, 'collection');
  assert.equal((await get(id)).shares.team!.behind, false);

  // Hidden: out of the shared list; shown again: back in.
  const hide = (hidden: boolean) => items({ id, items: [{ artifact: a }, { artifact: b, hidden }] });
  await hide(true);
  await until(() => remote().items.length === 1 && remote().items[0]!.share === daemon.store.require(a).share!.id, 10_000);
  await hide(false);
  await until(() => remote().items.length === 2, 10_000);

  // Taken out: out of the list. (Hidden, it had left its last collection there: it was uploaded again since.)
  assert.notEqual(daemon.store.require(b).share!.id, shareOfB.id);
  await items({ id, remove: [a] });
  await until(() => remote().items.length === 1 && remote().items[0]!.share === daemon.store.require(b).share?.id, 10_000);

  // Nothing to send for a change of follow.
  const puts = team.requests.filter((r) => r.method === 'PUT').length;
  await update({ id, follow: 'off' });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(team.requests.filter((r) => r.method === 'PUT').length, puts);

  // Refused before anything goes (sharing turned off): said in the progress, nothing shared anew.
  const c = artifact('Auto C');
  assert.equal((await call(SITES_ROUTES.settings, { enabled: false })).code, undefined);
  await items({ id, add: [c] });
  await until(async () => (await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id })).progress.team?.phase === 'failed', 10_000);
  const status = await call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id });
  assert.equal(status.progress.team?.code, 'share_disabled');
  assert.equal(daemon.store.require(c).share ?? null, null);
  assert.equal(status.collection.shares.team!.behind, true);
  assert.equal((await call(SITES_ROUTES.settings, { enabled: true })).code, undefined);

  // Stopped meanwhile: the change waiting is not sent, and the collection is not shared anew.
  const d = artifact('Auto D');
  await items({ id, add: [d] });
  await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal((await get(id)).shares.team, undefined);
  assert.equal(daemon.store.require(d).share ?? null, null);
});

test('without automatic updates nothing is sent, and the share reads as behind; an agent never sends', async () => {
  const a = artifact('Manual A');
  const b = artifact('Manual B');
  const id = (await create({ title: 'By hand', artifacts: [a] })).collection.id;
  assert.equal((await share({ id, site: 'team' })).code, undefined);
  const puts = team.requests.filter((r) => r.method === 'PUT' || (r.method === 'POST' && r.path === '/api/v1/shares')).length;
  await items({ id, add: [b] });
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(team.requests.filter((r) => r.method === 'PUT' || (r.method === 'POST' && r.path === '/api/v1/shares')).length, puts);
  const view = await get(id);
  assert.equal(view.shares.team!.behind, true);
  assert.deepEqual(view.shares.team!.behindBy, { list: true, members: [] });
  assert.equal((view.shares.team as unknown as { sent?: unknown }).sent, undefined, 'what was sent stays in the daemon');
  await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' });
});

test('behind: the list, the title, the sections and a member’s revision; not follow, not what is not shared', async () => {
  const a = artifact('Behind A');
  const b = artifact('Behind B');
  const h = artifact('Behind hidden');
  const id = (await create({ title: 'Behind', artifacts: [a, b, h], source: { kind: 'project', project: tempDir('open-artifacts-behind-') } })).collection.id;
  await items({ id, items: [{ artifact: a }, { artifact: b }, { artifact: h, hidden: true }] });
  assert.equal((await share({ id, site: 'team' })).code, undefined);
  const behind = async (): Promise<boolean | undefined> => (await get(id)).shares.team!.behind;
  assert.equal(await behind(), false);

  // Not shared, so not behind: follow, a hidden artifact moved, a cover that is not a member there.
  await update({ id, follow: 'off' });
  assert.equal(await behind(), false, 'follow');
  await items({ id, items: [{ artifact: a }, { artifact: h, hidden: true }, { artifact: b }] });
  assert.equal(await behind(), false, 'a hidden artifact moved');
  await update({ id, cover: h });
  assert.equal(await behind(), false, 'a cover that is not shared');

  // Shared, so behind: the order, then the title; an update brings it level.
  await items({ id, items: [{ artifact: b }, { artifact: a }, { artifact: h, hidden: true }] });
  assert.deepEqual((await get(id)).shares.team!.behindBy, { list: true, members: [] });
  assert.equal((await share({ id, site: 'team', update: true })).code, undefined);
  assert.equal(await behind(), false);
  await update({ id, title: 'Behind, renamed' });
  assert.equal(await behind(), true, 'the title');
  await update({ id, sections: ['One'] });
  assert.equal((await share({ id, site: 'team', update: true })).code, undefined);
  assert.equal(await behind(), false);

  // A member's new revision here: that member is behind.
  const record = daemon.store.require(a);
  daemon.store.update(a, { title: 'Behind A, renamed', updatedAt: record.updatedAt });
  const view = await get(id);
  assert.equal(view.shares.team!.behind, true);
  assert.deepEqual(view.shares.team!.behindBy, { list: false, members: [a] });
  assert.equal((await share({ id, site: 'team', update: true })).code, undefined);
  assert.equal(await behind(), false);

  // A member stopped on its own: the service drops it from the collection, so that is no difference.
  assert.equal((await call('shares.stop', { id: b, site: 'team' })).code, undefined);
  assert.equal(await behind(), false);
  await call(COLLECTIONS_ROUTES.shareStop, { id, site: 'team' });
});

test('the contract: hidden in skipped, every failure, where a suggestion comes from, a section renamed in one call, the order shown', async () => {
  const a = artifact('Contract A');
  const h = artifact('Contract hidden');
  const f1 = artifact('Contract fails one');
  const f2 = artifact('Contract fails two');
  const id = (await create({ title: 'Contract', artifacts: [a, h, f1, f2] })).collection.id;
  await items({ id, items: [{ artifact: a }, { artifact: h, hidden: true }, { artifact: f1 }, { artifact: f2 }] });
  const facts = await call<CollectionShareFacts>(COLLECTIONS_ROUTES.shareFacts, undefined, { id, site: 'team' });
  assert.deepEqual(
    facts.skipped.map((s) => [s.artifact, s.code]),
    [[h, 'hidden']],
  );

  // Two uploads refused (the first two): both are in the progress, with their codes and titles; the third goes.
  team.failNext('POST', /^\/api\/v1\/shares$/, { status: 422, code: 'unsupported_type', message: 'Not this type.', times: 2 });
  const failing = await share({ id, site: 'team' });
  assert.equal(failing.code, undefined, JSON.stringify(failing));
  const progress = failing.progress.team!;
  assert.equal(progress.phase, 'failed');
  assert.equal(progress.failures?.length, 2, JSON.stringify(progress));
  assert.deepEqual(
    progress.failures!.map((x) => x.code),
    ['unsupported_type', 'unsupported_type'],
  );
  assert.deepEqual(
    progress.failures!.map((x) => x.artifact),
    [a, f1],
  );
  assert.ok(progress.failures!.every((x) => x.title?.startsWith('Contract') && x.message));
  assert.ok(daemon.store.require(f2).share);

  // Where a suggestion comes from: the agent's ask, the project's new artifact.
  const project = tempDir('open-artifacts-contract-project-');
  const first = artifact('Project first', project);
  const bySource = (await create({ title: 'Suggesting', source: { kind: 'project', project } })).collection.id;
  await new Promise((done) => setTimeout(done, 5));
  const matched = artifact('Project match', project);
  assert.equal((await share({ id: bySource, site: 'team' })).code, undefined);
  const asked = artifact('Asked by an agent');
  await items({ id: bySource, add: [asked] }, AGENT);
  const suggested = (await get(bySource)).suggested.map((s) => [s.id, s.source]);
  assert.deepEqual(suggested, [
    [asked, 'agent'],
    [matched, 'project'],
  ]);
  assert.ok(first);
  await call(COLLECTIONS_ROUTES.shareStop, { id: bySource, site: 'team' });

  // A section renamed in one call: its artifacts stay in it.
  const s1 = artifact('Section one');
  const s2 = artifact('Section two');
  const sec = (await create({ title: 'Sections', artifacts: [s1, s2] })).collection.id;
  await update({ id: sec, sections: ['Old', 'Other'] });
  await items({ id: sec, items: [{ artifact: s1, section: 'Other' }, { artifact: s2, section: 'Old' }] });
  let view = (await update({ id: sec, renameSection: { from: 'Old', to: 'New' } })).collection;
  assert.deepEqual(view.sections, ['New', 'Other']);
  // In the order shown: the sections' order, not the order they were sent in.
  assert.deepEqual(
    view.items.map((i) => [i.artifact, i.section]),
    [
      [s2, 'New'],
      [s1, 'Other'],
    ],
  );
  assert.equal((await update({ id: sec, renameSection: { from: 'New', to: 'Other' } })).code, 'invalid_argument');
  assert.equal((await update({ id: sec, renameSection: { from: 'Nowhere', to: 'X' } })).code, 'invalid_argument');
  assert.equal((await update({ id: sec, renameSection: { from: 'New', to: 'X' }, sections: ['X'] })).code, 'invalid_argument');
  // Shared: renaming is the person's.
  assert.equal((await share({ id: sec, site: 'team' })).code, undefined);
  assert.equal((await update({ id: sec, renameSection: { from: 'New', to: 'Agent' } }, AGENT)).code, 'not_granted');
  view = (await update({ id: sec, renameSection: { from: 'New', to: 'Newer' } })).collection;
  assert.equal(view.items.find((i) => i.artifact === s2)!.section, 'Newer');
  assert.equal(view.shares.team!.behind, true);
  await call(COLLECTIONS_ROUTES.shareStop, { id: sec, site: 'team' });
});
