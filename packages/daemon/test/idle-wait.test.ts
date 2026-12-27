/**
 * Idle waits (`session.idle`, idle-wait.ts): a background hook of an idle session hears that messages wait for it and
 * starts the turn that takes them.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { RECENT_SESSION_WINDOW_MS, type DaemonState, type HarnessesResponse, type SessionRef } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { IdleWaits } from '../src/idle-wait.ts';

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const pending = async (wait: Promise<unknown>, ms = 60): Promise<boolean> => (await Promise.race([wait.then(() => 'ended'), sleep(ms).then(() => 'open')])) === 'open';

function waits(settleMs = 20) {
  const inbox = new Set<string>();
  return { inbox, idle: new IdleWaits({ waits: (key) => inbox.has(key), settleMs }) };
}

test('a wait ends once messages wait for its session, and leaves another session alone', async () => {
  const { inbox, idle } = waits();
  const mine = idle.wait('a', 5000);
  const other = idle.wait('b', 5000);
  assert.deepEqual([idle.has('a'), idle.has('b'), idle.has('c'), idle.has(null)], [true, true, false, false]);
  inbox.add('a');
  idle.queued('a');
  assert.equal(await mine, 'messages');
  assert.equal(idle.has('a'), false);
  assert.ok(await pending(other));
  idle.close();
  assert.equal(await other, 'timeout');
});

test('messages already there end the wait; ones the end of the turn took meanwhile do not', async () => {
  const { inbox, idle } = waits(40);
  inbox.add('a');
  assert.equal(await idle.wait('a', 5000), 'messages');
  // The Stop hook of the same turn runs beside this one and takes them.
  const wait = idle.wait('a', 5000);
  inbox.delete('a');
  assert.ok(await pending(wait, 120));
  assert.ok(idle.has('a'));
  idle.close();
});

test('several messages at once end the wait once, after the last', async () => {
  const { inbox, idle } = waits(80);
  const started = Date.now();
  const wait = idle.wait('a', 5000);
  inbox.add('a');
  idle.queued('a');
  await sleep(50);
  idle.queued('a');
  assert.equal(await wait, 'messages');
  assert.ok(Date.now() - started >= 120, 'the second message starts the quiet time again');
});

test('a session has one wait: a newer one replaces it; a wait ends with its time and its caller', async () => {
  const { idle } = waits();
  const first = idle.wait('a', 5000);
  const second = idle.wait('a', 40);
  assert.equal(await first, 'replaced');
  assert.ok(idle.has('a'), 'the end of the first does not close the second');
  assert.equal(await second, 'timeout');
  const gone = new AbortController();
  const third = idle.wait('a', 5000, gone.signal);
  gone.abort();
  assert.equal(await third, 'timeout');
  assert.equal(await idle.wait('a', 5000, gone.signal), 'timeout');
  assert.equal(idle.has('a'), false);
});

test('a session listens from its first wait on, without a gap between two waits or before the turn one starts', async () => {
  const inbox = new Set<string>();
  const said: boolean[] = [];
  const idle: IdleWaits = new IdleWaits({ waits: (key) => inbox.has(key), settleMs: 10, againMs: 150, turnStartMs: 150, changed: (key) => said.push(idle.listening(key)) });
  idle.turnEnded('a');
  assert.deepEqual([idle.listening('a'), idle.listening(null), said], [false, false, []], 'no hook of the session has waited here');

  // Its time is up and the hook asks again.
  assert.equal(await idle.wait('a', 30), 'timeout');
  assert.deepEqual([idle.has('a'), idle.listening('a')], [false, true]);
  const woken = idle.wait('a', 5000);
  inbox.add('a');
  idle.queued('a');
  assert.equal(await woken, 'messages');
  // Claude Code starts the turn; its first hook takes the messages, and the hook of its end waits again.
  assert.equal(idle.listening('a'), true);
  inbox.delete('a');
  idle.turnEnded('a');
  const next = idle.wait('a', 5000);
  assert.deepEqual(said, [true], 'the pages were told once');

  // A newer wait takes its place, then the process that waits goes away.
  const gone = new AbortController();
  const last = idle.wait('a', 5000, gone.signal);
  assert.equal(await next, 'replaced');
  gone.abort();
  assert.equal(await last, 'timeout');
  assert.deepEqual([idle.listening('a'), said], [false, [true, false]]);
  idle.turnEnded('a');
  assert.equal(idle.listening('a'), false, 'a session whose hook went away is not expected back');
});

test('a session whose hook does not come back stops listening after a moment, and the pages are told', async () => {
  const said: string[] = [];
  const idle: IdleWaits = new IdleWaits({ waits: () => false, againMs: 40, changed: (key) => said.push(`${key} ${idle.listening(key)}`) });
  assert.equal(await idle.wait('a', 20), 'timeout');
  assert.equal(idle.listening('a'), true);
  await sleep(120);
  assert.deepEqual([idle.listening('a'), said], [false, ['a true', 'a false']]);
});

// ---- through the daemon ----

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('oa-idle-wait-ws-');

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-shell-'), homeDir: tempDir('oa-home-') });
  state = (await readDaemon())!;
});
after(() => daemon.close());

async function call<T>(name: string, body: unknown): Promise<T> {
  const res = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
    body: JSON.stringify(body),
  });
  return (await res.json()) as T;
}
type IdleAnswer = { end: string; artifacts?: Array<{ url: string; title: string }> };
const idle = (ref: SessionRef, timeoutMs = 10_000) => call<IdleAnswer>('session.idle', { harness: ref.harness, session: ref.session, timeoutMs });
const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await sleep(10);
  assert.ok(check());
};

test('a request from the page ends the idle wait of the session that owns the artifact, which takes it from its inbox', async () => {
  const ref: SessionRef = { harness: 'claude-code', session: 'idle-1', workspace };
  assert.deepEqual(await idle(ref), { end: 'none' }, 'a session with no artifact has nothing to wait for');

  const record = daemon.store.create({ root: join(workspace, 'plan'), type: 'page', owner: ref, title: 'Plan' });
  const key = 'claude-code:idle-1';
  // Nobody waits: the page is told that the request stays in the inbox.
  const unheard = await call<{ via: string; nudged?: boolean }>('artifacts.ask', { id: record.id, text: 'First' });
  assert.deepEqual([unheard.via, unheard.nudged], ['inbox', undefined]);
  assert.equal((await call<{ messages: string[] }>('hook', { event: 'UserPromptSubmit', harness: ref.harness, session: ref.session, workspace, pids: [] })).messages.length, 1);
  await call('hook', { event: 'Stop', harness: ref.harness, session: ref.session, workspace, pids: [] });

  const waiting = idle(ref);
  await until(() => daemon.artifactView(daemon.store.get(record.id)!).owner !== null && (daemon as unknown as { idleWaits: IdleWaits }).idleWaits.has(key));
  const sent = await call<{ via: string; nudged?: boolean }>('artifacts.ask', { id: record.id, text: 'Second' });
  assert.deepEqual([sent.via, sent.nudged], ['inbox', true], 'the page says it was sent, not that it waits for the next turn');
  assert.deepEqual(await waiting, { end: 'messages', artifacts: [{ url: `open-artifacts://artifact/${record.id}`, title: 'Plan' }] });
  assert.equal(daemon.inbox.count(key), 1, 'the wait took nothing');
  const { messages } = await call<{ messages: string[] }>('hook', { event: 'UserPromptSubmit', harness: ref.harness, session: ref.session, workspace, pids: [] });
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /Second/);
});

test('a session whose hook waits is listed as one to hand an artifact to, and one handed to it starts its turn', async () => {
  const ref: SessionRef = { harness: 'claude-code', session: 'idle-hand', workspace };
  const key = 'claude-code:idle-hand';
  daemon.harnesses.remember(ref);
  daemon.store.create({ root: join(workspace, 'its-own'), type: 'page', owner: ref, title: 'Its own' });
  const listed = async () => ((await (await fetch(`${state.url}/api/open-artifacts.harnesses`, { headers: { authorization: `Bearer ${state.token}` } })).json()) as HarnessesResponse).recent?.find((s) => s.key === key);
  assert.equal((await listed())?.waiting, undefined, 'nothing waits yet');

  const waiting = idle(ref);
  await until(() => (daemon as unknown as { idleWaits: IdleWaits }).idleWaits.has(key));
  const row = await listed();
  assert.deepEqual([row?.waiting, row?.session, row?.workspace], [true, 'idle-hand', workspace]);

  const record = daemon.store.create({ root: join(workspace, 'handed'), type: 'page', owner: null, title: 'Handed' });
  await call('artifacts.ask', { id: record.id, text: 'Make this one' });
  const out = await call<{ artifact: { owner: SessionRef | null }; delivered: unknown[] }>('artifacts.assign', { id: record.id, session: key });
  assert.deepEqual([out.artifact.owner?.session, out.delivered], ['idle-hand', [{ via: 'inbox' }]]);
  assert.deepEqual(await waiting, { end: 'messages', artifacts: [{ url: `open-artifacts://artifact/${record.id}`, title: 'Handed' }] });
  const { messages } = await call<{ messages: string[] }>('hook', { event: 'UserPromptSubmit', harness: ref.harness, session: ref.session, workspace, pids: [] });
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /Make this one/);
  assert.equal(daemon.inbox.peek('unowned').filter((m) => m.artifactId === record.id).length, 0);
});

test('a session that used an artifact of another session waits and can be picked for it, idle or in a turn', async () => {
  const other: SessionRef = { harness: 'antigravity', session: 'maker', workspace };
  const ref: SessionRef = { harness: 'claude-code', session: 'helper', workspace };
  const key = 'claude-code:helper';
  const hook = (event: string, session = ref.session) => call<{ messages: string[] }>('hook', { event, harness: ref.harness, session, workspace, pids: [] });
  const read = (id: string, session = ref.session) => call('tools.call', { name: 'Artifact', arguments: { action: 'read', url: `open-artifacts://artifact/${id}` }, caller: { ...ref, session } });
  const row = async (of = key) => ((await (await fetch(`${state.url}/api/open-artifacts.harnesses`, { headers: { authorization: `Bearer ${state.token}` } })).json()) as HarnessesResponse).recent?.find((s) => s.key === of);
  const owner = (id: string) => daemon.store.get(id)?.owner?.session;
  const record = daemon.store.create({ root: join(workspace, 'theirs'), type: 'page', owner: other, title: 'Theirs' });

  // It has the plugin but used no artifact: no process stays behind for it, and it is not offered.
  await hook('UserPromptSubmit');
  assert.equal(await row(), undefined);
  await hook('Stop');
  assert.deepEqual(await idle(ref), { end: 'none' });

  // It works on the other session's artifact: listed while the turn runs, and once that ended.
  await hook('UserPromptSubmit');
  await read(record.id);
  assert.equal(owner(record.id), 'maker', 'using an artifact does not take it over');
  assert.deepEqual([(await row())?.running, (await row())?.waiting], [true, undefined]);
  await hook('Stop');
  const waiting = idle(ref);
  await until(() => (daemon as unknown as { idleWaits: IdleWaits }).idleWaits.has(key));
  assert.deepEqual([(await row())?.running, (await row())?.waiting], [undefined, true]);

  // The person picks it on the page: their comment starts its turn.
  const out = await call<{ artifact: { owner: SessionRef | null } }>('artifacts.assign', { id: record.id, session: key, move: true });
  assert.equal(out.artifact.owner?.session, 'helper');
  await call('artifacts.ask', { id: record.id, text: 'Rename the steps' });
  assert.equal((await waiting).end, 'messages');
  assert.match((await hook('UserPromptSubmit')).messages.join(), /Rename the steps/);

  // Picked in the middle of a turn: the hook that ends the turn hands the comment over, and the turn goes on.
  const second = daemon.store.create({ root: join(workspace, 'theirs-2'), type: 'page', owner: other, title: 'Theirs too' });
  await read(second.id);
  assert.equal((await call<{ artifact: { owner: SessionRef | null } }>('artifacts.assign', { id: second.id, session: key, move: true })).artifact.owner?.session, 'helper');
  await call('artifacts.ask', { id: second.id, text: 'And the title' });
  assert.match((await hook('Stop')).messages.join(), /And the title/);

  // A day after it last used one, it is not kept waiting any more.
  const lone: SessionRef = { ...ref, session: 'long-ago' };
  await hook('UserPromptSubmit', 'long-ago');
  daemon.harnesses.used(lone, Date.now() - RECENT_SESSION_WINDOW_MS);
  await hook('Stop', 'long-ago');
  assert.deepEqual(await idle(lone), { end: 'none' });
});
