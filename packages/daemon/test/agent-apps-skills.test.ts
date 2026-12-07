/**
 * The skill for agents not in the list: a whole copy in a global skills folder or a project (the default), a light
 * SKILL.md in a project that runs the global copy (`light`, `--light`), what the list finds (its own installs, `npx skills add` ones, the old name, links), update and remove, a
 * project copy linked from the project's other skills folders (`--link`), and the person-only guard of the `agents`
 * command.
 */

import { canSymlink, filesUnder, world, writeJsonAt } from './agent-apps-helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { test } from 'node:test';
import type { PersonAct } from '../src/agent-session.ts';
import { agentsCommand } from '../src/agent-apps/cli.ts';
import { linkFolder, removeFolder } from '../src/agent-apps/files.ts';
import { readLedger } from '../src/agent-apps/ledger.ts';
import { installSkill, lightCli, projectDirOf, removeSkill, skillsReport, tildePath, updateSkill } from '../src/agent-apps/skills.ts';
import type { World } from './agent-apps-helpers.ts';

/** The runtime's own version: the real renderer writes it in the SKILL.md it makes, and an install checks it there. */
const RUNTIME_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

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
  const result = await installSkill(w.ctx, { global: false, light: true, project }, { renderLight: renderLight('0.25.0') });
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
  assert.match(readFileSync(join(path, 'SKILL.md'), 'utf8'), /node "\$HOME\/\.agents\/skills\/open-artifacts\/scripts\/open-artifacts\.mjs" artifact/);
  assert.ok(existsSync(join(globalPath(w), 'vendor', 'runtime.json')), 'the global copy is installed first');
  assert.deepEqual(result.next, [{ code: 'install-global-first', args: { path: globalPath(w) } }]);
  const ledger = readLedger(w.ctx).skills;
  assert.deepEqual(ledger.map((s) => [s.scope, s.form]), [['global', 'full'], ['project', 'light']]);
  assert.equal(ledger[1]?.cli, 'node "$HOME/.agents/skills/open-artifacts/scripts/open-artifacts.mjs"');
  assert.equal(ledger[1]?.project, project);
  // The project copy is found only through the ledger.
  assert.deepEqual(skillsReport(w.ctx, []).skills.map((s) => s.scope), ['global', 'project']);
  assert.equal(tildePath(w.ctx, join(w.userHome, 'x', 'y')), '~/x/y');
  assert.equal(tildePath(w.ctx, join(w.home, 'x')).startsWith('~'), false);
});

test('skill install --project: a whole copy by default, with its runtime, needing no global copy', async () => {
  const w = world();
  const project = join(w.userHome, 'work', 'app');
  const result = await installSkill(w.ctx, { global: false, project });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const path = join(project, '.agents', 'skills', 'open-artifacts');
  assert.deepEqual([result.skill?.form, result.skill?.scope, result.skill?.version], ['full', 'project', '0.25.0']);
  assert.ok(existsSync(join(path, 'vendor', 'runtime.json')), 'no runtime in the project copy');
  assert.equal(existsSync(globalPath(w)), false, 'a global copy was installed');
  assert.deepEqual(result.next, []);
  assert.deepEqual(readLedger(w.ctx).skills.map((s) => [s.scope, s.form, s.project]), [['project', 'full', project]]);
});

test('skill install --project with the real renderer keeps the $HOME path literal', async () => {
  const w = world({ version: RUNTIME_VERSION });
  await installSkill(w.ctx, { global: true });
  const project = join(w.userHome, 'repo');
  const result = await installSkill(w.ctx, { global: false, light: true, project, subdir: join('.claude', 'skills') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const text = readFileSync(join(project, '.claude', 'skills', 'open-artifacts', 'SKILL.md'), 'utf8');
  assert.match(text, /^generated-by: open-artifacts /m);
  assert.ok(text.includes('node "$HOME/.agents/skills/open-artifacts/scripts/open-artifacts.mjs"'));
  assert.ok(!text.includes(w.userHome), 'no home folder path is written');
});

test('a light copy runs the global copy by "$HOME/…" (what every shell expands), else by its path, quoted, with /', () => {
  const w = world();
  assert.equal(lightCli(w.ctx, join(w.userHome, '.agents', 'skills', 'open-artifacts')), 'node "$HOME/.agents/skills/open-artifacts/scripts/open-artifacts.mjs"');
  const outside = join(w.home, 'skills', 'open-artifacts');
  assert.equal(lightCli(w.ctx, outside), `node "${join(outside, 'scripts', 'open-artifacts.mjs').split(sep).join('/')}"`);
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
  const first = await installSkill(w.ctx, { global: false, light: true, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.24.0') });
  assert.equal(first.ok, false, 'a light copy of another version is not this one');
  const older = await installSkill({ ...w.ctx, version: '0.24.0' }, { global: false, light: true, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.24.0') });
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
  const again = await installSkill(w.ctx, { global: false, light: true, project, subdir: join('.claude', 'skills') }, { renderLight: renderLight('0.25.0') });
  assert.equal(again.ok, true, JSON.stringify(again.error));
  assert.equal(again.skill?.state, 'current');
  assert.equal(readLedger(w.ctx).skills.filter((s) => s.scope === 'project').length, 1);
});

test('agents list words every global folder, installed or not, and the project copies', async () => {
  const w = world();
  const profiles = [{ name: 'claude-code', title: 'Claude Code', skillsDir: '~/.claude/skills' }];
  const ctx = { ...w.ctx, profiles: () => profiles };
  await installSkill(ctx, { global: true });
  await installSkill(ctx, { global: false, light: true, project: join(w.userHome, 'repo') }, { renderLight: renderLight('0.25.0') });
  let printed = '';
  await agentsCommand('skill', { args: ['list'], out: (value) => (printed = String(value)), personOnly: () => undefined, context: () => ctx });
  assert.match(printed, /^ {2}~\/\.agents\/skills \(shared\) {2}current 0\.25\.0, full$/m);
  assert.match(printed, /^ {2}~\/\.claude\/skills \(Claude Code\) {2}not installed$/m);
  assert.match(printed, /^Projects:\n {2}~\/repo \(\.agents\/skills\) {2}current 0\.25\.0, light$/m);
});

/** Whether `path` is a link (a symbolic link, or a junction on Windows). */
const isLinkAt = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** A link made by hand from `link` to `to` (a junction on Windows, which needs no privilege). */
const linkByHand = (to: string, link: string): void => {
  mkdirSync(join(link, '..'), { recursive: true });
  symlinkSync(to, link, 'junction');
};

test('skill install --project --link: one copy, a relative link to it from another skills folder, recorded and listed', async () => {
  const w = world();
  const project = join(w.userHome, 'work', 'app');
  const result = await installSkill(w.ctx, { global: false, light: true, project, links: ['.claude/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const path = join(project, '.agents', 'skills', 'open-artifacts');
  const link = join(project, '.claude', 'skills', 'open-artifacts');
  assert.equal(isLinkAt(link), true);
  if (process.platform !== 'win32') assert.equal(isAbsolute(readlinkSync(link)), false, 'the link is relative, so it moves with the repository');
  assert.equal(realpathSync(link), realpathSync(path));
  assert.ok(readFileSync(join(link, 'SKILL.md'), 'utf8').includes('generated-by: open-artifacts 0.25.0'));
  assert.equal(result.skill?.path, path);
  assert.deepEqual(result.skill?.links, ['.claude/skills']);
  assert.deepEqual(result.steps.map((s) => s.label), ['step-write-skill', 'step-write-skill', 'step-link-skill']);
  assert.deepEqual(readLedger(w.ctx).skills.find((s) => s.scope === 'project')?.links, ['.claude/skills']);
  // The link is not a copy of its own.
  const report = skillsReport(w.ctx, []);
  assert.deepEqual(report.skills.map((s) => [s.scope, s.path, s.links]), [['global', globalPath(w), undefined], ['project', path, ['.claude/skills']]]);
  let printed = '';
  await agentsCommand('skill', { args: ['list'], out: (value) => (printed = String(value)), personOnly: () => undefined, context: () => w.ctx });
  assert.match(printed, /^Projects:\n {2}~\/work\/app \(\.agents\/skills, linked from \.claude\/skills\) {2}current 0\.25\.0, light$/m);
  // Again, with one more: the link there is kept, the new one made, both recorded.
  const again = await installSkill(w.ctx, { global: false, light: true, project, links: ['.github/skills/', '.claude\\skills\\open-artifacts', '.agents/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(again.ok, true, JSON.stringify(again.error));
  assert.deepEqual(again.steps.map((s) => s.label), ['step-write-skill', 'step-link-skill', 'step-link-skill']);
  assert.deepEqual(again.skill?.links, ['.claude/skills', '.github/skills']);
  assert.deepEqual(readLedger(w.ctx).skills.find((s) => s.scope === 'project')?.links, ['.claude/skills', '.github/skills']);
  assert.deepEqual(readdirSync(join(project, '.claude', 'skills')), ['open-artifacts'], 'nothing is left beside the link');
});

test('a link from a folder that is itself a link still leads to the copy', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  mkdirSync(join(project, 'config', 'claude'), { recursive: true });
  linkByHand(join(project, 'config', 'claude'), join(project, '.claude'));
  const result = await installSkill(w.ctx, { global: false, light: true, project, links: ['.claude/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.deepEqual(result.skill?.links, ['.claude/skills']);
  assert.equal(realpathSync(join(project, 'config', 'claude', 'skills', 'open-artifacts')), realpathSync(join(project, '.agents', 'skills', 'open-artifacts')));
});

test('a copy installed on its own in a linked folder is replaced by the link, and its record goes', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  const separate = await installSkill(w.ctx, { global: false, project, subdir: '.claude/skills' });
  assert.equal(separate.ok, true, JSON.stringify(separate.error));
  const result = await installSkill(w.ctx, { global: false, light: true, project, links: ['.claude/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const link = join(project, '.claude', 'skills', 'open-artifacts');
  assert.equal(isLinkAt(link), true);
  assert.equal(realpathSync(link), realpathSync(join(project, '.agents', 'skills', 'open-artifacts')));
  assert.deepEqual(readdirSync(join(project, '.claude', 'skills')), ['open-artifacts'], 'the old copy is deleted');
  assert.deepEqual(readLedger(w.ctx).skills.map((s) => [s.scope, s.form, s.path, s.links]), [
    ['global', 'full', globalPath(w), undefined],
    ['project', 'light', join(project, '.agents', 'skills', 'open-artifacts'), ['.claude/skills']],
  ]);
  assert.equal(skillsReport(w.ctx, []).skills.length, 2);
});

test('a link to a folder that is not ours, or to elsewhere, fails the install and undoes all of it', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  const path = join(project, '.agents', 'skills', 'open-artifacts');
  const before = await installSkill(w.ctx, { global: false, light: true, project }, { renderLight: renderLight('0.25.0') });
  assert.equal(before.ok, true, JSON.stringify(before.error));
  writeFileSync(join(path, 'mine.txt'), 'kept\n');
  const foreign = join(project, '.github', 'skills', 'open-artifacts');
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, 'SKILL.md'), '---\nname: open-artifacts\n---\nsomeone else’s\n');
  const ledger = readLedger(w.ctx);
  const refused = await installSkill(w.ctx, { global: false, light: true, project, links: ['.claude/skills', '.github/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(refused.ok, false);
  assert.equal(refused.error?.code, 'foreign_folder');
  assert.deepEqual(refused.steps.map((s) => [s.label, s.code]), [['step-write-skill', 0], ['step-link-skill', 0], ['step-link-skill', null]]);
  assert.ok(refused.steps[2]!.tail.includes(foreign), 'the failed step names the folder');
  assert.equal(readFileSync(join(path, 'mine.txt'), 'utf8'), 'kept\n', 'the copy is the one before');
  assert.equal(existsSync(join(project, '.claude')), false, 'the link made first is undone, with its folders');
  assert.deepEqual(filesUnder(join(project, '.github')), ['skills/open-artifacts/SKILL.md']);
  assert.deepEqual(readdirSync(join(project, '.agents', 'skills')), ['open-artifacts']);
  assert.deepEqual(readLedger(w.ctx), ledger);
  assert.equal(refused.skill?.links, undefined);

  // A link to a folder elsewhere is never changed.
  const elsewhere = join(w.other, 'skill');
  writeJsonAt(join(elsewhere, 'vendor', 'runtime.json'), { version: '0.26.0' });
  linkByHand(elsewhere, join(project, '.claude', 'skills', 'open-artifacts'));
  const linked = await installSkill(w.ctx, { global: false, light: true, project, links: ['.claude/skills'] }, { renderLight: renderLight('0.25.0') });
  assert.equal(linked.error?.code, 'dev_install');
  assert.match(linked.error!.message, /Leave this folder out, or remove the link\.$/);
  assert.equal(realpathSync(join(project, '.claude', 'skills', 'open-artifacts')), realpathSync(elsewhere));
  assert.equal(readFileSync(join(path, 'mine.txt'), 'utf8'), 'kept\n');
  assert.deepEqual(readLedger(w.ctx), ledger);
});

test('a skills folder that is not one inside the project is refused before anything is written', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  for (const place of [{ subdir: '../x' }, { subdir: '/abs' }, { links: ['a/../b'] }, { links: ['/abs'] }, { links: ['~/.claude/skills'] }, { links: ['C:\\skills'] }, { links: ['.agents/skills/open-artifacts/x'] }]) {
    const result = await installSkill(w.ctx, { global: false, light: true, project, ...place }, { renderLight: renderLight('0.25.0') });
    assert.equal(result.ok, false, JSON.stringify(place));
    assert.equal(result.error?.code, 'invalid_argument', JSON.stringify(place));
    assert.deepEqual(result.steps, []);
  }
  assert.equal(existsSync(project), false);
  assert.equal(existsSync(w.home), false, 'not even the global copy');
  assert.equal(existsSync(join(w.userHome, '.agents')), false);
  assert.equal(projectDirOf('.claude\\skills\\'), '.claude/skills');
  assert.equal(projectDirOf(' .claude/skills/open-artifacts/ '), '.claude/skills');
  for (const bad of ['', '.', 'a/./b', '..', 'a//b', 'a b', 'a/b/c/d/e/f/g', 'D:x']) assert.equal(projectDirOf(bad), null, bad);
});

test('an update keeps the links; update and remove by a link act on its copy; remove takes the links away', async () => {
  const w = world();
  const project = join(w.userHome, 'repo');
  const old = w.withVersion('0.24.0');
  const installed = await installSkill(old, { global: false, light: true, project, links: ['.claude/skills', '.github/skills'] }, { renderLight: renderLight('0.24.0') });
  assert.equal(installed.ok, true, JSON.stringify(installed.error));
  const path = join(project, '.agents', 'skills', 'open-artifacts');
  const link = join(project, '.claude', 'skills', 'open-artifacts');
  // By the folder that holds the link: the copy is updated, and the links lead to it still.
  const updated = await updateSkill(w.ctx, join(project, '.claude', 'skills'), { renderLight: renderLight('0.25.0') });
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.equal(updated.skill?.path, path);
  assert.equal(updated.skill?.version, '0.25.0');
  assert.deepEqual(updated.skill?.links, ['.claude/skills', '.github/skills']);
  assert.ok(readFileSync(join(link, 'SKILL.md'), 'utf8').includes('generated-by: open-artifacts 0.25.0'));
  assert.deepEqual(readLedger(w.ctx).skills.find((s) => s.scope === 'project')?.links, ['.claude/skills', '.github/skills']);
  // A link made by hand to the same copy is not one of its links: it is never changed here.
  linkByHand(path, join(project, '.cursor', 'skills', 'open-artifacts'));
  assert.equal((await removeSkill(w.ctx, join(project, '.cursor', 'skills', 'open-artifacts'))).error?.code, 'dev_install');
  assert.deepEqual(skillsReport(w.ctx, []).skills.find((s) => s.scope === 'project')?.links, ['.claude/skills', '.github/skills']);
  // Removed by a link: the copy and its links go; the link made by hand is left, leading nowhere.
  const removed = await removeSkill(w.ctx, link);
  assert.equal(removed.ok, true, JSON.stringify(removed.error));
  assert.equal(removed.skill, null);
  assert.deepEqual(removed.steps.map((s) => s.label), ['step-remove-link', 'step-remove-folder']);
  for (const dir of ['.agents', '.claude', '.github']) assert.deepEqual(readdirSync(join(project, dir, 'skills')), [], `${dir}/skills is left empty`);
  assert.deepEqual(readLedger(w.ctx).skills.map((s) => s.scope), ['global']);
});

test('removing or undoing a link never deletes what it leads to', () => {
  const w = world();
  const target = join(w.other, 'skill');
  writeJsonAt(join(target, 'vendor', 'runtime.json'), { version: '0.25.0' });
  const link = join(w.userHome, 'repo', '.claude', 'skills', 'open-artifacts');
  const made = linkFolder(w.ctx, link, target);
  assert.equal(realpathSync(link), realpathSync(target));
  made.rollback();
  assert.equal(existsSync(join(w.userHome, 'repo')), false, 'the folders made for it go too');
  assert.deepEqual(filesUnder(target), ['vendor/runtime.json']);
  linkFolder(w.ctx, link, target).commit();
  const removed = removeFolder(w.ctx, link);
  assert.equal(existsSync(link), false);
  removed.rollback();
  assert.equal(realpathSync(link), realpathSync(target));
  removeFolder(w.ctx, link).commit();
  assert.deepEqual(readdirSync(join(link, '..')), []);
  assert.deepEqual(filesUnder(target), ['vendor/runtime.json']);
});

test('agents skill install --project: a whole copy unless --light; --full is still taken', async () => {
  const w = world({ version: RUNTIME_VERSION });
  const asked: string[] = [];
  let printed: unknown = null;
  const run = (...args: string[]): Promise<number> =>
    agentsCommand('skill', { args, out: (value) => (printed = value), personOnly: (_act, command) => void asked.push(command), context: () => w.ctx });
  const skill = () => (printed as { skill: { form: string; path: string } }).skill;
  assert.equal(await run('install', '--project', join(w.userHome, 'a'), '--json'), 0);
  assert.equal(skill().form, 'full');
  assert.equal(await run('install', '--project', join(w.userHome, 'b'), '--full', '--json'), 0);
  assert.equal(skill().form, 'full');
  assert.equal(await run('install', '--project', join(w.userHome, 'c'), '--light', '--json'), 0);
  assert.equal(skill().form, 'light');
  assert.deepEqual(asked, [
    `open-artifacts agents skill install --project ${join(w.userHome, 'a')}`,
    `open-artifacts agents skill install --project ${join(w.userHome, 'b')}`,
    `open-artifacts agents skill install --project ${join(w.userHome, 'c')} --light`,
  ]);
});

test('agents skill install takes --link more than once, only with --project', async () => {
  const w = world();
  const asked: string[] = [];
  let printed: unknown = null;
  const run = (...args: string[]): Promise<number> =>
    agentsCommand('skill', { args, out: (value) => (printed = value), personOnly: (_act, command) => void asked.push(command), context: () => w.ctx });
  const project = join(w.userHome, 'repo');
  assert.equal(await run('install', '--project', project, '--link', '.claude/skills', '--subdir', '.agents/skills', '--link', '.github/skills', '--json'), 0);
  assert.deepEqual(asked, [`open-artifacts agents skill install --project ${project} --subdir .agents/skills --link .claude/skills --link .github/skills`]);
  assert.deepEqual((printed as { skill: { links: string[] } }).skill.links, ['.claude/skills', '.github/skills']);
  await assert.rejects(run('install', '--global', '--link', '.claude/skills'), /--link .*--project/);
  await assert.rejects(run('install', '--global', '--light'), /--light .*--project/);
  await assert.rejects(run('install', '--project', project, '--full', '--light'), /--full and --light/);
  await assert.rejects(run('install', '--project', project, '--link'), /--link needs a value/);
  assert.equal(asked.length, 1);
  assert.equal(await run('install', '--project', project, '--link', '../x', '--json'), 1);
  assert.equal((printed as { error: { code: string } }).error.code, 'invalid_argument');
});
