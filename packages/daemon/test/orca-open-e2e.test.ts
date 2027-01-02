/**
 * An agent's page in Orca (`OPEN_ARTIFACTS_BROWSER=orca` + stand-in `#!` Orca CLI script):
 *
 *  (a) `Artifact open`: Orca lists no tab of the artifact, so `tab create --url <view_url> --worktree active --json
 *      --focus` opens one in the agent's folder without the daemon's stale `ORCA_WORKTREE_ID` / `ORCA_CLI_CWD`.
 *  (b) The same artifact again: `tab switch` brings it to the front, no second tab is opened.
 *  (c) `OPEN_ARTIFACTS_BROWSER=none`: nothing opens by itself, Orca is never asked, and the agent gets the link.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runCli } from '../src/bin/cli-main.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const skip = process.platform === 'win32' ? 'the stand-in for Orca is a #! script' : false;

describe("an agent's page in Orca, where the browser does not open it", { skip }, () => {
  const daemons: Daemon[] = [];
  let workspace: string;
  let ranFile: string;
  let scriptFile: string;
  let orcaData: string;
  let orcaHome: string;
  let made: Record<string, any>;
  let typesDir: string;

  const runs = (): Array<{ args: string[]; cwd: string; env: Record<string, string> }> =>
    fs.existsSync(ranFile)
      ? fs.readFileSync(ranFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [];

  async function bootDaemon(label: string, envOverlay: Record<string, string | undefined>): Promise<string> {
    const root = tempDir(`open-artifacts-orca-${label}-`);
    const home = path.join(root, 'home');
    const shellDir = path.join(root, 'shell');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(shellDir, { recursive: true });
    const prevHome = process.env.OPEN_ARTIFACTS_HOME;
    const prevBrowser = process.env.OPEN_ARTIFACTS_BROWSER;
    const prevOrca = process.env.OPEN_ARTIFACTS_ORCA;
    const prevServers = process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME;
    const prevOrcaVars: Record<string, string | undefined> = {};
    for (const key of ['ORCA_WORKTREE_ID', 'ORCA_CLI_CWD', 'ORCA_PANE_KEY', 'ORCA_USER_DATA_PATH']) {
      prevOrcaVars[key] = process.env[key];
      delete process.env[key];
    }
    process.env.OPEN_ARTIFACTS_HOME = home;
    process.env.OPEN_ARTIFACTS_USER_TYPES = typesDir;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = path.join(root, 'type-servers');
    process.env.OPEN_ARTIFACTS_ORCA = scriptFile;
    for (const [k, v] of Object.entries(envOverlay)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      const daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
      daemons.push(daemon);
    } finally {
      if (prevHome === undefined) delete process.env.OPEN_ARTIFACTS_HOME;
      else process.env.OPEN_ARTIFACTS_HOME = prevHome;
      if (prevBrowser === undefined) delete process.env.OPEN_ARTIFACTS_BROWSER;
      else process.env.OPEN_ARTIFACTS_BROWSER = prevBrowser;
      if (prevOrca === undefined) delete process.env.OPEN_ARTIFACTS_ORCA;
      else process.env.OPEN_ARTIFACTS_ORCA = prevOrca;
      if (prevServers === undefined) delete process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME;
      else process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = prevServers;
      for (const [k, v] of Object.entries(prevOrcaVars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    return home;
  }

  const artifact = async (home: string, args: Record<string, unknown>, browser: string): Promise<Record<string, any>> => {
    const r = await runCli(['artifact', JSON.stringify(args), '--session', 'orca-e2e', '--harness', 'claude-code'], {
      cwd: workspace,
      env: {
        OPEN_ARTIFACTS_HOME: home,
        OPEN_ARTIFACTS_USER_TYPES: typesDir,
        OPEN_ARTIFACTS_ORCA: scriptFile,
        OPEN_ARTIFACTS_BROWSER: browser,
        ORCA_WORKTREE_ID: undefined,
        ORCA_CLI_CWD: undefined,
        ORCA_PANE_KEY: undefined,
        ORCA_USER_DATA_PATH: orcaData,
      },
    });
    try {
      return JSON.parse(r.stdout) as Record<string, any>;
    } catch {
      assert.fail(`artifact ${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    }
  };

  before(async () => {
    const root = tempDir('open-artifacts-orca-open-');
    typesDir = path.join(root, 'types');
    const note = path.join(typesDir, 'note');
    fs.mkdirSync(note, { recursive: true });
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(note, 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');
    workspace = path.join(root, 'work');
    fs.mkdirSync(workspace);

    ranFile = path.join(root, 'orca-ran.jsonl');
    const tabs = path.join(root, 'orca-tabs.json');
    scriptFile = path.join(root, 'orca');
    orcaData = path.join(root, 'orca-data');
    fs.writeFileSync(
      scriptFile,
      `#!${process.execPath}\n` +
        `const fs = require('node:fs');\n` +
        `const args = process.argv.slice(2);\n` +
        `const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('ORCA_')));\n` +
        `fs.appendFileSync(${JSON.stringify(ranFile)}, JSON.stringify({ args, cwd: process.cwd(), env }) + '\\n');\n` +
        `const tabs = fs.existsSync(${JSON.stringify(tabs)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(tabs)}, 'utf8')) : [{ url: 'http://127.0.0.1:1/a/art_elsewhere', browserPageId: 'page-elsewhere' }];\n` +
        `const value = (flag) => args[args.indexOf(flag) + 1];\n` +
        `const say = (v) => console.log(JSON.stringify(v));\n` +
        `if (args[0] === 'tab' && args[1] === 'list') say({ ok: true, result: { tabs } });\n` +
        `else if (args[0] === 'tab' && args[1] === 'create') {\n` +
        `  const tab = { url: value('--url'), browserPageId: 'page-' + tabs.length };\n` +
        `  fs.writeFileSync(${JSON.stringify(tabs)}, JSON.stringify([...tabs, tab]));\n` +
        `  say({ ok: true, result: { tab } });\n` +
        `} else if (args[0] === 'tab' && args[1] === 'switch') say({ ok: true, result: { tab: tabs.find((t) => t.browserPageId === value('--page')) } });\n` +
        `else { say({ ok: false, error: { code: 'invalid_argument', message: 'unknown command: ' + args.join(' ') } }); process.exit(1); }\n`,
      { mode: 0o755 },
    );

    orcaHome = await bootDaemon('daemon', {
      OPEN_ARTIFACTS_BROWSER: 'orca',
      ORCA_WORKTREE_ID: 'stale-worktree',
      ORCA_CLI_CWD: '/',
      ORCA_PANE_KEY: 'stale-pane',
      ORCA_USER_DATA_PATH: orcaData,
    });
  });

  after(async () => {
    for (const daemon of daemons) {
      daemon.close();
      await daemon.drained();
    }
  });

  it("(a) Artifact open: a new tab in the Orca workspace that holds the agent's folder, without the daemon's stale Orca variables", async () => {
    made = await artifact(orcaHome, { action: 'publish', type_url: 'open-artifacts://type/note', title: 'Server notes', open: 'never' }, 'orca');
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    const opened = await artifact(orcaHome, { action: 'open', url: made.url }, 'orca');
    assert.equal(opened.error, undefined, JSON.stringify(opened.error));
    assert.equal(opened.opened, true, JSON.stringify(opened));
    assert.equal(opened.opened_in, 'orca');
    assert.match(opened.view_url, /^http:\/\/127\.0\.0\.1:\d+\/a\/art_/);
    const tabRuns = runs().filter((r) => r.args[0] === 'tab');
    assert.deepEqual(tabRuns.map((r) => r.args), [
      ['tab', 'list', '--worktree', 'active', '--json'],
      ['tab', 'create', '--url', opened.view_url, '--worktree', 'active', '--json', '--focus'],
    ]);
    for (const run of tabRuns) {
      assert.equal(run.cwd, workspace, "run in the agent's folder");
      assert.deepEqual(run.env, { ORCA_USER_DATA_PATH: orcaData }, 'only which Orca reaches the command line');
    }
  });

  it('(b) the same artifact again: its tab comes to the front, and no second tab is opened', async () => {
    const beforeCount = runs().length;
    const opened = await artifact(orcaHome, { action: 'open', url: made.url }, 'orca');
    assert.equal(opened.opened_in, 'orca', JSON.stringify(opened));
    assert.deepEqual(
      runs().slice(beforeCount).map((r) => r.args),
      [
        ['tab', 'list', '--worktree', 'active', '--json'],
        ['tab', 'switch', '--page', 'page-1', '--worktree', 'active', '--json', '--focus'],
      ],
    );
  });

  it('(c) OPEN_ARTIFACTS_BROWSER=none: nothing opens by itself, Orca is never asked, and the agent gets the link', async () => {
    const noneHome = await bootDaemon('none', { OPEN_ARTIFACTS_BROWSER: 'none' });
    const quiet = await artifact(noneHome, { action: 'publish', type_url: 'open-artifacts://type/note', title: 'Quiet notes', open: 'never' }, 'none');
    assert.equal(quiet.error, undefined, JSON.stringify(quiet.error));
    const beforeCount = runs().length;
    const opened = await artifact(noneHome, { action: 'open', url: quiet.url }, 'none');
    assert.equal(opened.opened, false, JSON.stringify(opened));
    assert.equal(opened.opened_in, undefined);
    assert.match(String(opened.next), /Give the person this link/);
    assert.equal(runs().length, beforeCount, 'the stand-in was not run');
  });
});
