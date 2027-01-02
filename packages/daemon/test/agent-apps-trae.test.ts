/**
 * Trae: where it is (its `.app`, else its data folder `~/.trae`), what the engine finds in its plugins
 * (`~/.trae/plugins/local/open-artifacts/current`: installed here, copied by hand, outdated, another version beside it,
 * another marketplace's copy, a plugin of another name), and what an action does: the whole plugin put in `current/`,
 * built and set aside in the data folder, and its three hooks written into `~/.trae/hooks.json` beside the person's own
 * and taken out again, put back with the folder when the action does not work; a hooks file Trae cannot read stops the
 * action before anything changes; and the steps by hand.
 */

import { canSymlink, filesUnder, manifestAt, world, writeJsonAt } from './agent-apps-helpers.ts';
import type { World } from './agent-apps-helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { agentText, type AgentAppStatus } from '../src/agent-apps/contract.ts';
import type { AgentsContext } from '../src/agent-apps/context.ts';
import { guideFor, inspect, runAgentAction } from '../src/agent-apps/engine.ts';
import { readLedger } from '../src/agent-apps/ledger.ts';
import { driverOf } from '../src/agent-apps/registry.ts';

const MANIFEST = join('.trae-plugin', 'plugin.json');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'];
const codes = (status: AgentAppStatus): string[] => status.notes.map((note) => note.code);
const statusOf = async (ctx: AgentsContext): Promise<AgentAppStatus> => (await inspect(ctx, driverOf('trae')!)).status;
const dataOf = (w: World): string => join(w.userHome, '.trae');
const localOf = (w: World): string => join(dataOf(w), 'plugins', 'local');
const targetOf = (w: World): string => join(localOf(w), 'open-artifacts', 'current');
const hooksOf = (w: World): string => join(dataOf(w), 'hooks.json');
const entries = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);
/** The folders an install builds and sets aside: `.current.next-…`, `.current.old-…`. */
const staged = (dir: string): string[] => entries(dir).filter((name) => /^\.current\.(?:next|old)-/.test(name));
const readHooks = (w: World): Record<string, any> => JSON.parse(readFileSync(hooksOf(w), 'utf8')) as Record<string, any>;

/** The entry of `event` an install writes, for the plugin in this world. */
function entry(w: World, event: string, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const script = join(targetOf(w), 'skills', 'open-artifacts', 'scripts', 'open-artifacts.mjs');
  const quoted = platform === 'win32' ? script : script.replace(/(["$`\\])/g, '\\$1');
  return { ...(event === 'Stop' ? { loop_limit: 10 } : {}), hooks: [{ type: 'command', command: `node "${quoted}" hook ${event} --harness trae`, timeout: 30 }] };
}
const ours = (w: World): Record<string, unknown> => Object.fromEntries(EVENTS.map((event) => [event, [entry(w, event)]]));

/** A world where Trae was used: its data folder is there. */
function withTrae(): World {
  const w = world();
  mkdirSync(dataOf(w));
  return w;
}

// ---- where it is, and what is in its plugins

test('trae: found by its .app (macOS) or by its data folder; the list makes nothing', async () => {
  const w = world();
  const none = await statusOf(w.ctx);
  assert.deepEqual([none.app.found, none.method, none.title, codes(none)], [false, 'copy', 'Trae', ['app-not-found']]);
  assert.equal((await runAgentAction(w.ctx, 'trae', 'install')).error?.code, 'not_available');

  const apps = join(w.userHome, '..', 'Applications');
  mkdirSync(join(apps, 'Trae.app'), { recursive: true });
  const mac: AgentsContext = { ...w.ctx, platform: 'darwin', appDirs: [apps] };
  const found = await statusOf(mac);
  assert.deepEqual(found.app, { found: true, by: 'bundle', cli: null, bundle: posix.join(apps, 'Trae.app') });
  assert.deepEqual([found.plugin.state, found.actions, codes(found)], ['absent', ['install'], []]);
  assert.equal(existsSync(dataOf(w)), false);

  mkdirSync(dataOf(w));
  for (const platform of ['linux', 'win32'] as const) assert.equal((await statusOf({ ...w.ctx, platform })).app.by, 'config', platform);
  assert.deepEqual(entries(dataOf(w)), []);

  // The China edition alone is another app, with a folder of its own: not looked for.
  const cn = world();
  mkdirSync(join(cn.userHome, '.trae-cn'));
  assert.equal((await statusOf(cn.ctx)).app.found, false);
});

test('trae: a copy by hand without the hooks, another version beside it, another marketplace’s copy, another plugin', async () => {
  const w = withTrae();
  manifestAt(targetOf(w), MANIFEST, 'open-artifacts', '0.24.0');
  const copied = await statusOf(w.ctx);
  assert.deepEqual([copied.plugin.state, copied.plugin.source, copied.plugin.path], ['outdated', 'copy', targetOf(w)]);
  assert.deepEqual(codes(copied), ['replaces-other-source', 'trae-hooks-missing']);
  assert.equal(copied.notes[1]!.args?.path, hooksOf(w));
  assert.equal((await runAgentAction(w.ctx, 'trae', 'update')).error?.code, 'needs_replace');

  // Trae loads the newest version of a plugin, and a plugin of every marketplace.
  const older = join(localOf(w), 'open-artifacts', '0.23.0');
  const market = join(dataOf(w), 'plugins', 'team', 'open-artifacts', '0.25.0');
  manifestAt(older, MANIFEST, 'open-artifacts', '0.23.0');
  manifestAt(market, MANIFEST, 'open-artifacts', '0.25.0');
  manifestAt(join(dataOf(w), 'plugins', 'team', 'lark', '1.0.5'), MANIFEST, 'lark', '1.0.5');
  const notes = (await statusOf(w.ctx)).notes.filter((note) => note.code === 'trae-other-copy');
  assert.deepEqual(notes.map((note) => note.args?.path), [older, market]);
  assert.equal(agentText(notes[0]!), `Trae also has Open Artifacts in ${older}: remove that folder, so that Trae runs the copy installed here.`);

  const other = withTrae();
  manifestAt(targetOf(other), MANIFEST, 'someone-else', '1.0.0');
  const foreign = await statusOf(other.ctx);
  assert.deepEqual([foreign.actions, codes(foreign)], [[], ['foreign-folder']]);
  assert.equal((await runAgentAction(other.ctx, 'trae', 'install')).error?.code, 'foreign_folder');
  assert.equal(existsSync(hooksOf(other)), false);
});

test('trae: a link in the plugin’s place is a development copy: never changed, nor the hooks', { skip: !canSymlink && 'symbolic links need privileges here' }, async () => {
  const w = withTrae();
  const checkout = join(w.other, 'trae');
  manifestAt(checkout, MANIFEST, 'open-artifacts', '0.26.0');
  mkdirSync(join(localOf(w), 'open-artifacts'), { recursive: true });
  symlinkSync(checkout, targetOf(w), 'dir');
  assert.equal((await statusOf(w.ctx)).plugin.state, 'dev');
  assert.equal((await runAgentAction(w.ctx, 'trae', 'update')).error?.code, 'dev_install');
  assert.equal(existsSync(hooksOf(w)), false);
});

// ---- what an action does

test('trae install, update, uninstall: the whole plugin in current/ and the three hooks; nothing built where Trae looks', async () => {
  const w = withTrae();
  const seen: Array<{ local: string[]; data: string[] }> = [];
  const watched = (ctx: AgentsContext): AgentsContext => ({
    ...ctx,
    copyTree: async (from, to) => {
      await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      seen.push({ local: entries(join(localOf(w), 'open-artifacts')), data: staged(dataOf(w)) });
    },
  });
  const installed = await runAgentAction(watched(w.withVersion('0.24.0')), 'trae', 'install');
  assert.equal(installed.ok, true, JSON.stringify(installed.error));
  assert.deepEqual(installed.steps.map((step) => step.label), ['step-swap', 'step-trae-hooks']);
  assert.deepEqual(installed.next, [{ code: 'trae-new-window' }]);
  assert.deepEqual(installed.app?.plugin, { state: 'current', version: '0.24.0', path: targetOf(w), source: 'managed', legacy: null });
  assert.deepEqual(installed.app?.notes, []);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((at) => at.local.length === 0 && at.data.length === 1), JSON.stringify(seen));
  // The wrapper, the skill in skills/open-artifacts/ and the mark.
  const files = filesUnder(targetOf(w));
  for (const file of ['.trae-plugin/plugin.json', 'skills/open-artifacts/SKILL.md', 'skills/open-artifacts/scripts/open-artifacts.mjs', '.open-artifacts-install.json']) assert.ok(files.includes(file), file);
  assert.deepEqual(readHooks(w), { version: 1, hooks: ours(w) });
  assert.equal(readLedger(w.ctx).apps.trae?.method, 'copy');

  // The path is the same in every version, so an update leaves the file as it is, byte for byte.
  const text = JSON.stringify(readHooks(w));
  writeFileSync(hooksOf(w), text);
  const updated = await runAgentAction(w.ctx, 'trae', 'update');
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.deepEqual([updated.app?.plugin.state, updated.app?.plugin.version], ['current', '0.25.0']);
  assert.equal(readFileSync(hooksOf(w), 'utf8'), text);
  assert.deepEqual(entries(join(localOf(w), 'open-artifacts')), ['current']);

  const removed = await runAgentAction(w.ctx, 'trae', 'uninstall');
  assert.equal(removed.ok, true, JSON.stringify(removed.error));
  assert.deepEqual(removed.steps.map((step) => step.label), ['step-remove-folder', 'step-trae-hooks-remove']);
  assert.equal(removed.app?.plugin.state, 'absent');
  assert.deepEqual(entries(localOf(w)), [], 'the plugin’s own folder goes with it');
  assert.equal(existsSync(hooksOf(w)), false, 'a file that only had our hooks goes too');
  assert.deepEqual(staged(dataOf(w)), []);
  assert.equal(readLedger(w.ctx).apps.trae, undefined);
  assert.deepEqual(w.calls, [], 'no command line of Trae’s');
});

test('trae: the person’s own hooks stay, through install, repair and uninstall', async () => {
  const w = withTrae();
  const mine = {
    version: 1,
    note: 'mine',
    hooks: {
      PreToolUse: [{ matcher: 'Shell', hooks: [{ type: 'command', command: './check.sh', timeout: 5 }] }],
      Stop: [{ loop_limit: 2, hooks: [{ type: 'command', command: 'node other-tool.mjs hook Stop --harness trae' }] }],
      Notification: [],
    },
  };
  writeJsonAt(hooksOf(w), mine);
  assert.equal((await runAgentAction(w.ctx, 'trae', 'install')).ok, true);
  const both = readHooks(w);
  assert.equal(both.note, 'mine');
  assert.deepEqual(readHooks(w).hooks, { ...mine.hooks, ...ours(w), Stop: [...mine.hooks.Stop, entry(w, 'Stop')] });

  // One of ours moved into a group of the person's, one gone, one naming an old path: repair leaves one of each.
  both.hooks.PreToolUse[0].hooks.push({ type: 'command', command: 'node "/old/open-artifacts.mjs" hook PreToolUse --harness trae' });
  delete both.hooks.SessionStart;
  both.hooks.UserPromptSubmit[0].hooks[0].command = 'node "/old/open-artifacts.mjs" hook UserPromptSubmit --harness trae';
  writeJsonAt(hooksOf(w), both);
  assert.deepEqual(codes(await statusOf(w.ctx)), ['trae-hooks-missing']);
  const repaired = await runAgentAction(w.ctx, 'trae', 'repair');
  assert.equal(repaired.ok, true, JSON.stringify(repaired.error));
  assert.deepEqual(codes(repaired.app!), []);
  assert.deepEqual(readHooks(w).hooks, { ...mine.hooks, ...ours(w), Stop: [...mine.hooks.Stop, entry(w, 'Stop')] });

  assert.equal((await runAgentAction(w.ctx, 'trae', 'uninstall')).ok, true);
  assert.deepEqual(readHooks(w), mine);
});

test('trae: a hooks file Trae cannot read stops an action before anything changes', async () => {
  for (const text of ['{ "hooks": ', '[]', '{"hooks": []}', '{"hooks": {"Stop": {}}}', '{"hooks": {"Stop": ["x"]}}']) {
    const w = withTrae();
    writeFileSync(hooksOf(w), text);
    const result = await runAgentAction(w.ctx, 'trae', 'install');
    assert.equal(result.error?.code, 'trae_hooks_unreadable', text);
    assert.ok(result.error?.message.includes(hooksOf(w)));
    assert.deepEqual(result.steps, []);
    assert.equal(existsSync(targetOf(w)), false, text);
    assert.equal(readFileSync(hooksOf(w), 'utf8'), text);
  }
  // An empty file is no hooks yet.
  const empty = withTrae();
  writeFileSync(hooksOf(empty), '\n');
  assert.equal((await runAgentAction(empty.ctx, 'trae', 'install')).ok, true);
  assert.deepEqual(readHooks(empty), { version: 1, hooks: ours(empty) });
});

test('trae: an action that does not work puts the folder and the hooks file back', async () => {
  // A runtime whose plugin is not the version it says: what is put in place is outdated, so it is taken back.
  const w = withTrae();
  const wrong: AgentsContext = { ...w.withVersion('0.26.0'), runtimeDir: w.runtimeDir };
  assert.equal((await runAgentAction(wrong, 'trae', 'install')).error?.code, 'verify_failed');
  assert.equal(existsSync(targetOf(w)), false);
  assert.equal(existsSync(hooksOf(w)), false, 'no hook is left that runs a plugin that is not there');

  const mine = '{"version":1,"hooks":{"Stop":[{"hooks":[{"type":"command","command":"./mine.sh"}]}]}}';
  writeFileSync(hooksOf(w), mine);
  assert.equal((await runAgentAction(wrong, 'trae', 'install')).error?.code, 'verify_failed');
  assert.equal(readFileSync(hooksOf(w), 'utf8'), mine);
  assert.deepEqual(staged(dataOf(w)), []);
});

test('trae: a hooks file that is a link is written where it points, and the link stays', { skip: !canSymlink && 'symbolic links need privileges here' }, async () => {
  const w = withTrae();
  const dotfiles = join(w.userHome, 'dotfiles', 'trae-hooks.json');
  writeJsonAt(dotfiles, { version: 1, hooks: {} });
  symlinkSync(dotfiles, hooksOf(w));
  assert.equal((await runAgentAction(w.ctx, 'trae', 'install')).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(dotfiles, 'utf8')), { version: 1, hooks: ours(w) });
  assert.equal((await runAgentAction(w.ctx, 'trae', 'uninstall')).ok, true);
  assert.ok(lstatSync(hooksOf(w)).isSymbolicLink());
  assert.deepEqual(JSON.parse(readFileSync(dotfiles, 'utf8')), { version: 1, hooks: {} });
});

// ---- by hand

test('trae guide: let Open Artifacts do it, or copy the folder, add the hooks and open a window', async () => {
  const w = withTrae();
  const guide = await guideFor(w.ctx, 'trae');
  assert.deepEqual(guide.steps.map((step) => step.code), ['guide-use-install', 'guide-copy-folder', 'guide-trae-hooks', 'trae-new-window']);
  assert.equal(guide.steps[0]!.command, 'open-artifacts agents install trae');
  assert.deepEqual(guide.steps[1]!.args, { from: join(w.market, 'trae'), to: targetOf(w) });
  assert.equal(guide.steps[2]!.path, hooksOf(w));
});
