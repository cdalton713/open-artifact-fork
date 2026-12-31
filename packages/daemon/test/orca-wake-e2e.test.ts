/**
 * An idle agent in an Orca terminal woken by the daemon itself, against a stand-in `#!` Orca CLI script, using
 * shortened `orcaWake.timing` so the full wake cycle verifies in <2s instead of sleeping 16s+.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { ORCA_WAKE_TIMING } from '../src/orca-wake.ts';

const skip = process.platform === 'win32' ? 'the stand-in for Orca is a #! script' : false;
const PANE = 'tab-e2e:0f1e2d3c-4b5a-4968-8776-655443322110';
const LINE = 'Open Artifacts: new messages from an artifact page are waiting. Handle them.';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('an idle agent in an Orca terminal, woken by the daemon', { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let workspace: string;
  let ranFile: string;
  let stateFile: string;
  let scriptFile: string;
  let holdFile: string;
  let id: string;
  let orcaData: string;

  const runs = (): Array<{ args: string[]; cwd: string; env: Record<string, string> }> =>
    fs.existsSync(ranFile)
      ? fs.readFileSync(ranFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [];
  const ps = () => runs().filter((r) => r.args[0] === 'worktree');
  const sends = () => runs().filter((r) => r.args[0] === 'terminal');
  const daemonLog = () => fs.readFileSync(path.join(TEST_HOME, 'logs', 'daemon.log'), 'utf8');
  const agentIs = (agentState: string, startedAgoMs = 0) =>
    fs.writeFileSync(stateFile, JSON.stringify({ state: agentState, stateStartedAt: Date.now() - startedAgoMs }));

  const cli = async (args: string[], options: { env?: Record<string, string | undefined>; stdin?: string } = {}): Promise<string> => {
    const r = await runTestCli(args, { cwd: workspace, ...options });
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  const hook = (event: string) =>
    cli(['hook', event, '--harness', 'cursor'], {
      env: { ORCA_PANE_KEY: PANE },
      stdin: JSON.stringify({ conversation_id: 'cursor-e2e', workspace_roots: [workspace] }),
    });

  before(async () => {
    const root = tempDir('open-artifacts-orca-wake-');
    const types = path.join(root, 'types');
    const note = path.join(types, 'note');
    fs.mkdirSync(note, { recursive: true });
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(note, 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');
    workspace = path.join(root, 'work');
    fs.mkdirSync(workspace);
    orcaData = path.join(root, 'orca-data');

    ranFile = path.join(root, 'orca-ran.jsonl');
    stateFile = path.join(root, 'orca-agent.json');
    scriptFile = path.join(root, 'orca');
    holdFile = path.join(root, 'orca-hold');
    fs.writeFileSync(
      scriptFile,
      `#!${process.execPath}\n` +
        `const fs = require('node:fs');\n` +
        `const args = process.argv.slice(2);\n` +
        `const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('ORCA_')));\n` +
        `fs.appendFileSync(${JSON.stringify(ranFile)}, JSON.stringify({ args, cwd: process.cwd(), env }) + '\\n');\n` +
        `const say = (v) => console.log(JSON.stringify(v));\n` +
        `if (args[0] === 'worktree' && args[1] === 'ps') {\n` +
        // It answers once the test lets it.
        `  for (let i = 0; i < 1000 && fs.existsSync(${JSON.stringify(holdFile)}); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);\n` +
        `  const agent = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));\n` +
        `  say({ ok: true, result: { worktrees: [{ path: ${JSON.stringify(workspace)}, agents: [{ paneKey: ${JSON.stringify(PANE)}, address: 'term_e2e', agentType: 'cursor', hasLivePty: true, agentWait: null, ...agent }] }], totalCount: 1, truncated: false } });\n` +
        `} else if (args[0] === 'terminal' && args[1] === 'send') say({ ok: true, result: { send: { accepted: true } } });\n` +
        `else { say({ ok: false, error: { code: 'invalid_argument', message: 'unknown command: ' + args.join(' ') } }); process.exit(1); }\n`,
      { mode: 0o755 },
    );
    agentIs('working');

    process.env.OPEN_ARTIFACTS_USER_TYPES = types;
    process.env.OPEN_ARTIFACTS_ORCA = scriptFile;
    const shellDir = path.join(root, 'shell');
    fs.mkdirSync(shellDir, { recursive: true });
    daemon = await startDaemon({
      port: 0,
      quiet: true,
      shellDir,
      homeDir: path.join(shellDir, 'no-home'),
      orcaWake: {
        env: { ...process.env, OPEN_ARTIFACTS_ORCA: scriptFile, ORCA_PANE_KEY: 'stale:1', ORCA_WORKTREE_ID: 'stale-worktree', ORCA_CLI_CWD: '/', ORCA_USER_DATA_PATH: orcaData },
        timing: { ...ORCA_WAKE_TIMING, firstMs: 120, maxMs: 250, settleMs: 100 },
      },
    });
    state = (await readDaemon())!;
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) the person turns waking on with config set, and config get reads it back', async () => {
    assert.match(await cli(['config', 'set', 'orca.wakeIdleAgents', 'on']), /orca\.wakeIdleAgents = on/);
    assert.equal((await cli(['config', 'get', 'orca.wakeIdleAgents'])).trim(), 'on');
    assert.equal((await cli(['config', 'get', 'orca.wakeLine'])).trim(), LINE);
  });

  it('(b) a request from the page: nothing while the agent works; one line once it is idle', async () => {
    await hook('sessionStart');
    const made = JSON.parse(
      await cli(['artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/note', title: 'Server notes', open: 'never' }), '--session', 'cursor-e2e', '--harness', 'cursor']),
    );
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    id = String(made.url).replace('open-artifacts://artifact/', '');
    const asked = await api<{ via?: string }>(state, 'artifacts.ask', { id, text: 'Add a closing line' });
    assert.equal(asked.via, 'inbox');

    await until(() => ps().length >= 1, 10_000);
    await sleep(250);
    assert.equal(sends().length, 0, 'nothing typed into a working agent');
    assert.deepEqual(ps()[0]!.args, ['worktree', 'ps', '--json', '--agent-wait', '--limit', '10000']);

    agentIs('done', 5000);
    await until(() => sends().length >= 1 && daemonLog().includes('orca wake: typed the wake line for cursor:cursor-e2e'), 10_000);
    const [sent] = sends();
    assert.deepEqual(sent!.args, ['terminal', 'send', '--terminal', 'term_e2e', '--text', LINE, '--enter', '--json']);
    for (const run of [...ps(), sent!]) {
      assert.equal(fs.realpathSync(run.cwd), fs.realpathSync(workspace), "run in the agent's folder");
      assert.deepEqual(run.env, { ORCA_USER_DATA_PATH: orcaData }, 'only which Orca reaches the command line');
    }
    assert.match(daemonLog(), /orca wake: typed the wake line for cursor:cursor-e2e/);
    const reads = ps().length;
    await until(() => ps().length > reads, 5_000);
    assert.equal(sends().length, 1, 'one line for the request');
  });

  it('(c) the hook of the turn the line started takes the request: no more reading, nothing more typed', async () => {
    const answer = JSON.parse(await hook('postToolUse'));
    assert.match(answer.additional_context, /Add a closing line/);
    await until(() => daemonLog().includes('orca wake: cursor:cursor-e2e took its messages'), 10_000);
    const reads = ps().length;
    await sleep(500);
    assert.equal(ps().length, reads, 'Orca is not read any more');
    assert.equal(sends().length, 1);
  });

  // Issue #244: the inbox was looked at only before `worktree ps` ran.
  it('(d) a hook takes the request while Orca is asked who is idle: nothing is typed', async () => {
    const took = () => daemonLog().split('orca wake: cursor:cursor-e2e took its messages').length - 1;
    const [reads, before] = [ps().length, took()];
    agentIs('done', 5000);
    fs.writeFileSync(holdFile, '');
    try {
      await api(state, 'artifacts.ask', { id, text: 'Make the heading shorter' });
      await until(() => ps().length > reads, 10_000);
      assert.match(JSON.parse(await hook('postToolUse')).additional_context, /Make the heading shorter/);
    } finally {
      fs.rmSync(holdFile, { force: true });
    }
    await until(() => took() > before, 10_000);
    assert.equal(sends().length, 1, 'only the line of (b)');
    assert.equal(ps().length, reads + 1, 'forgotten with that read');
  });
});
