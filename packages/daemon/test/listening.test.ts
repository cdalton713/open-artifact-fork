/**
 * Whether a session hears of what its artifact's page sends (`TypeApiPresence.wakesIdle`), for an app that starts a turn
 * only through something each session runs itself (Claude Code). The page says "Waiting for the agent" while it does, and
 * "Claude gets this on its next turn: send it a message to start one" while it does not:
 * - not before anything of the session listens, nor once its turn ended with nothing left to listen;
 * - while a turn runs, which takes the messages as it ends;
 * - while its background `Stop` hook waits (`session.idle`), the desktop app;
 * - while its monitor or channel bridge reads the events (`monitor=` on the event stream), the terminal;
 * - each change reaches the open pages (the type events' `presence`);
 * - an app whose profile says it for all its sessions (Cursor, Codex) says the same as before.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { readSse, type DaemonState, type SessionRef, type TypeApiPresence } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('oa-listening-ws-');

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-shell-'), homeDir: tempDir('oa-home-') });
  state = (await readDaemon())!;
});
after(() => daemon.close());

const claude = (session: string): SessionRef => ({ harness: 'claude-code', session, workspace });
const owned = (ref: SessionRef): string => daemon.store.create({ root: join(workspace, `${ref.harness}-${ref.session}`), type: 'page', owner: ref, title: String(ref.session) }).id;

async function call(name: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}
const hook = async (event: string, ref: SessionRef, pids: number[] = []): Promise<void> => {
  assert.equal((await call('hook', { event, harness: ref.harness, session: ref.session, workspace: ref.workspace, pids })).status, 200);
};

const typeAuth = () => ({ Authorization: `Bearer ${daemon.typeToken('page')}` });
/** What the artifact's page is told of its agent. */
const wakes = async (id: string): Promise<boolean | undefined> =>
  ((await (await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: typeAuth() })).json()) as TypeApiPresence).wakesIdle;

async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.fail(what);
}

/** The Library event stream as a session's monitor opens it. */
async function monitor(query: Record<string, string>): Promise<() => void> {
  const abort = new AbortController();
  const res = await fetch(`${state.url}/api/open-artifacts.events?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${state.token}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  res.body!.pipeTo(new WritableStream()).catch(() => undefined);
  return () => abort.abort();
}

test('a session with nothing that listens is not woken, but one whose turn runs has the messages as it ends', async () => {
  const ref = claude('ide-1');
  const id = owned(ref);
  assert.equal(await wakes(id), false, 'no hook of it ran since the daemon started');
  // Its Shell is told the same, and hears of the change on the Library events.
  const seen = () => daemon.artifactView(daemon.store.require(id)).owner?.wakesIdle;
  assert.equal(seen(), false);
  const shell = new AbortController();
  const events = await fetch(`${state.url}/api/open-artifacts.events`, { signal: shell.signal });
  const heard: string[] = [];
  const reading = (async () => {
    for await (const { data } of readSse(events.body!)) heard.push(data);
  })().catch(() => undefined);
  await hook('UserPromptSubmit', ref);
  assert.equal(await wakes(id), true);
  assert.equal(seen(), undefined);
  await until(() => heard.some((data) => data.includes('harness/changed')), 'the Shell did not hear that it listens');
  shell.abort();
  await reading;
  // An IDE extension: its `Stop` hook runs, and nothing waits after it.
  await hook('Stop', ref);
  assert.equal(await wakes(id), false);
});

test('a session is woken while its background hook waits, and the open page hears of each change', async () => {
  const ref = claude('desk-1');
  const id = owned(ref);
  const page = new AbortController();
  const events = await fetch(`${state.url}/api/open-artifacts.type.events?ids=${id}`, { headers: typeAuth(), signal: page.signal });
  const said: Array<boolean | undefined> = [];
  const reading = (async () => {
    for await (const { event, data } of readSse(events.body!)) {
      const { wakesIdle } = event === 'presence' ? (JSON.parse(data) as TypeApiPresence) : { wakesIdle: said.at(-1) };
      if (!said.length || said.at(-1) !== wakesIdle) said.push(wakesIdle);
    }
  })().catch(() => undefined);
  await until(() => said.length === 1, 'the page was told nothing');

  await hook('UserPromptSubmit', ref);
  await hook('Stop', ref);
  await until(() => said.length === 3, 'the page did not hear of the turn');
  const app = new AbortController();
  const waiting = call('session.idle', { harness: ref.harness, session: ref.session, timeoutMs: 60_000 }, app.signal).catch(() => null);
  await until(() => said.length === 4, 'the page did not hear that the hook waits');
  assert.equal(await wakes(id), true);
  // The app closed, or ended the hook.
  app.abort();
  await waiting;
  await until(() => said.length === 5, 'the page did not hear that the hook is gone');
  assert.equal(await wakes(id), false);
  assert.deepEqual(said, [false, true, false, true, false]);
  page.abort();
  await reading;
});

test('from the message that wakes a session to the end of its turn, the page never says to write to it', async () => {
  const ref = claude('desk-2');
  const id = owned(ref);
  const waiting = call('session.idle', { harness: ref.harness, session: ref.session, timeoutMs: 60_000 });
  await until(() => wakes(id).then(Boolean), 'the hook does not wait');
  await call('artifacts.ask', { id, text: 'Shorten the title' });
  assert.equal(((await (await waiting).json()) as { end: string }).end, 'messages');
  assert.equal(await wakes(id), true, 'Claude Code is about to start the turn');
  await hook('UserPromptSubmit', ref);
  assert.equal(await wakes(id), true);
  await hook('Stop', ref);
  assert.equal(await wakes(id), true, 'its hook is about to wait again');
});

test('a session is woken while its own monitor reads the events, and not by the monitor of another', async () => {
  const [ref, other] = [claude('term-1'), claude('term-2')];
  const [id, otherId] = [owned(ref), owned(other)];
  const close = await monitor({ monitor: 'claude-code', session: 'term-1' });
  await until(() => wakes(id).then(Boolean), 'the monitor does not count');
  assert.equal(await wakes(otherId), false);
  close();
  await until(async () => !(await wakes(id)), 'a monitor that ended still counts');

  // One that knows its processes only: its session is the one a hook registered for them.
  const closeByPid = await monitor({ monitor: 'claude-code', pids: '99401,99400', workspace });
  assert.equal(await wakes(otherId), false);
  await hook('UserPromptSubmit', other, [99400]);
  await hook('Stop', other, [99400]);
  assert.equal(await wakes(otherId), true);
  assert.equal(await wakes(id), false);
  closeByPid();
  // A page's own event stream names no monitor.
  const closePage = await monitor({});
  await until(async () => !(await wakes(otherId)), 'the event stream of a page counts as a monitor');
  closePage();
});

test('an app that is woken, or not, whatever its session does says the same as before', async () => {
  const cursor: SessionRef = { harness: 'cursor', session: 'cursor-1', workspace };
  const inCursor = owned(cursor);
  await hook('UserPromptSubmit', cursor);
  assert.equal(await wakes(inCursor), false);
  assert.equal(await wakes(owned({ harness: 'codex', session: 'codex-1', workspace })), true);
  assert.equal(await wakes(owned({ harness: 'dsh', session: 'dsh-1', workspace })), true, 'its adapter takes wakes');
  assert.equal(await wakes(daemon.store.create({ root: join(workspace, 'nobody'), type: 'page', owner: null, title: 'Nobody' }).id), true);
});
