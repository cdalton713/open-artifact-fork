/**
 * The worker against the real daemon: one connection per harness at once (Claude Code and Codex agents in one Orca
 * workspace), and a page message for the Codex session held in its inbox (the daemon runs no `codex queue` for a held
 * message: packages/daemon/test/held-wake.test.ts) while the worker types its line into the idle terminal.
 *
 * It runs under `npm test`, which loads the daemon's TypeScript sources; `orca plugin test` (the panel's runner) skips it.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { DEFAULT_WAKE_LINE } from '../src/agents.mjs';
import { createWorker } from '../src/worker.mjs';

/** `npm test` preloads scripts/test-env.mjs, which sets this. */
const inRepo = !!process.env.OPEN_ARTIFACTS_HOME_WORKSPACE;

let daemon;
let kit;
let helpers;
let sessionKeyOf;
before(async () => {
  if (!inRepo) return;
  kit = await import('@openartifactsai/harness-kit');
  helpers = await import('../../../packages/daemon/test/helpers.ts');
  ({ sessionKeyOf } = await import('../../../packages/daemon/src/store.ts'));
  const { startDaemon } = await import('../../../packages/daemon/src/daemon.ts');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: helpers.tempDir('open-artifacts-shell-'), homeDir: helpers.tempDir('open-artifacts-no-home-') });
});
after(async () => {
  await daemon?.close();
});

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((done) => setTimeout(done, 20));
  }
}

test('two harnesses at once; a held message waits in the inbox and the idle Codex terminal gets the line', { skip: !inRepo && 'runs under npm test' }, async () => {
  const { api, createHarness, ensureDaemon, readDaemon } = kit;
  const { TEST_HOME, tempDir } = helpers;
  const workspace = tempDir('open-artifacts-orca-ws-');
  const sent = [];
  const orca = {
    log: () => undefined,
    host: {
      async call(method, params) {
        if (method === 'workspace.list') return { workspaces: [{ id: 'w1', kind: 'worktree', name: 'w1', path: workspace, branch: 'main', hostId: 'local' }] };
        if (method === 'agents.list')
          return {
            agents: [
              { terminalId: 't1', title: 'Claude', agent: 'claude', state: 'working', stateStartedAt: 0, sessionId: 'cc-1' },
              { terminalId: 't2', title: 'Codex', agent: 'codex', state: 'done', stateStartedAt: 0, sessionId: 'thread-1' },
            ],
          };
        if (method === 'terminal.sendText') {
          sent.push(params);
          return { accepted: true };
        }
        if (method === 'settings.get') return { settings: {} };
        return {};
      },
    },
    events: { on: () => ({ dispose() {} }) },
    commands: { register: () => ({ dispose() {} }) },
    panels: { handle() {}, post() {} },
  };
  const worker = createWorker(orca, {
    createHarness: (options) => createHarness({ ...options, autoStart: false }),
    readDaemon,
    ensureDaemon,
    api,
    runCli: null,
    home: TEST_HOME,
    timing: { landMs: 3000, settleMs: 10, settingsMs: 0 },
  });
  try {
    worker.activate();
    const claude = { harness: 'claude-code', session: 'cc-1', workspace };
    const codex = { harness: 'codex', session: 'thread-1', workspace };
    await until(() => worker.entries().get('claude-code:cc-1')?.attached);
    await until(() => worker.entries().get('codex:thread-1')?.attached && worker.connections().get('codex')?.harness?.connected && worker.connections().get('claude-code')?.harness?.connected);

    const record = daemon.store.create({ root: join(workspace, 'deck'), type: 'greeter', owner: codex, title: 'Deck' });
    const result = await daemon.wake.deliver(record.id, [], [{ id: 'r1', text: 'Warmer colors\nplease' }]);
    assert.equal(result.via, 'inbox');
    assert.equal(daemon.inbox.count(sessionKeyOf(codex)), 1, 'the message waits for the Codex hooks');
    await until(() => sent.length === 1);
    assert.deepEqual(sent[0], { terminalId: 't2', text: DEFAULT_WAKE_LINE, enter: true });
    assert.equal(daemon.inbox.count(sessionKeyOf(claude)), 0);
  } finally {
    await worker.deactivate();
  }
});
