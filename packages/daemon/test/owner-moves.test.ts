/**
 * What waits for an artifact follows the artifact when its owner changes: the requests and comments still in the
 * earlier owner's inbox move to the new owner's, whichever way the owner changed (the store says so, `owner`).
 *
 * 2026-12-03 (#120): they stayed in the inbox of the session that no longer had the artifact. Its new owner never got
 * them, and nothing waited for the artifact any more as far as its page could tell, so a request nobody had read was
 * shown as sent and then done.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { artifactUrl, taskMessage, type DaemonState, type SessionRef, type TypeApiPresence } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { Inbox } from '../src/inbox.ts';
import { handOver } from '../src/ownership.ts';
import { ArtifactStore, sessionKeyOf } from '../src/store.ts';
import { UNOWNED_KEY, WakeRouter } from '../src/wake.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-owner-moves-ws-');
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const session = (name: string, harness = 'some-app'): SessionRef => ({ harness, session: name, workspace });
const keyOf = (ref: SessionRef): string => sessionKeyOf(ref)!;
const texts = (messages: unknown): string[] => (Array.isArray(messages) ? (messages as string[]) : []);

/** An artifact of a session that is not there (never seen by this daemon), and one request from its page that waits for it. */
async function waitingFor(owner: SessionRef, words: string): Promise<string> {
  const record = daemon.store.create({ root: join(workspace, `a-${++n}`), type: 'design', owner, title: `Moves ${n}` });
  const response = await fetch(`${state.url}/api/open-artifacts.artifacts.ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: state.url },
    body: JSON.stringify({ id: record.id, text: words }),
  });
  assert.equal(((await response.json()) as { via: string }).via, 'inbox');
  assert.equal(daemon.inbox.count(keyOf(owner)), 1);
  return record.id;
}

/** What the artifact's page hears of its agent. */
async function presence(id: string): Promise<TypeApiPresence> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } });
  return (await response.json()) as TypeApiPresence;
}

test('the owner is gone and another session of the app writes the artifact: what waited comes with that write, once', async () => {
  const old = session('old-1');
  const id = await waitingFor(old, 'Add a legend');
  assert.equal((await presence(id)).waiting, 1);
  const next = session('new-1');
  const wrote = await daemon.tools.call('Artifact', { action: 'publish', url: artifactUrl(id), files: { 'index.html': '<h1>Hi</h1>' } }, next);
  assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
  assert.equal(daemon.store.require(id).owner?.session, 'new-1');
  const got = texts(wrote.messages);
  assert.equal(got.length, 1, 'the new owner has the request');
  assert.match(got[0]!, /sent to the session that had .*, which never took it\. The artifact is yours now/);
  assert.match(got[0]!, /Add a legend/);
  assert.equal(daemon.inbox.count(keyOf(old)), 0, 'nothing is left with the session that no longer has it');
  assert.equal((await presence(id)).waiting, 0, 'nothing waits now, and this time because it was read');
  const again = await daemon.tools.call('Artifact', { action: 'publish', url: artifactUrl(id), files: { 'index.html': '<h1>Hello</h1>' } }, next);
  assert.equal(again.messages, undefined);
});

test('another session adopts the artifact: what waited for its owner comes with the adopt', async () => {
  const old = session('old-2');
  const id = await waitingFor(old, 'Make the title shorter');
  const adopter = session('new-2', 'other-app');
  const adopted = await daemon.tools.call('Artifact', { action: 'adopt', url: artifactUrl(id) }, adopter);
  assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
  const got = texts(adopted.messages);
  assert.equal(got.length, 1);
  assert.match(got[0]!, /never took it/);
  assert.match(got[0]!, /Make the title shorter/);
  assert.equal(daemon.inbox.count(keyOf(old)), 0);
});

test('a write an adapter saw (no tool call to carry it): what waited is in the new owner inbox, once', async () => {
  const old = session('old-3');
  const id = await waitingFor(old, 'Seen it');
  const next = session('new-3');
  const root = daemon.store.require(id).root;
  writeFileSync(join(root, 'index.html'), '<h1>By the agent</h1>');
  daemon.tools.agentWrote(next, [join(root, 'index.html')]);
  assert.equal(daemon.store.require(id).owner?.session, 'new-3');
  // No adapter takes it live here: it waits for the new owner, and the page still hears that something waits.
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await presence(id)).waiting, 1);
  const waiting = daemon.inbox.take(keyOf(next)).filter((m) => m.artifactId === id);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0]!.text, /Seen it/);
  assert.equal(daemon.inbox.count(keyOf(old)), 0);
});

test('only the wakes of that artifact move; with no owner they wait in the unowned inbox as they were sent', async () => {
  const store = new ArtifactStore();
  const inbox = new Inbox();
  const events: string[] = [];
  new WakeRouter({ store, inbox, live: () => null, viewUrl: () => 'v', log: () => {}, emit: (e) => events.push(e.type === 'wake/state' ? `${e.artifactId}:${e.via}` : e.type) });
  const a = session('router-a');
  const b = session('router-b');
  const record = store.create({ root: join(tempDir('open-artifacts-owner-moves-'), 'r'), type: 'design', owner: a, title: 'Router' });
  const other = store.create({ root: join(tempDir('open-artifacts-owner-moves-'), 'o'), type: 'design', owner: a, title: 'Other' });
  inbox.append(keyOf(a), { kind: 'wake', text: 'first', artifactId: record.id, artifact: artifactUrl(record.id) });
  inbox.append(keyOf(a), { kind: 'wake', text: 'of another artifact', artifactId: other.id });
  inbox.append(keyOf(a), {
    kind: 'wake',
    text: 'a long action this session started ended',
    artifactId: record.id,
    source: taskMessage(record, { task: 't1', action: 'render', result: null }, { viewUrl: 'v' }).source,
  });
  inbox.append(keyOf(a), { kind: 'wake', text: 'second', artifactId: record.id, artifact: artifactUrl(record.id) });

  store.update(record.id, { title: 'Renamed' });
  assert.equal(inbox.count(keyOf(a)), 4, 'a change that is not of the owner moves nothing');

  store.update(record.id, { owner: b });
  assert.deepEqual(inbox.peek(keyOf(a)).map((m) => m.text), ['of another artifact', 'a long action this session started ended']);
  const moved = inbox.peek(keyOf(b));
  assert.equal(moved.length, 2);
  assert.match(moved[0]!.text, /never took it[\s\S]*\n\nfirst$/);
  assert.match(moved[1]!.text, /\n\nsecond$/);
  assert.deepEqual(events, [`${record.id}:inbox`], 'the page hears it still waits');

  // Left with no owner: they wait for whoever takes the artifact next, with the line they have.
  store.update(record.id, { owner: null });
  assert.equal(inbox.count(keyOf(b)), 0);
  assert.deepEqual(inbox.peek(UNOWNED_KEY).filter((m) => m.artifactId === record.id).map((m) => m.text), moved.map((m) => m.text));
});

test('an open wait of the new owner takes what moves at once, and an adapter handing the artifact to another session moves it too', async () => {
  const store = new ArtifactStore();
  const inbox = new Inbox();
  new WakeRouter({ store, inbox, live: () => null, viewUrl: () => 'v', log: () => {} });
  const a = session('wait-a');
  const b = session('wait-b');
  const record = store.create({ root: join(tempDir('open-artifacts-owner-moves-'), 'w'), type: 'design', owner: a, title: 'Waited' });
  inbox.append(keyOf(a), { kind: 'wake', text: 'for whoever has it', artifactId: record.id });
  const waited = inbox.wait(keyOf(b), 5000);
  store.update(record.id, { owner: b });
  const got = await waited;
  assert.equal(got.length, 1);
  assert.match(got[0]!.text, /for whoever has it$/);
  assert.equal(inbox.count(keyOf(a)), 0);
  assert.equal(inbox.count(keyOf(b)), 0);

  // The adapter answered a wake with another session of its app: older messages of the artifact go there as well.
  inbox.append(keyOf(b), { kind: 'wake', text: 'older', artifactId: record.id });
  const owner = handOver(store, record.id, b, 'wait-c', () => undefined);
  assert.equal(owner?.session, 'wait-c');
  assert.equal(inbox.count(keyOf(b)), 0);
  assert.match(inbox.peek(keyOf(session('wait-c')))[0]!.text, /older$/);
});
