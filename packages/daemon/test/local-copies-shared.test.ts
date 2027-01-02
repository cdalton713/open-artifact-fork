/**
 * Copies of artifacts somebody else owns, at the daemon's surface, with a stand-in for the service that syncs them
 * (`local-copies-fake.ts`): what the routes, the tools and the command line say of whose it is, what only the owner may
 * do, a copy made from an artifact's address, and one that ended.
 */

import { tempDir } from './helpers.ts';
import { runTestCli, type CliRunResult } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LIBRARY_ROUTES, REPLICA_ROUTES, SHARED_CONTENT_NOTICE, SHARES_ROUTES, artifactUrl, type ArtifactView, type DaemonState, type EndedCopy, type LibraryEvent, type ReplicaPulled, type SharesView, type ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { sharesText } from '../src/cli-share.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { FakeReplicas, SITE_HOST, publishedCopy, siteUrl } from './local-copies-fake.ts';

let daemon: Daemon;
let state: DaemonState;
let typeServer: Server;
const replicas = new FakeReplicas();
const ADAS = { owner: { name: 'Ada' }, role: 'editor' } as const;

type Answer<T> = T & { code?: string; message?: string; fix?: string };
const call = <T>(name: string, body?: unknown, query?: Record<string, string>): Promise<Answer<T>> => api<Answer<T>>(state, name, body, query ? { query } : {});
const caller = { harness: 'dsh', session: 'copies-shared', workspace: tempDir('open-artifacts-ws-') };
const tool = (args: Record<string, unknown>, name = 'Artifact'): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller });
const cli = (args: string[]): Promise<CliRunResult> => runTestCli(args, { env: {} });
const theirs = (title: string, role: 'editor' | 'viewer' = 'editor'): string => publishedCopy(daemon.store, title, { type: 'card', theirs: { ...ADAS, role } });
const errorOf = (result: ToolCallResult): { code: string; message: string; fix: string } => result.error as unknown as { code: string; message: string; fix: string };

before(async () => {
  typeServer = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url?.endsWith('/actions') ? { actions: [] } : { ok: true, threads: [], docs: [] }));
  });
  const port = await new Promise<number>((done) => typeServer.listen(0, '127.0.0.1', () => done((typeServer.address() as { port: number }).port)));
  const dir = join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'card');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: 'card', description: 'The card test type.', entry: { url: `http://127.0.0.1:${port}/card/{id}`, actions: true } }));
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-'), replicas });
  replicas.store = daemon.store;
  state = (await readDaemon())!;
});

beforeEach(() => {
  replicas.reset();
  for (const record of daemon.store.list()) daemon.store.update(record.id, { remote: null });
});

after(() => {
  daemon.close();
  typeServer.close();
});

// ---- the routes ----------------------------------------------------------------------------------------------------

test('the artifact says whose it is and what the person may do; one’s own says nothing of it', async () => {
  const [hers, own] = [theirs('Hers'), publishedCopy(daemon.store, 'Own', { type: 'card' })];
  const of = (id: string): Promise<ArtifactView> => call<ArtifactView>('artifact', undefined, { id });
  assert.deepEqual([(await of(hers)).remote?.owner, (await of(hers)).remote?.role], [{ name: 'Ada' }, 'editor']);
  const { remote } = await of(own);
  assert.ok(remote && !('owner' in remote) && !('role' in remote), JSON.stringify(remote));
  assert.equal('endedCopy' in (await of(own)), false);
});

/** How the artifact's card in the Share panel stands on its site. */
async function liveCard(id: string): Promise<SharesView['sites'][number] | undefined> {
  const { sites, lingering } = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  return [...sites, ...lingering].find((card) => card.target?.sync === 'live' && card.site.id !== 'local');
}

test('unpublishing it and every change of how it is shared are refused, with whose it is and where it is done', async () => {
  const id = theirs('Refused');
  const words = new RegExp(`^${artifactUrl(id)} is Ada's artifact, and this computer has a copy of it: only Ada may `);
  const { site } = (await liveCard(id))!;
  for (const [name, body, what] of [
    ['artifacts.unpublish', { id }, 'take it off the site.'],
    [SHARES_ROUTES.stop, { id, site: site.id }, 'take it off the site.'],
    [SHARES_ROUTES.settings, { id, site: site.id, dataPublish: true }, 'change how it is shared.'],
    [SHARES_ROUTES.start, { id, site: site.id }, 'share it.'],
  ] as const) {
    const answer = await call<object>(name, body);
    assert.equal(answer.code, 'not_granted', `${name}: ${JSON.stringify(answer)}`);
    assert.match(answer.message!, words);
    assert.ok(answer.message!.endsWith(what), answer.message);
    assert.equal(answer.fix, `That is done on its page on the site: ${siteUrl(id)}`);
  }
  assert.ok(daemon.store.require(id).remote, 'it is still a copy');
  assert.deepEqual(replicas.syncs, []);
});

test('its share: on the site, managed there, with nothing offered here', async () => {
  const id = theirs('Shares');
  const card = await liveCard(id);
  assert.deepEqual([card?.manage, card?.target?.shared, card?.target?.url, card?.sharing], ['site', true, siteUrl(id), undefined]);
  const view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  assert.deepEqual(view.sites.map((one) => [one.target?.sync, one.offers, one.target?.owner]), view.sites.map(() => ['live', [], { name: 'Ada' }]), 'no card of a place it could be shared in');
  assert.ok(!view.sites.some((one) => one.site.id === 'local'), 'nor on this network');
  assert.match(sharesText(view), /\tlive\tshared by Ada\taddress: https:\/\/artifacts\.example\.com/);
  // Not the person's to edit now: what they changed waits, and nothing failed.
  replicas.given.set(id, { state: 'read_only', changes: 2, error: { code: 'not_editor', message: 'You may view it.' } });
  const waits = (await liveCard(id))!.target!;
  assert.deepEqual([waits.state, waits.pending, waits.error], ['on', 2, undefined]);
});

test('a copy made from an address answers what it is, and is logged', async () => {
  const id = theirs('Pulled');
  replicas.pulls.set(id, { id, created: true, ...ADAS });
  assert.deepEqual(await call<ReplicaPulled>(REPLICA_ROUTES.pull, { link: siteUrl(id) }), { id, created: true, ...ADAS, url: artifactUrl(id), view_url: `${daemon.origin}/a/${id}` });

  // The library's own import takes the same address, and answers the artifact as its other imports do.
  const made = await call<ArtifactView & ReplicaPulled & { copied_from: string }>(LIBRARY_ROUTES.import, { url: siteUrl(id) });
  assert.deepEqual([made.id, made.title, made.created, made.role, made.copied_from, made.remote?.owner], [id, 'Pulled', true, 'editor', siteUrl(id), { name: 'Ada' }]);
  assert.deepEqual(replicas.pulled, [siteUrl(id), siteUrl(id)]);
  // One nobody here may open is refused as the service says, not looked for as a share.
  const none = await call<object>(LIBRARY_ROUTES.import, { url: siteUrl('art_0123456789abcdefghij') });
  assert.deepEqual([none.code, none.message], ['not_found', 'No connected site has an artifact of yours at this address.']);
});

const ENDED: EndedCopy = { title: 'Plan', owner: 'Ada', siteName: 'Work', url: siteUrl('art_x'), at: '2026-12-20T10:00:00.000Z' };

test('a copy that ended is told on its page until the person has read it, on every page of it', async () => {
  const id = daemon.store.create({ type: 'card', title: 'Plan', root: tempDir() }).id;
  const { updatedAt } = daemon.store.update(id, { endedCopy: ENDED });
  assert.deepEqual((await call<ArtifactView>('artifact', undefined, { id })).endedCopy, ENDED);
  const heard: LibraryEvent[] = [];
  const stream = await fetch(new URL(`/api/open-artifacts.events`, state.url), { headers: { Authorization: `Bearer ${state.token}` } });
  const reader = stream.body!.getReader();
  const reading = (async () => {
    let text = '';
    while (!text.includes('artifacts/changed')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString('utf8');
    }
    for (const line of text.split('\n')) if (line.startsWith('data: {')) heard.push(JSON.parse(line.slice(6)) as LibraryEvent);
  })();
  assert.deepEqual(await call<object>(REPLICA_ROUTES.ended, { id }), {});
  await reading;
  await reader.cancel();
  assert.ok(heard.some((event) => event.type === 'artifacts/changed' && (event as { id?: string }).id === id));
  const view = await call<ArtifactView>('artifact', undefined, { id });
  assert.deepEqual([view.endedCopy, view.updatedAt], [undefined, updatedAt], 'read, and not a change of it');
  assert.deepEqual(await call<object>(REPLICA_ROUTES.ended, { id }), {}, 'asked twice, it is read all the same');
  assert.equal((await fetch(new URL(`/api/open-artifacts.${REPLICA_ROUTES.ended}`, state.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })).status, 403, 'a page without the token cannot say it');
});

// ---- the tools -----------------------------------------------------------------------------------------------------

test('reading it says whose it is and what the owner does on the site', async () => {
  const id = theirs('Read');
  const { cloud } = await tool({ action: 'read', url: artifactUrl(id) });
  assert.deepEqual([(cloud as { owner: string }).owner, (cloud as { role: string }).role], ['Ada', 'editor']);
  assert.match(String((cloud as { note: string }).note), /It is Ada's artifact, and this is the person's copy of it: only the owner shares, renames or unpublishes it/);
  const share = await tool({ action: 'share', url: artifactUrl(id) });
  assert.match(String(share.note), /^It is Ada's artifact on https:\/\/artifacts\.example\.com, which they share there: only they decide who else opens it\./);
  assert.equal((share.cloud as { view_url: string }).view_url, siteUrl(id));
});

test('what only the owner may do is refused to an agent too', async () => {
  const id = theirs('Agent');
  const share = errorOf(await tool({ action: 'share', url: artifactUrl(id), cloud: 'work' }));
  assert.deepEqual([share.code, share.fix], ['not_granted', `That is done on its page on the site: ${siteUrl(id)}`]);
  assert.match(share.message, /only Ada may share it\.$/);
  const page = publishedCopy(daemon.store, 'A page', { theirs: ADAS });
  const more = errorOf(await tool({ action: 'publish', url: artifactUrl(page), capabilities: { downloads: true } }));
  assert.equal(more.code, 'not_granted', JSON.stringify(more));
  assert.match(more.message, /only Ada may change what its page may use\.$/);
});

test('what its people write runs restricted while it syncs, and an agent is told whose words it reads', async () => {
  const id = theirs('Restricted');
  const restricted = { by: 'person' as const, network: [], capabilities: ['db'] };
  daemon.store.update(id, { restricted });
  const answer = await call<object>(LIBRARY_ROUTES.unrestrict, { id });
  assert.equal(answer.code, 'unsupported', JSON.stringify(answer));
  assert.match(answer.message!, /is a copy of Ada's artifact, which they and its editors go on changing: it runs restricted for as long as it syncs\.$/);
  assert.ok(answer.fix!.includes(siteUrl(id)), answer.fix);
  assert.deepEqual(daemon.store.require(id).restricted, restricted);
  assert.equal((await tool({ action: 'read', url: artifactUrl(id) })).third_party_notice, SHARED_CONTENT_NOTICE);
  // Once it is no copy of theirs any more, nothing new comes: the person may lift it, as with a template's.
  daemon.store.update(id, { remote: null });
  assert.equal((await tool({ action: 'read', url: artifactUrl(id) })).third_party_notice, SHARED_CONTENT_NOTICE);
  assert.equal((await call<{ changed: boolean }>(LIBRARY_ROUTES.unrestrict, { id })).changed, true);
  assert.equal(daemon.store.require(id).restricted, null);
  assert.equal((await tool({ action: 'read', url: artifactUrl(id) })).third_party_notice, undefined);
});

test('a sync tells an agent about waiting changes and an ended copy, neither as an error', async () => {
  const id = theirs('Told', 'viewer');
  replicas.next.set(id, { received: ['a.html'], then: { state: 'read_only', changes: 2, siteName: 'Work', error: { code: 'not_editor', message: "This is Ada's artifact, and you may view it there, not edit it, for now." } } });
  const waits = await tool({ action: 'sync', url: artifactUrl(id) });
  assert.equal(waits.error, undefined);
  assert.equal(waits.summary, "Brought 1 file from Work. This is Ada's artifact, and you may view it there, not edit it, for now. 2 changed files wait here.");
  assert.equal(waits.next, 'Tell the person once that their changes stay here until Ada makes them an editor on Work. Syncing again does not send them.');

  replicas.next.set(id, { ended: ENDED, then: { state: 'failed', error: { code: 'refused', message: 'gone' } } });
  const ended = await tool({ action: 'sync', url: artifactUrl(id) });
  assert.equal(ended.error, undefined);
  assert.equal(ended.ended, true);
  assert.equal(ended.summary, '"Plan", Ada\'s artifact on Work, is not shared with you any more, or was deleted there. The copy on this computer stays as it is, with everything that was changed here, and it does not sync any more.');
  assert.match(String(ended.next), /^It is an artifact of this computer now/);
  assert.equal(ended.cloud, undefined);

  replicas.next.set(id, { then: {}, sent: ['a.html'], stays: ['SKILL.md', 'b.lock'] });
  assert.equal((await tool({ action: 'sync', url: artifactUrl(id) })).summary, 'Sent 1 file to Work. SKILL.md, b.lock stay on this computer: on Work only Ada may change them.');
});

test('import of an address makes the copy the caller’s, says that it syncs, and what one that does not is', async () => {
  const id = theirs('Imported');
  replicas.pulls.set(id, { id, created: true, ...ADAS });
  const made = await tool({ action: 'import', source: siteUrl(id), open: 'never' });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  assert.deepEqual([made.url, made.title, made.copied_from, (made.cloud as { view_url: string; mode: string }).mode], [artifactUrl(id), 'Imported', siteUrl(id), 'local']);
  assert.equal(made.note, `A copy of ${siteUrl(id)} that syncs with it. It is Ada's artifact, which the person may edit: what changes here goes there.`);
  assert.deepEqual([made.files, made.bytes], [undefined, undefined]);
  assert.equal(daemon.store.require(id).owner?.session, 'copies-shared');

  const alone = daemon.store.create({ type: 'card', title: 'Alone', root: tempDir() }).id;
  replicas.pulls.set(id, { id: alone, created: true, unlinked: true, owner: { name: 'Ada' }, role: 'viewer', notes: ["This is Ada's artifact on Work, and you may view it there."] });
  const copy = await tool({ action: 'import', source: siteUrl(id), open: 'never' });
  assert.equal(copy.error, undefined, JSON.stringify(copy.error));
  assert.deepEqual([copy.url, copy.cloud, (copy.notes as string[])[0]], [artifactUrl(alone), undefined, "This is Ada's artifact on Work, and you may view it there."]);
  assert.match(String(copy.note), /a new artifact of its own/);
});

// ---- the command line ----------------------------------------------------------------------------------------------

test('pull says whether the copy syncs', async () => {
  const id = theirs('Line');
  const lines = [`Copied to this computer: ${artifactUrl(id)}`, `It opens at ${daemon.origin}/a/${id}`];
  replicas.pulls.set(id, { id, created: true, ...ADAS });
  let run = await cli(['pull', siteUrl(id)]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, [...lines, "It is Ada's artifact, which you may edit: this copy syncs with it.", ''].join('\n'));
  replicas.pulls.set(id, { id, created: true, unlinked: true, owner: { name: 'Ada' }, role: 'viewer', notes: ['It does not sync.'] });
  run = await cli(['pull', siteUrl(id)]);
  assert.equal(run.stdout, [...lines, 'It does not sync.', ''].join('\n'));
  run = await cli(['pull', siteUrl(id), '--json']);
  assert.deepEqual([(JSON.parse(run.stdout) as ReplicaPulled).unlinked, (JSON.parse(run.stdout) as ReplicaPulled).role], [true, 'viewer']);
  run = await cli(['import', siteUrl(id)]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal((JSON.parse(run.stdout) as { copied_from: string }).copied_from, siteUrl(id));
});

test('sync of all: what waits for a role is said and is no failure; so is a copy that ended', async () => {
  const id = theirs('Waits', 'viewer');
  const other = theirs('Nothing', 'viewer');
  const why = { code: 'not_editor', message: "This is Ada's artifact, and you may view it there, not edit it, for now." } as const;
  replicas.given.set(id, { state: 'read_only', changes: 1, error: why });
  replicas.given.set(other, { state: 'read_only', changes: 0, error: why });
  let run = await cli(['sync']);
  assert.equal(run.code, 0, run.stdout);
  assert.equal(run.stdout, `${id} "Waits": Nothing new came from Work. This is Ada's artifact, and you may view it there, not edit it, for now. 1 changed file waits here.\n1 other local copy is up to date.\n`);

  replicas.next.set(id, { ended: ENDED, then: { state: 'failed', error: { code: 'refused', message: 'gone' } } });
  run = await cli(['sync', id]);
  assert.equal(run.code, 0, run.stdout);
  assert.match(run.stdout, /^art_\S+ "Waits": "Plan", Ada's artifact on Work, is not shared with you any more, or was deleted there\. The copy on this computer stays as it is/);
  replicas.next.set(id, { ended: ENDED, then: { state: 'failed', error: { code: 'refused', message: 'gone' } } });
  run = await cli(['sync', id, '--json']);
  const [one] = (JSON.parse(run.stdout) as { artifacts: { ended: EndedCopy }[] }).artifacts;
  assert.deepEqual([run.code, one!.ended], [0, ENDED]);
  assert.ok(SITE_HOST);
});
