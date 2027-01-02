/**
 * The worker against the real daemon, with a stand-in for Orca's command line: one connection per harness at once
 * (Claude Code and Codex agents in one Orca workspace), and a page message for an idle agent, which waits in the
 * session's inbox while the daemon types its line into the agent's terminal (`orca terminal send`). The worker types
 * nothing itself.
 *
 * It runs under `npm test`, which loads the daemon's TypeScript sources; `orca plugin test` (the panel's runner) skips it.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { DEFAULT_WAKE_LINE } from '../src/agents.mjs';
import { createWorker } from '../src/worker.mjs';

/** `npm test` preloads scripts/test-env.mjs, which sets this. */
const inRepo = !!process.env.OPEN_ARTIFACTS_HOME_WORKSPACE;
const skip = !inRepo && 'runs under npm test';

let daemon;
let kit;
let helpers;
let sessionKeyOf;
/** What Orca's command line was asked, and the agents its `worktree ps` lists. */
const runs = [];
let rows = [];
const ok = (result) => ({ ok: true, stdout: JSON.stringify({ ok: true, result }) });

before(async () => {
  if (!inRepo) return;
  kit = await import('@openartifactsai/harness-kit');
  helpers = await import('../../../packages/daemon/test/helpers.ts');
  ({ sessionKeyOf } = await import('../../../packages/daemon/src/store.ts'));
  const { startDaemon } = await import('../../../packages/daemon/src/daemon.ts');
  daemon = await startDaemon({
    port: 0,
    quiet: true,
    shellDir: helpers.tempDir('open-artifacts-shell-'),
    homeDir: helpers.tempDir('open-artifacts-no-home-'),
    nudge: () => undefined,
    orcaWake: {
      program: () => '/opt/orca',
      run: async (_command, args) => {
        runs.push(args);
        if (args[0] === 'status') return ok({ runtime: { remoteUpdateSupport: { installMode: 'interactive' } } });
        if (args[0] === 'worktree') return ok({ worktrees: [{ agents: rows }] });
        return ok({ send: { accepted: true } });
      },
      // The person's own computer, with the Orca app.
      screen: () => true,
      timing: { firstMs: 20, maxMs: 100, settleMs: 0 },
    },
  });
});
after(async () => {
  await daemon?.close();
});
beforeEach(() => {
  runs.length = 0;
  rows = [];
});

const stops = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((done) => setTimeout(done, 20));
  }
}
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const agent = (kind, sessionId, terminalId, state = 'done') => ({ terminalId, title: kind, agent: kind, state, stateStartedAt: 0, sessionId });
/** The `worktree ps` row of an agent in the terminal `address`. */
const row = (address, agentType, state = 'done') => ({ paneKey: `${address}:00000000-0000-4000-8000-000000000000`, agentType, address, state, stateStartedAt: Date.now() - 60_000, agentWait: null, hasLivePty: true });
/** The lines Orca's command line was asked to type, and where. */
const lines = () => runs.filter((args) => args[0] === 'terminal' && args[1] === 'send').map((args) => ({ terminal: args[args.indexOf('--terminal') + 1], text: args[args.indexOf('--text') + 1] }));

/** A worker in a stand-in Orca whose workspace in front is `front`: like Orca, it types only into that one's terminals. */
async function startWorker({ workspaces, agents, settings = {}, front = null }) {
  const handlers = {};
  const typed = [];
  const state = { workspaces, agents, settings };
  const orca = {
    log: () => undefined,
    host: {
      async call(method, params) {
        if (method === 'workspace.list') return { workspaces: state.workspaces, truncated: false };
        if (method === 'agents.list') return { agents: state.agents[params.workspaceId] ?? [] };
        if (method === 'terminal.sendText') {
          if (!(state.agents[front] ?? []).some((item) => item.terminalId === params.terminalId)) throw new Error('terminal is outside the active worktree');
          typed.push(params);
          return { accepted: true };
        }
        if (method === 'settings.get') return { settings: state.settings };
        return {};
      },
    },
    events: { on: (event, handler) => ((handlers[event] = handler), { dispose() {} }) },
    commands: { register: () => ({ dispose() {} }) },
    panels: { handle: (name, handler) => (handlers[name] = handler), post() {} },
  };
  const worker = createWorker(orca, {
    createHarness: (options) => kit.createHarness({ ...options, autoStart: false }),
    readDaemon: kit.readDaemon,
    ensureDaemon: kit.ensureDaemon,
    api: kit.api,
    runCli: null,
    home: helpers.TEST_HOME,
    timing: { settingsMs: 0, refreshMs: 10 },
  });
  worker.activate();
  stops.push(() => worker.deactivate());
  return { worker, state, typed, emit: (event, payload) => handlers[event]?.(payload), request: (name, input) => handlers[name](input) };
}

const ws = (id, path, extra = {}) => ({ id, kind: 'worktree', name: id, path, branch: 'main', hostId: 'local', ...extra });
const artifactOf = (owner, title) => daemon.store.create({ root: join(owner.workspace, title.toLowerCase().replace(/\W+/g, '-')), type: 'greeter', owner, title });

test('two harnesses at once; a message waits in the inbox and the idle Codex terminal gets the line', { skip }, async () => {
  const workspace = helpers.tempDir('open-artifacts-orca-ws-');
  const claude = { harness: 'claude-code', session: 'cc-1', workspace };
  const codex = { harness: 'codex', session: 'thread-1', workspace };
  rows = [row('t1', 'claude', 'working'), row('t2', 'codex')];
  const { worker, typed } = await startWorker({ workspaces: [ws('w1', workspace)], agents: { w1: [agent('claude', 'cc-1', 't1', 'working'), agent('codex', 'thread-1', 't2')] }, front: 'w1' });
  await until(() => worker.entries().get('claude-code:cc-1')?.attached && worker.entries().get('codex:thread-1')?.attached);

  const result = await daemon.wake.deliver(artifactOf(codex, 'Deck').id, [], [{ id: 'r1', text: 'Warmer colors\nplease' }]);
  assert.equal(result.via, 'inbox');
  assert.equal(daemon.inbox.count(sessionKeyOf(codex)), 1, 'the message waits for the Codex hooks');
  await until(() => lines().length === 1);
  assert.deepEqual(lines(), [{ terminal: 't2', text: DEFAULT_WAKE_LINE }]);
  assert.equal(daemon.inbox.count(sessionKeyOf(claude)), 0);
  await pause(300);
  assert.equal(lines().length, 1, 'one line for the message, however long it waits');
  assert.deepEqual(typed, [], 'the worker types nothing itself');
  assert.equal((await import('../../../packages/daemon/src/orca-wake.ts')).DEFAULT_WAKE_LINE, DEFAULT_WAKE_LINE, "the setting's default is the daemon's line");
});

// 2026-12-28 (issue #225): attaching a session took what waited in its inbox out of the daemon, and the plugin only
// logged how much it was: the agent was woken, and its hook found nothing to hand over.
test('messages that wait when the plugin attaches a session stay in its inbox, and its idle agent is woken for them', { skip }, async () => {
  const workspace = helpers.tempDir('open-artifacts-orca-ws-');
  const cursor = { harness: 'cursor', session: 'waited-1', workspace };
  const id = artifactOf(cursor, 'Waiting deck').id;
  await daemon.wake.deliver(id, [], [{ id: 'r1', text: 'Sent before Orca was open' }]);
  assert.equal(daemon.inbox.count(sessionKeyOf(cursor)), 1);
  await pause(150);
  assert.deepEqual(lines(), [], 'at a screen, with no plugin, nothing is typed into a terminal');

  rows = [row('t5', 'cursor')];
  const { worker } = await startWorker({ workspaces: [ws('w1', workspace)], agents: { w1: [agent('cursor', 'waited-1', 't5')] }, front: 'w1' });
  await until(() => worker.entries().get('cursor:waited-1')?.attached);
  assert.deepEqual(daemon.inbox.peek(sessionKeyOf(cursor)).map((message) => message.text.includes('Sent before Orca was open')), [true], 'the message is there for the turn');
  await until(() => lines().length === 1);
  assert.equal(lines()[0].terminal, 't5');
  assert.ok(worker.pending().has(id), 'the bell knows it waits');
});

// 2026-12-28 (issue #225): with "Wake idle agents" off, or in a chat, nothing even woke the agent, and the messages
// were gone all the same.
test('with waking off in Orca, what waits stays in the inbox too, and nothing is typed', { skip }, async () => {
  const workspace = helpers.tempDir('open-artifacts-orca-ws-');
  const cursor = { harness: 'cursor', session: 'off-1', workspace };
  const id = artifactOf(cursor, 'Quiet deck').id;
  await daemon.wake.deliver(id, [], [{ id: 'r1', text: 'First' }]);
  rows = [row('t6', 'cursor')];
  const { worker, state } = await startWorker({ workspaces: [ws('w1', workspace)], agents: { w1: [agent('cursor', 'off-1', 't6')] }, settings: { wakeIdleAgents: false }, front: 'w1' });
  await until(() => worker.entries().get('cursor:off-1')?.attached);
  await daemon.wake.deliver(id, [], [{ id: 'r2', text: 'Second' }]);
  await pause(300);
  assert.equal(daemon.inbox.count(sessionKeyOf(cursor)), 2);
  assert.deepEqual(lines(), []);

  // Turned on again: the daemon hears it, and wakes the agent for what waits.
  state.settings = {};
  await worker.sync();
  await until(() => lines().length === 1);
});

// 2026-12-28 (issue #225): Orca lets a plugin type only into the workspace in front. A message for an agent in another
// one was refused there, and never tried again.
test('an idle agent in a workspace that is not in front is woken', { skip }, async () => {
  const front = helpers.tempDir('open-artifacts-orca-front-');
  const behind = helpers.tempDir('open-artifacts-orca-behind-');
  const cursor = { harness: 'cursor', session: 'behind-1', workspace: behind };
  rows = [row('t8', 'cursor')];
  const { worker } = await startWorker({ workspaces: [ws('w1', front), ws('w2', behind)], agents: { w1: [], w2: [agent('cursor', 'behind-1', 't8')] }, front: 'w1' });
  await until(() => worker.entries().get('cursor:behind-1')?.attached);
  await daemon.wake.deliver(artifactOf(cursor, 'Deck behind').id, [], [{ id: 'r1', text: 'Still there?' }]);
  await until(() => lines().length === 1);
  assert.equal(lines()[0].terminal, 't8');
});

// 2026-12-28 (issue #225): a workspace whose agents are all in chats has no terminals, and the plugin took that for no
// agents: each read of the list detached the chat that its last status had attached.
test('a workspace with only chats: its session stays attached', { skip }, async () => {
  const workspace = helpers.tempDir('open-artifacts-orca-ws-');
  const status = { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null };
  const { worker, emit } = await startWorker({ workspaces: [ws('w1', workspace, { status })], agents: { w1: [agent('antigravity', 'chat-1', null)] } });
  emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'structured-agent-session-abcdefgh:0', state: 'done', receivedAt: 1, sessionId: 'chat-1' });
  await until(() => worker.entries().get('antigravity:chat-1')?.attached);
  await worker.sync();
  await worker.sync();
  assert.ok(worker.entries().get('antigravity:chat-1')?.attached, 'still attached');
  assert.equal(daemon.harnesses.sessions.get('antigravity:chat-1')?.status, 'idle');
});
