/**
 * Agents in Orca's chats (its own chat window, not a terminal), on an Orca server with a screen of its own. Orca gives
 * such an agent no pane (`ORCA_PANE_KEY`) but the chat's id (`ORCA_AGENT_SESSION_ID`), which `open-artifacts hook` sends
 * and the daemon keeps with the session: messages from a page and a finished background task wake the idle chat
 * (`orca agent send`), and its pages open in Orca, as for an agent in one of Orca's terminals. In the Orca app on the
 * person's own computer the chat is woken too: the Orca plugin there types into terminals only.
 */

import { tempDir, until } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { artifactIdOf, artifactUrl, LIBRARY_ROUTES, taskMessage, type DaemonState, type SessionRef } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import type { HostRunResult } from '../src/host-starters.ts';
import { DEFAULT_WAKE_LINE } from '../src/orca-wake.ts';
import { files } from '../src/paths.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-orca-chat-ws-');
const CHAT = '3540ecf3-47c3-4876-b825-81bf5d6b3595';
const PANE = 'tab-3:6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const runs: string[][] = [];
const browsed: string[] = [];
const shown: Array<{ workspace: string; url: string }> = [];
const nudged: Array<{ target: SessionRef; artifactId?: string }> = [];
/** What Orca says of the chat, and what it answers to `agent send`. */
let chat: Record<string, unknown> = {};
let sent: () => HostRunResult;
/** What `orca status` says the Orca is. */
let installMode = 'unsupported-headless-serve';
/** Moves the clock past the ten minutes the daemon keeps that answer. */
let skew = 0;
const ok = (result: unknown): HostRunResult => ({ ok: true, stdout: JSON.stringify({ ok: true, result }) });

before(async () => {
  const shellDir = tempDir('open-artifacts-shell-');
  writeFileSync(join(shellDir, 'index.html'), '<!doctype html><title>shell</title>');
  daemon = await startDaemon({
    port: 0,
    quiet: true,
    shellDir,
    homeDir: shellDir,
    launchDesktop: null,
    browse: (url) => (browsed.push(url), true),
    openInOrca: async (ws, url) => (shown.push({ workspace: ws, url }), true),
    nudge: (target, payload) => void nudged.push({ target, artifactId: payload.artifactId }),
    orcaWake: {
      program: () => '/opt/orca',
      run: async (_command, args) => {
        runs.push(args);
        if (args[0] === 'status') return ok({ app: { running: true }, runtime: { reachable: true, remoteUpdateSupport: { installMode } } });
        // A chat's row, as Orca 1.4.324 gives it: no `hasLivePty`, no `agentWait`.
        if (args[0] === 'worktree') {
          return ok({
            worktrees: [
              {
                path: workspace,
                agents: [
                  { paneKey: `structured-agent-session-${CHAT}:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f`, address: `orca_session_id:${CHAT}`, orcaSessionId: CHAT, agentType: 'antigravity', state: 'done', stateStartedAt: Date.now() - 60_000, ...chat },
                ],
              },
            ],
          });
        }
        return sent();
      },
      // The server has a virtual display.
      screen: () => true,
      now: () => Date.now() + skew,
      timing: { firstMs: 20, maxMs: 60, settleMs: 0 },
    },
  });
  state = (await readDaemon())!;
});

after(() => daemon.close());

beforeEach(() => {
  chat = {};
  installMode = 'unsupported-headless-serve';
  skew += 11 * 60_000;
  sent = () => ok({ status: 'accepted', receipt: { kind: 'chat', orcaSessionId: CHAT, delivery: 'admitted_submitted' } });
  for (const list of [runs, browsed, shown, nudged]) list.length = 0;
});

/** The hook of an Antigravity agent, run as the agent runs it: with the environment Orca gives a chat's agent. */
const hook = async (session: string, event: string, env: Record<string, string | undefined> = { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: CHAT }): Promise<string> => {
  const ran = await runTestCli(['hook', event, '--harness', 'antigravity'], {
    cwd: workspace,
    env: { ORCA_PANE_KEY: undefined, ORCA_AGENT_SESSION_ID: undefined, ORCA_STRUCTURED_SESSION: undefined, ...env },
    stdin: JSON.stringify({ conversationId: session, workspacePaths: [workspace] }),
  });
  assert.equal(ran.code, 0, ran.stderr);
  return ran.stdout;
};
const agent = (session: string): SessionRef => ({ harness: 'antigravity', session, workspace });
const publish = async (title: string, caller: SessionRef) => artifactIdOf(String(((await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title, open: 'never' }, caller)) as Record<string, unknown>).url))!;
const ask = (id: string, text: string) => api<{ via: string }>(state, LIBRARY_ROUTES.ask, { id, text });
const messages = () => runs.filter((args) => args[0] !== 'status' && args[0] !== 'worktree');
const log = () => readFileSync(join(files.logs(), 'daemon.log'), 'utf8');

// Issue #225: an idle agent in an Orca chat was never woken: its hooks named no pane, so the message went
// to Antigravity's own nudge, for an app that does not run on a server, and the chat waited until the person wrote.
test('orca chat: a request from the page wakes the idle agent through the chat, not through its app', async () => {
  await hook('chat-idle', 'SessionStart');
  const id = await publish('Chat board', agent('chat-idle'));
  assert.equal((await ask(id, 'Make the title blue')).via, 'inbox');
  await until(() => messages().length + nudged.length > 0, 5000);
  assert.deepEqual(nudged, [], "the app's own nudge did not run");
  assert.deepEqual(messages(), [['agent', 'send', '--id', `orca_session_id:${CHAT}`, '--text', DEFAULT_WAKE_LINE, '--json']]);
  await until(() => log().includes('orca wake: sent the wake line for antigravity:chat-idle'), 5000);
  // The turn the line started hands the request over; nothing more is sent.
  assert.match(await hook('chat-idle', 'PreInvocation'), /Make the title blue/);
  await until(() => daemon.orcaWaker.pending.size === 0, 5000);
  assert.equal(messages().length, 1);
});

test('orca chat: a finished background task wakes the idle agent too, once its turn ended', async () => {
  chat = { state: 'working' };
  await hook('chat-task', 'SessionStart');
  const id = await publish('Task board', agent('chat-task'));
  const { text, source } = taskMessage(daemon.store.require(id), { task: 'media-1', action: 'media', result: { files: 12 } }, { viewUrl: 'http://127.0.0.1/view' });
  assert.match(text, /^\[Artifact task finished\]/);
  await daemon.wake.send(agent('chat-task'), { artifact: artifactUrl(id), artifactId: id, text, source });
  await until(() => runs.filter((args) => args[0] === 'worktree').length >= 2, 5000);
  assert.deepEqual(messages(), [], 'nothing while it works');
  chat = {};
  await until(() => messages().length > 0, 5000);
  assert.deepEqual(messages(), [['agent', 'send', '--id', `orca_session_id:${CHAT}`, '--text', DEFAULT_WAKE_LINE, '--json']]);
});

// Issue #225: the page of an agent in a chat opened in the browser of the server's virtual display.
test('orca chat: an agent page opens in Orca, not in the browser of a server that has a screen', async () => {
  await hook('chat-page', 'SessionStart');
  const id = await publish('Page board', agent('chat-page'));
  const opened = (await daemon.tools.call('Artifact', { action: 'open', url: `open-artifacts://artifact/${id}` }, agent('chat-page'))) as Record<string, unknown>;
  assert.equal(opened.opened_in, 'orca');
  assert.deepEqual(shown, [{ workspace, url: opened.view_url }]);
  assert.deepEqual(browsed, []);
});

test('orca chat: in the Orca app on this computer the idle chat is woken as well, with no setting changed; an agent in a terminal waits for the plugin to say so', async () => {
  installMode = 'interactive';
  await hook('chat-app', 'SessionStart');
  await until(() => daemon.orcaKind.known() === 'desktop', 5000);
  const id = await publish('App board', agent('chat-app'));
  await ask(id, 'Make the title green');
  await until(() => messages().length + nudged.length > 0, 5000);
  assert.equal(nudged.length, 0, "the app's own nudge did not run");
  assert.deepEqual(messages(), [['agent', 'send', '--id', `orca_session_id:${CHAT}`, '--text', DEFAULT_WAKE_LINE, '--json']]);
  assert.match(await hook('chat-app', 'PreInvocation'), /Make the title green/);

  await hook('terminal-app', 'SessionStart', { ORCA_PANE_KEY: PANE });
  const other = await publish('Terminal board', agent('terminal-app'));
  await ask(other, 'Make the title red');
  await until(() => nudged.length > 0, 5000);
  assert.equal(nudged[0]!.target.session, 'terminal-app');
  assert.equal(messages().length, 1);
});

test('orca chat: the chat is kept with the session its hook names, passes to the one that has it next, and is dropped when the agent left Orca', async () => {
  const known = () => (JSON.parse(readFileSync(files.sessions(), 'utf8')) as { sessions: Record<string, { orca?: unknown }> }).sessions;
  await hook('chat-first', 'SessionStart');
  assert.deepEqual(known()['antigravity:chat-first']?.orca, { chat: CHAT });
  // The chat starts a new conversation: its agent has another session now.
  await hook('chat-second', 'SessionStart');
  assert.equal(known()['antigravity:chat-first']?.orca, undefined);
  assert.deepEqual(known()['antigravity:chat-second']?.orca, { chat: CHAT });
  // The same conversation goes on in a terminal, then outside Orca.
  await hook('chat-second', 'PreInvocation', { ORCA_PANE_KEY: PANE });
  assert.deepEqual(known()['antigravity:chat-second']?.orca, { pane: PANE });
  await hook('chat-second', 'PreInvocation', {});
  assert.equal(known()['antigravity:chat-second']?.orca, undefined);
  await hook('chat-second', 'PreInvocation', { ORCA_AGENT_SESSION_ID: `${CHAT} --now` });
  assert.equal(known()['antigravity:chat-second']?.orca, undefined, 'not an id Orca makes');
});
