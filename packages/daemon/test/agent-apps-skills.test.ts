/**
 * The skill for agents not in the list: a whole copy in a global skills folder, a light SKILL.md in a project that
 * runs it, what the list finds (its own installs, `npx skills add` ones, the old name, links), update and remove, and
 * the person-only guard of the `agents` command.
 */

import { canSymlink, filesUnder, world, writeJsonAt } from './agent-apps-helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PersonAct } from '../src/agent-session.ts';
import { agentsCommand } from '../src/agent-apps/cli.ts';
import { readLedger } from '../src/agent-apps/ledger.ts';
import { installSkill, removeSkill, skillsReport, tildePath, updateSkill } from '../src/agent-apps/skills.ts';
import type { World } from './agent-apps-helpers.ts';

/** A light SKILL.md the way `installSkillFile` writes one (front matter with generated-by), without rendering. */
const renderLight = (version: string) => ({ dir, cli }: { dir: string; cli: string; workspace: string }): void => {
  mkdirSync(join(dir, 'open-artifacts'), { recursive: true });
  writeFileSync(join(dir, 'open-artifacts', 'SKILL.md'), `---\nname: open-artifacts\ngenerated-by: open-artifacts ${version}\netag: x\n---\n\nRun \`${cli} artifact '<json>'\`.\n`);
};

const globalPath = (w: World): string => join(w.userHome, '.agents', 'skills', 'open-artifacts');

test('skill install --global: a whole copy, found by the list, with its MCP entry', async () => {
  const w = world();
  const result = await installSkill(w.ctx, { global: true });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.app, null);
  assert.deepEqual(result.skill, { path: globalPath(w), form: 'full', scope: 'global', version: '0.25.0', state: 'current', managed: true, display: '~/.agents/skills/open-artifacts', project: null });
  assert.deepEqual(filesUnder(globalPath(w)).filter((f) => !f.startsWith('vendor/agent-plugins/')), ['SKILL.md', 'reference/notes.json', 'scripts/open-artifacts.mjs', 'vendor/runtime.json']);
  const report = skillsReport(w.ctx, []);
  assert.equal(report.skills.length, 1);
  assert.deepEqual(report.skillTargets, [{ id: 'default', dir: join(w.userHome, '.agents', 'skills'), label: '~/.agents/skills', display: '~/.agents/skills', title: null, skill: 0 }]);
  assert.equal(report.skillUpdates, 0);
  assert.deepEqual(report.mcp?.args, [join(globalPath(w), 'scripts', 'open-artifacts.mjs'), 'mcp']);
  assert.match(report.mcp!.json, /"mcpServers"/);
  assert.equal(readLedger(w.ctx).skills[0]?.path, globalPath(w));
});

test('skill install --project: a light SKILL.md that runs the global copy by a ~ path, the global copy installed first', async () => {
  const w = world();
  const project = join(w.userHome, 'work', 'app');
  const result = await installSkill(w.ctx, { global: false, project }, { renderLight: renderLight('0.25.0') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const path = join(project, '.agents', 'skills', 'open-artifacts');
  assert.deepEqual(result.skill, {
    path,
    form: 'light',
    scope: 'project',
    version: '0.25.0',
    state: 'current',
    managed: true,
    display: '~/work/app/.agents/skills/open-artifacts',
    project: { dir: project, display: '~/work/app', subdir: '.agents/skills' },
  });
  assert.match(readFileSync(join(path, 'SKILL.md'), 'utf8'), /node ~\/\.agents\/skills\/open-artifacts\/scripts\/open-artifacts\.mjs artifact/);
  assert.ok(existsSync(join(globalPath(w), 'vendor', 'runtime.json')), 'the global copy is installed first');
  assert.deepEqual(result.next, [{ code: 'install-global-first', args: { path: globalPath(w) } }]);
  const ledger = readLedger(w.ctx).skills;
  assert.deepEqual(ledger.map((s) => [s.scope, s.form]), [['global', 'full'], ['project', 'light']]);
  assert.equal(ledger[1]?.cli, 'node ~/.agents/skills/open-artifacts/scripts/open-artifacts.mjs');
  assert.equal(ledger[1]?.project, project);
  // The project copy is found only through the ledger.
  assert.deepEqual(skillsReport(w.ctx, []).skills.map((s) => s.scope), ['global', 'project']);
  assert.equal(tildePath(w.ctx, join(w.userHome, 'x', 'y')), '~/x/y');
  assert.equal(tildePath(w.ctx, join(w.home, 'x')).startsWith('~'), false);
});

test('skill install --project with the real renderer keeps the ~ path literal', async () => {
  const w = world();
  await installSkill(w.ctx, { global: true });
  const project = join(w.userHome, 'repo');
  const result = await installSkill(w.ctx, { global: false, project, subdir: join('.claude', 'skills') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const text = readFileSync(join(project, '.claude', 'skills', 'open-artifacts', 'SKILL.md'), 'utf8');
  assert.match(text, /^generated-by: open-artifacts /m);
  assert.ok(text.includes('node ~/.agents/skills/open-artifacts/scripts/open-artifacts.mjs'));
  assert.ok(!text.includes(w.userHome), 'no home folder path is written');
});

test('the list finds copies made elsewhere (npx skills add), the old name, and links; update and remove', async () => {
  const w = world();
  const claudeSkills = join(w.userHome, '.claude', 'skills');
  writeJsonAt(join(claudeSkills, 'open-artifacts', 'vendor', 'runtime.json'), { version: '0.24.0' });
  writeJsonAt(join(claudeSkills, 'open-artifact', 'vendor', 'runtime.json'), { version: '0.21.0' });
  const profiles = [{ name: 'claude-code', title: 'Claude Code', skillsDir: '~/.claude/skills' }];
  const ctx = { ...w.ctx, profiles: () => profiles };
  const report = skillsReport(ctx, profiles);
  assert.deepEqual(report.skillTargets.map((t) => t.id), ['default', 'claude-code']);
  assert.deepEqual(report.skills.map((s) => [s.state, s.version, s.managed]), [['outdated', '0.24.0', false], ['legacy', '0.21.0', false]]);
  // Every global folder, with the copy in it (the current name's before the old name's) or none.
  assert.deepEqual(report.skillTargets.map((t) => [t.id, t.display, t.title, t.skill]), [['default', '~/.agents/skills', null, null], ['claude-code', '~/.claude/skills', 'Claude Code', 0]]);
  assert.equal(report.skillUpdates, 2);
  assert.equal(report.mcp, null, 'no global copy in the default folder');
  const updated = await updateSkill(ctx, join(claudeSkills, 'open-artifacts'));
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.equal(updated.skill?.version, '0.25.0');
  const removed = await removeSkill(ctx, claudeSkills);
  assert.equal(removed.ok, true, JSON.stringify(removed.error));
  assert.equal(removed.skill, null);
  assert.equal(existsSync(join(claudeSkills, 'open-artifacts')), false);
  assert.equal(readLedger(w.ctx).skills.length, 0);
});

test('a folder of the name that is not ours is refused', async () => {
  const w = world();
  mkdirSync(globalPath(w), { recursive: true });
  writeFileSync(join(globalPath(w), 'SKILL.md'), '---\nname: open-artifacts\n---\nsomeone else’s\n');
  const result = await installSkill(w.ctx, { global: true });
  assert.equal(result.error?.code, 'foreign_folder');
  assert.deepEqual(filesUnder(globalPath(w)), ['SKILL.md']);
  assert.equal((await removeSkill(w.ctx, globalPath(w))).error?.code, 'skill_not_found');
});

test('a linked skill is shown as dev and never changed', { skip: !canSymlink && 'symbolic links need privileges here' }, async () => {
  const w = world();
  const checkout = join(w.other, 'skill');
  writeJsonAt(join(checkout, 'vendor', 'runtime.json'), { version: '0.26.0' });
  mkdirSync(join(w.userHome, '.agents', 'skills'), { recursive: true });
  symlinkSync(checkout, globalPath(w), 'dir');
  assert.equal(skillsReport(w.ctx, []).skills[0]?.state, 'dev');
  assert.equal((await installSkill(w.ctx, { global: true })).error?.code, 'dev_install');
  assert.equal((await removeSkill(w.ctx, globalPath(w))).error?.code, 'dev_install');
  assert.ok(existsSync(join(checkout, 'vendor', 'runtime.json')));
});

test('agents: list, guide and skill list are anyone’s; every change is the person’s', async () => {
  const w = world();
  const asked: Array<[PersonAct, string]> = [];
  const run = async (sub: string, ...args: string[]): Promise<number> =>
    agentsCommand(sub, {
      args,
      out: () => undefined,
      personOnly: (act, command) => {
        asked.push([act, command]);
        throw new Error('refused');
      },
      context: () => w.ctx,
    });
  assert.equal(await run('list', '--json'), 0);
  assert.equal(await run('guide', 'dsh'), 0);
  assert.equal(await run('skill', 'list'), 0);
  assert.deepEqual(asked, []);
  await assert.rejects(run('install', 'cursor', '--replace'), /refused/);
  await assert.rejects(run('update', '--all'), /refused/);
  await assert.rejects(run('skill', 'install', '--global'), /refused/);
  await assert.rejects(run('skill', 'remove', '/x'), /refused/);
  assert.deepEqual(asked, [
    ['agent-plugin', 'open-artifacts agents install cursor --replace'],
    ['agent-plugin', 'open-artifacts agents update --all'],
    ['agent-skill', 'open-artifacts agents skill install --global'],
    ['agent-skill', 'open-artifacts agents skill remove /x'],
  ]);
  assert.equal(existsSync(w.home), false, 'nothing was done');
  await assert.rejects(run('frobnicate'), /unknown agents command/);
});

test('a copy under the old name is updated to the new name beside it, and the old folder goes', async () => {
  const w = world();
  const claudeSkills = join(w.userHome, '.claude', 'skills');
  writeJsonAt(join(claudeSkills, 'open-artifact', 'vendor', 'runtime.json'), { version: '0.21.0' });
  const profiles = [{ name: 'claude-code', title: 'Claude Code', skillsDir: '~/.claude/skills' }];
  const ctx = { ...w.ctx, profiles: () => profiles };
  assert.deepEqual(skillsReport(ctx, profiles).skillTargets.map((t) => t.skill), [null, 0]);
  const updated = await updateSkill(ctx, join(claudeSkills, 'open-artifact'));
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.equal(updated.skill?.path, join(claudeSkills, 'open-artifacts'));
  assert.equal(updated.skill?.state, 'current');
  assert.equal(existsSync(join(claudeSkills, 'open-artifact')), false, 'the old folder is still there');
  assert.deepEqual(updated.steps.map((s) => s.label), ['step-write-skill', 'step-remove-legacy-folder']);
  const report = skillsReport(ctx, profiles);
  assert.deepEqual(report.skills.map((s) => [s.path, s.state]), [[join(claudeSkills, 'open-artifacts'), 'current']]);
  assert.equal(report.skillUpdates, 0);
  assert.deepEqual(readLedger(w.ctx).skills.map((s) => s.path), [join(claudeSkills, 'open-artifacts')]);
});

test('a project that already has a copy is brought to this version; an update keeps its project', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  const first = await installSkill(w.ctx, { global: false, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.24.0') });
  assert.equal(first.ok, false, 'a light copy of another version is not this one');
  const older = await installSkill({ ...w.ctx, version: '0.24.0' }, { global: false, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.24.0') });
  assert.equal(older.ok, true, JSON.stringify(older.error));
  const report = skillsReport(w.ctx, []);
  const copy = report.skills.find((s) => s.scope === 'project');
  assert.equal(copy?.state, 'outdated');
  assert.deepEqual(copy?.project, { dir: project, display: '~/repo', subdir: '.claude/skills' });
  assert.equal(report.skillUpdates, 1);
  const updated = await updateSkill(w.ctx, copy!.path, { renderLight: renderLight('0.25.0') });
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.deepEqual(updated.skill?.project, copy?.project);
  assert.equal(readLedger(w.ctx).skills.find((s) => s.scope === 'project')?.project, project);
  const again = await installSkill(w.ctx, { global: false, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.25.0') });
  assert.equal(again.ok, true, JSON.stringify(again.error));
  assert.equal(again.skill?.state, 'current');
  assert.equal(readLedger(w.ctx).skills.filter((s) => s.scope === 'project').length, 1);
});

test('agents list words every global folder, installed or not, and the project copies', async () => {
  const w = world();
  const profiles = [{ name: 'claude-code', title: 'Claude Code', skillsDir: '~/.claude/skills' }];
  const ctx = { ...w.ctx, profiles: () => profiles };
  await installSkill(ctx, { global: true });
  await installSkill(ctx, { global: false, project: join(w.userHome, 'repo') }, { renderLight: renderLight('0.25.0') });
  let printed = '';
  await agentsCommand('skill', { args: ['list'], out: (value) => (printed = String(value)), personOnly: () => undefined, context: () => ctx });
  assert.match(printed, /^ {2}~\/\.agents\/skills \(shared\) {2}current 0\.25\.0, full$/m);
  assert.match(printed, /^ {2}~\/\.claude\/skills \(Claude Code\) {2}not installed$/m);
  assert.match(printed, /^Projects:\n {2}~\/repo \(\.agents\/skills\) {2}current 0\.25\.0, light$/m);
});
