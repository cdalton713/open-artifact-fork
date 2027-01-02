/** Gemini for macOS: the launcher and the connector must agree before an action succeeds. */

import { manifestAt, world, type World } from './agent-apps-helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { agentText, type AgentAppStatus } from '../src/agent-apps/contract.ts';
import type { AgentsContext } from '../src/agent-apps/context.ts';
import { commandKind, geminiCommand, geminiServers, runsOpenArtifacts } from '../src/agent-apps/drivers/gemini.ts';
import { INSTALL_MARK } from '../src/agent-apps/drivers/copy.ts';
import { guideFor, inspect, runAgentAction } from '../src/agent-apps/engine.ts';
import { driverOf } from '../src/agent-apps/registry.ts';

const codes = (status: AgentAppStatus): string[] => status.notes.map((note) => note.code);
const statusOf = async (ctx: AgentsContext): Promise<AgentAppStatus> => (await inspect(ctx, driverOf('gemini')!)).status;
/** Where the engine puts the plugin. */
const pluginOf = (w: World): string => join(w.home, 'gemini', 'open-artifacts');

/** A context on macOS whose Applications folder holds `Gemini.app`. */
function onMac(w: World, ctx: AgentsContext = w.ctx): AgentsContext {
  const apps = join(w.userHome, '..', 'Applications');
  mkdirSync(join(apps, 'Gemini.app'), { recursive: true });
  return { ...ctx, platform: 'darwin', appDirs: [apps] };
}

/** Gemini's store of MCP servers, as its Core Data model lays it out (the columns the engine reads, and the rest). */
const storeOf = (w: World): string => join(w.userHome, 'Library', 'Application Support', 'com.google.GeminiMacOS', 'Data', 'custom-local-mcp-servers.store');

function geminiStore(w: World, servers: Array<{ name: string; command: string; access?: boolean; bundled?: boolean }>): void {
  const dir = join(w.userHome, 'Library', 'Application Support', 'com.google.GeminiMacOS', 'Data');
  mkdirSync(dir, { recursive: true });
  const file = storeOf(w);
  rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE ZPERSISTENTCUSTOMLOCALMCPSERVER ( Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZISBUNDLED INTEGER, ZCOMMAND VARCHAR, ZID VARCHAR, ZNAME VARCHAR, ZSERVERDESCRIPTION VARCHAR, ZARGUMENTS BLOB, ZENVIRONMENTVARIABLES BLOB, ZSANDBOXCONFIGDATA BLOB, ZSUPPORTEDOPERATIONSDATA BLOB )',
  );
  const insert = db.prepare('INSERT INTO ZPERSISTENTCUSTOMLOCALMCPSERVER (ZISBUNDLED, ZCOMMAND, ZID, ZNAME, ZSANDBOXCONFIGDATA, ZSUPPORTEDOPERATIONSDATA) VALUES (?, ?, ?, ?, ?, ?)');
  const tools = ['Artifact', 'ArtifactData', 'ArtifactComments'].map((name) => ({ name, inputSchemaJSON: Buffer.from(JSON.stringify({ type: 'object' })).toString('base64') }));
  servers.forEach((server, index) => {
    const access = server.access ?? true;
    const sandbox = { allowAllFileExecutes: access, allowNetwork: true, allowAllFileWrites: access, allowAllFileReads: access };
    insert.run(server.bundled ? 1 : 0, server.command, `id-${index}`, server.name, Buffer.from(JSON.stringify(sandbox)), Buffer.from(JSON.stringify(tools)));
  });
  db.close();
}

const NPX = '/usr/bin/env PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin npx -y @openartifactsai/cli@latest mcp --harness gemini';
const ANTIGRAVITY = '/opt/homebrew/bin/node /Users/me/.gemini/config/plugins/open-artifacts/skills/open-artifacts/scripts/open-artifacts.mjs mcp';

// ---- where it is

test('gemini: found by Gemini.app on macOS only; nothing changed while it is not here', async () => {
  const w = world();
  const none = await statusOf(w.ctx);
  assert.deepEqual([none.app.found, none.method, none.title, none.actions, codes(none)], [false, 'copy', 'Gemini', ['guide'], ['app-not-found']]);
  assert.equal((await runAgentAction(w.ctx, 'gemini', 'install')).error?.code, 'not_available');
  assert.equal(existsSync(join(w.home, 'gemini')), false);

  const ctx = onMac(w);
  const found = await statusOf(ctx);
  assert.deepEqual(found.app, { found: true, by: 'bundle', cli: null, bundle: posix.join(ctx.appDirs[0]!, 'Gemini.app') });
  assert.deepEqual([found.plugin.state, found.actions, codes(found)], ['absent', ['install', 'guide'], []]);

  // Its support folder alone is not looked for on another system: the app is made for macOS only.
  mkdirSync(join(w.userHome, 'Library', 'Application Support', 'com.google.GeminiMacOS'), { recursive: true });
  for (const platform of ['linux', 'win32'] as const) assert.equal((await statusOf({ ...w.ctx, platform })).app.found, false, platform);
  assert.equal((await statusOf({ ...w.ctx, platform: 'darwin' })).app.by, 'config', 'macOS: its support folder');
});

// ---- what Gemini runs

test('gemini: the lines Gemini runs, read from its store; the servers it brings and other servers are left out', () => {
  const w = world();
  const ctx = onMac(w);
  assert.deepEqual(geminiServers(ctx), [], 'no store: Gemini keeps no server yet');
  geminiStore(w, [
    { name: 'Git', command: 'git_mcp_server', bundled: true },
    { name: 'Notes', command: '/usr/local/bin/notes-mcp' },
    { name: 'Open Artifacts', command: ANTIGRAVITY },
    { name: 'OA npx', command: NPX, access: false },
  ]);
  assert.deepEqual(geminiServers(ctx), [
    { id: 'id-1', name: 'Notes', command: '/usr/local/bin/notes-mcp', fullAccess: true, hasTools: true },
    { id: 'id-2', name: 'Open Artifacts', command: ANTIGRAVITY, fullAccess: true, hasTools: true },
    { id: 'id-3', name: 'OA npx', command: NPX, fullAccess: false, hasTools: true },
  ]);
  assert.equal(geminiServers({ ...ctx, platform: 'linux' }), null, 'not looked for on another system');

  assert.deepEqual([NPX, ANTIGRAVITY, 'open-artifact mcp', '/usr/local/bin/notes-mcp'].map(runsOpenArtifacts), [true, true, true, false]);
  assert.equal(commandKind(ctx, geminiCommand(ctx)), 'here');
  assert.equal(commandKind(ctx, geminiCommand(ctx) + '-other'), 'other');
  assert.equal(commandKind(ctx, NPX), 'npx-latest');
  assert.equal(commandKind(ctx, 'npx -y @openartifactsai/cli mcp'), 'npx-latest');
  assert.equal(commandKind(ctx, 'npx -y @openartifactsai/cli@0.31.0 mcp --harness gemini'), 'npx-pinned');
  assert.equal(commandKind(ctx, ANTIGRAVITY), 'other');
  assert.equal(geminiCommand(ctx), `/bin/sh ${join(pluginOf(w), 'mcp.sh')}`);
});

test('gemini: with nothing installed here, what Gemini runs is said: npx, another copy, no --harness, no file access', async () => {
  const w = world();
  const ctx = onMac(w);
  geminiStore(w, [{ name: 'Open Artifacts', command: NPX }]);
  const npx = await statusOf(ctx);
  assert.deepEqual([npx.plugin.state, npx.actions], ['absent', ['install', 'guide']]);
  assert.deepEqual(npx.notes, [{ code: 'gemini-npx', args: { command: NPX } }]);

  geminiStore(w, [{ name: 'Open Artifacts', command: ANTIGRAVITY, access: false }]);
  const other = await statusOf(ctx);
  assert.deepEqual(other.notes, [
    { code: 'gemini-runs', args: { command: ANTIGRAVITY } },
    { code: 'gemini-no-harness', args: { name: 'Open Artifacts' } },
    { code: 'gemini-file-access', args: { name: 'Open Artifacts' } },
  ]);
  assert.equal(agentText(other.notes[1]!), 'Gemini’s connector Open Artifacts runs Open Artifacts without --harness gemini, so Gemini misses its own rules: add it to the end of the Command.');
});

// The Desktop suite runs the real Core Data code on macOS. Exercise the same registration boundary on every OS.
function withStore(w: World, ctx = w.ctx): AgentsContext {
  return {
    ...onMac(w, ctx),
    async exec(file, args) {
      assert.equal(file, '/usr/bin/osascript');
      assert.equal(args.at(-2), storeOf(w));
      const change = JSON.parse(args.at(-1)!);
      assert.equal(change.command, geminiCommand(ctx));
      const db = new DatabaseSync(storeOf(w));
      try {
        if (change.remove) {
          db.prepare('DELETE FROM ZPERSISTENTCUSTOMLOCALMCPSERVER WHERE ZCOMMAND = ? AND ZISBUNDLED = 0').run(change.command);
        } else {
          const access = change.access ? Buffer.from(JSON.stringify(change.access)) : null;
          const tools = Buffer.from(JSON.stringify(change.operations));
          const result = db.prepare('UPDATE ZPERSISTENTCUSTOMLOCALMCPSERVER SET ZSANDBOXCONFIGDATA = COALESCE(?, ZSANDBOXCONFIGDATA), ZSUPPORTEDOPERATIONSDATA = ? WHERE ZCOMMAND = ? AND ZID = ? AND ZISBUNDLED = 0').run(access, tools, change.command, change.id);
          assert.equal(change.create, !result.changes);
          if (!result.changes) {
            assert.ok(access);
            db.prepare('INSERT INTO ZPERSISTENTCUSTOMLOCALMCPSERVER (ZISBUNDLED, ZCOMMAND, ZID, ZNAME, ZSANDBOXCONFIGDATA, ZSUPPORTEDOPERATIONSDATA) VALUES (0, ?, ?, ?, ?, ?)').run(change.command, change.id, 'Open Artifacts', access, tools);
          }
        }
      } finally {
        db.close();
      }
      return { code: 0, stdout: 'ok\n', stderr: '' };
    },
  };
}

async function approval(ctx: AgentsContext, action: 'install' | 'repair'): Promise<string> {
  const asked = await runAgentAction(ctx, 'gemini', action);
  assert.equal(asked.error?.code, 'needs_approval');
  assert.deepEqual(asked.steps, []);
  const fingerprint = /--approve (gemini-[0-9a-f]+)\.$/.exec(asked.error.message)?.[1];
  assert.ok(fingerprint);
  return fingerprint;
}

test('gemini: install needs approval, update reuses the connector, uninstall only removes the exact managed command', async () => {
  const w = world();
  const old = withStore(w, w.withVersion('0.24.0'));
  const command = geminiCommand(old);
  geminiStore(w, [
    { name: 'Notes', command: 'notes' },
    { name: 'Another copy', command: NPX },
    { name: 'Similar', command: command + '-other' },
    { name: 'Bundled', command, bundled: true },
  ]);
  const before = geminiServers(old)!;
  const approve = await approval(old, 'install');
  assert.equal(existsSync(pluginOf(w)), false);
  assert.deepEqual(geminiServers(old), before);
  assert.equal((await runAgentAction(old, 'gemini', 'install', { approve: 'other' })).error?.code, 'needs_approval');
  const installed = await runAgentAction(old, 'gemini', 'install', { approve });
  assert.ok(installed.ok, JSON.stringify(installed.error));
  const dir = pluginOf(w);
  for (const file of ['plugin.json', 'mcp.sh', INSTALL_MARK, join('skills', 'open-artifacts', 'SKILL.md'), join('skills', 'open-artifacts', 'scripts', 'open-artifacts.mjs')]) {
    assert.equal(existsSync(join(dir, file)), true, file);
  }
  assert.equal(existsSync(join(dir, 'skills', 'open-artifacts', 'vendor')), false);
  assert.deepEqual(installed.next, [{ code: 'gemini-restart' }]);
  assert.deepEqual([installed.app!.plugin.state, installed.app!.plugin.version, installed.app!.plugin.source], ['current', '0.24.0', 'managed']);
  assert.deepEqual(installed.app!.actions, ['uninstall', 'repair', 'guide']);
  assert.ok(codes(installed.app!).includes('gemini-other-command'));
  const id = geminiServers(old)!.at(-1)!.id;
  assert.match(id, /^open-[0-9a-f]{6}$/);
  const connected = [...before, { id, name: 'Open Artifacts', command, fullAccess: true, hasTools: true }];
  assert.deepEqual(geminiServers(old), connected);

  const ctx = withStore(w, w.withVersion('0.26.0'));
  assert.equal((await statusOf(ctx)).plugin.state, 'outdated');
  const updated = await runAgentAction(ctx, 'gemini', 'update');
  assert.ok(updated.ok, JSON.stringify(updated.error));
  assert.deepEqual([updated.app!.plugin.state, updated.app!.plugin.version], ['current', '0.26.0']);
  assert.deepEqual(geminiServers(ctx), connected);
  assert.deepEqual(updated.next, [{ code: 'gemini-restart' }]);

  const removed = await runAgentAction(ctx, 'gemini', 'uninstall');
  assert.ok(removed.ok, JSON.stringify(removed.error));
  assert.equal(existsSync(dir), false);
  assert.deepEqual(geminiServers(ctx), before);
  assert.deepEqual(removed.next, [{ code: 'gemini-restart' }]);
  const db = new DatabaseSync(storeOf(w), { readOnly: true });
  assert.ok(db.prepare('SELECT 1 FROM ZPERSISTENTCUSTOMLOCALMCPSERVER WHERE ZISBUNDLED = 1').get());
  db.close();
});

test('gemini: repair a folder-only install and missing permissions, detect missing tools and orphaned connectors', async () => {
  const w = world();
  const ctx = withStore(w);
  geminiStore(w, []);
  const dir = pluginOf(w);
  manifestAt(dir, 'plugin.json', 'open-artifacts', ctx.version);
  writeFileSync(join(dir, INSTALL_MARK), '{}');
  const status = await statusOf(ctx);
  assert.deepEqual([status.plugin.state, status.actions[0], codes(status)], ['broken', 'repair', ['gemini-not-added']]);
  const approve = await approval(ctx, 'repair');
  assert.ok((await runAgentAction(ctx, 'gemini', 'repair', { approve })).ok);
  assert.deepEqual(codes(await statusOf(ctx)), []);
  geminiStore(w, [{ name: 'Custom', command: geminiCommand(ctx), access: false }]);
  assert.deepEqual(codes(await statusOf(ctx)), ['gemini-file-access']);
  await approval(ctx, 'repair');
  assert.ok((await runAgentAction(ctx, 'gemini', 'repair', { approve })).ok);
  const db = new DatabaseSync(storeOf(w));
  db.exec('UPDATE ZPERSISTENTCUSTOMLOCALMCPSERVER SET ZSUPPORTEDOPERATIONSDATA = NULL');
  db.close();
  assert.deepEqual(codes(await statusOf(ctx)), ['gemini-tools-missing']);
  assert.ok((await runAgentAction(ctx, 'gemini', 'repair')).ok);
  geminiStore(w, [{ name: 'Restricted', command: geminiCommand(ctx), access: false }, { name: 'Working', command: geminiCommand(ctx) }]);
  assert.equal((await statusOf(ctx)).plugin.state, 'current');
  assert.ok((await runAgentAction(ctx, 'gemini', 'repair')).ok);
  assert.deepEqual(geminiServers(ctx)?.map((server) => server.fullAccess), [false, true]);
  rmSync(join(dir, 'mcp.sh'));
  assert.deepEqual(codes(await statusOf(ctx)), ['gemini_launcher_missing']);
  rmSync(dir, { recursive: true });
  assert.deepEqual(codes(await statusOf(ctx)), ['broken-folder-missing']);
  assert.ok((await runAgentAction(ctx, 'gemini', 'uninstall')).ok);
  assert.deepEqual(geminiServers(ctx), []);
});

test('gemini: no success on missing, unreadable or incompatible store, failed registration or missing readback', async () => {
  const w = world();
  const ctx = withStore(w);
  assert.equal((await runAgentAction(ctx, 'gemini', 'install')).error?.code, 'gemini_store_missing');
  assert.equal(existsSync(storeOf(w)), false);
  geminiStore(w, []);
  const approve = await approval(ctx, 'install');
  for (const [stdout, code] of [['unsupported', 'gemini_store_unavailable'], ['ok', 'verify_failed']]) {
    const failed = await runAgentAction({ ...ctx, exec: async () => ({ code: 0, stdout: stdout!, stderr: '' }) }, 'gemini', 'install', { approve });
    assert.equal(failed.error?.code, code);
    assert.equal(failed.app?.plugin.state, 'absent');
    assert.equal(existsSync(pluginOf(w)), false);
  }
  assert.ok((await runAgentAction(ctx, 'gemini', 'install', { approve })).ok);
  const failed = await runAgentAction({ ...ctx, exec: async () => ({ code: 1, stdout: '', stderr: '' }) }, 'gemini', 'uninstall');
  assert.equal(failed.error?.code, 'gemini_store_unavailable');
  assert.equal(failed.app?.plugin.state, 'current');
  assert.ok(existsSync(join(pluginOf(w), 'mcp.sh')));
  const unreadable = await runAgentAction({
    ...ctx,
    async exec() {
      writeFileSync(storeOf(w), 'unreadable');
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  }, 'gemini', 'uninstall');
  assert.equal(unreadable.error?.code, 'verify_failed');
  assert.equal((await statusOf(ctx)).plugin.state, 'broken');
  assert.equal((await runAgentAction(ctx, 'gemini', 'uninstall')).error?.code, 'gemini_store_unavailable');
  assert.equal(readFileSync(storeOf(w), 'utf8'), 'unreadable');
  assert.ok(existsSync(pluginOf(w)));
});

test('gemini: a folder there that holds another plugin is left alone', async () => {
  const w = world();
  const ctx = onMac(w);
  manifestAt(pluginOf(w), 'plugin.json', 'someone-else', '1.0.0');
  const status = await statusOf(ctx);
  assert.deepEqual([status.actions, codes(status)], [['guide'], ['foreign-folder']]);
});

test('gemini: the guide describes approval and where to find the connector', async () => {
  const w = world();
  const ctx = onMac(w);
  const guide = await guideFor(ctx, 'gemini');
  assert.deepEqual(
    guide.steps.map((step) => step.code),
    ['guide-gemini-install', 'guide-gemini-access', 'gemini-restart', 'guide-gemini-connectors'],
  );
  assert.equal(guide.steps[0]!.command, 'open-artifacts agents install gemini');
  assert.match(agentText(guide.steps[1]!), /--approve/);
  assert.match(agentText(guide.steps[3]!), /Custom apps/);
});
