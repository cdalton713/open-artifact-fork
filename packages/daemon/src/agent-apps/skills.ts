/**
 * The skill for agents not in the list: a whole copy in a skills folder (`full`: the skill with its runtime, which runs
 * on its own), or, in a project, only a SKILL.md whose commands run the global copy (`light`: a few KB, fit to commit).
 *
 * Found where `installs.json` says, and in the skills folders known here (`~/.agents/skills`, and every harness
 * profile's `skillsDir`): a folder `open-artifacts` (or `open-artifact`, the name before 0.23) is a full copy when it
 * has `vendor/runtime.json`, a light one when its SKILL.md says `generated-by: open-artifacts <version>`; a link is
 * shown and never changed (`dev`). Anything else of that name is not ours and is left alone.
 */

import { renameSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compareVersions } from '@openartifactsai/harness-kit';
import { SKILL_GENERATED_BY, skillFileKey } from '@openartifactsai/protocol';
import { installSkillFile } from '../cli-skill.ts';
import { samePath } from '../paths.ts';
import type { AgentMcpSnippet, AgentMessage, AgentSkillTarget, AgentSkillsReport, AgentStep, AgentsActionResult, SkillInstall } from './contract.ts';
import { expandTilde, type AgentProfile, type AgentsContext } from './context.ts';
import { folderInUse } from './daemon-use.ts';
import { AgentsError } from './errors.ts';
import { copySkill, isLink, LEGACY_NAME, PLUGIN_NAME, present, readJsonFile, readText, record, removeFolder, replaceFolder, text, type FolderSwap } from './files.ts';
import { readLedger, updateLedger, type LedgerSkill } from './ledger.ts';

/** The skills folder of a project, under it, by default. */
export const PROJECT_SKILLS = join('.agents', 'skills');

/** `path` as `~/…` when it is under the home folder (as written into a SKILL.md, so it holds no user name). */
export function tildePath(ctx: AgentsContext, path: string): string {
  const rel = relative(ctx.userHome, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return path;
  return `~/${rel.split(sep).join('/')}`;
}

/**
 * The folders a global copy can go to: `~/.agents/skills` first, then each profile's `skillsDir` (no repeats). Each
 * one's `skill` is filled in by {@link skillsReport}.
 */
export function skillTargets(ctx: AgentsContext, profiles: AgentProfile[] | null): AgentSkillTarget[] {
  const dir = join(ctx.userHome, '.agents', 'skills');
  const targets: AgentSkillTarget[] = [{ id: 'default', dir, label: '~/.agents/skills', display: tildePath(ctx, dir), title: null, skill: null }];
  for (const profile of profiles ?? []) {
    if (!profile.skillsDir) continue;
    const dir = resolve(expandTilde(ctx, profile.skillsDir));
    if (targets.some((target) => samePath(target.dir, dir))) continue;
    targets.push({ id: profile.name, dir, label: `${profile.title} (${tildePath(ctx, dir)})`, display: tildePath(ctx, dir), title: profile.title, skill: null });
  }
  return targets;
}

/** A copy older than the version carried here, which `agents skill update` brings to it. */
export const skillUpdatable = (skill: SkillInstall): boolean => skill.state === 'outdated' || skill.state === 'legacy';

/** A project copy's project: `project` when the ledger names it, else the folder three up (`<project>/<a>/<b>/open-artifacts`). */
function projectPlace(ctx: AgentsContext, path: string, project: string | null): NonNullable<SkillInstall['project']> {
  const dir = project ?? projectOf(path);
  return { dir, display: tildePath(ctx, dir), subdir: relative(dir, dirname(path)).split(sep).join('/') };
}

/** What a folder holds, when it is a copy of the skill. */
function skillAt(ctx: AgentsContext, path: string, scope: SkillInstall['scope'], managed: boolean, project: string | null = null): SkillInstall | null {
  if (!present(path)) return null;
  const runtime = text(record(readJsonFile(join(path, 'vendor', 'runtime.json')))?.version);
  const said = skillFileKey(readText(join(path, 'SKILL.md')) ?? '', SKILL_GENERATED_BY);
  const light = !runtime && said ? (/(\d+\.\d+\.\d+[\w.+-]*)\s*$/.exec(said)?.[1] ?? null) : null;
  if (!runtime && !said) return null;
  const version = runtime ?? light;
  const state: SkillInstall['state'] = isLink(path)
    ? 'dev'
    : basename(path) === LEGACY_NAME
      ? 'legacy'
      : !version
        ? 'outdated'
        : ((): SkillInstall['state'] => {
            const order = compareVersions(version, ctx.version);
            return order === 0 ? 'current' : order < 0 ? 'outdated' : 'newer';
          })();
  return { path, form: runtime ? 'full' : 'light', scope, version, state, managed, display: tildePath(ctx, path), project: scope === 'project' ? projectPlace(ctx, path, project) : null };
}

/** Every copy of the skill found: the ledger's, then the known skills folders'. */
export function findSkills(ctx: AgentsContext, profiles: AgentProfile[] | null): SkillInstall[] {
  const ledger = readLedger(ctx).skills;
  const found: SkillInstall[] = [];
  const add = (skill: SkillInstall | null): void => {
    if (skill && !found.some((other) => samePath(other.path, skill.path))) found.push(skill);
  };
  for (const entry of ledger) add(skillAt(ctx, entry.path, entry.scope, true, entry.project ?? null));
  for (const target of skillTargets(ctx, profiles)) {
    for (const name of [PLUGIN_NAME, LEGACY_NAME]) {
      const path = join(target.dir, name);
      add(skillAt(ctx, path, 'global', ledger.some((entry) => samePath(entry.path, path))));
    }
  }
  return found;
}

/** The global whole copy the light copies and MCP clients run: the ledger's, else the default folder's. */
function globalSkill(skills: SkillInstall[], ctx: AgentsContext): SkillInstall | null {
  const usable = (skill: SkillInstall): boolean => skill.scope === 'global' && skill.form === 'full' && skill.state !== 'legacy';
  const fallback = join(ctx.userHome, '.agents', 'skills', PLUGIN_NAME);
  return skills.find((skill) => usable(skill) && skill.managed) ?? skills.find((skill) => usable(skill) && samePath(skill.path, fallback)) ?? null;
}

/** The MCP server entry that runs the global copy. */
export function mcpSnippet(skill: SkillInstall | null): AgentMcpSnippet | null {
  if (!skill) return null;
  const args = [join(skill.path, 'scripts', 'open-artifacts.mjs'), 'mcp'];
  return { command: 'node', args, json: JSON.stringify({ mcpServers: { 'open-artifacts': { command: 'node', args } } }, null, 2) };
}

/** `agents skill list`: every copy, every global folder with the copy in it, and how many can be updated. */
export function skillsReport(ctx: AgentsContext, profiles: AgentProfile[] | null): AgentSkillsReport {
  const skills = findSkills(ctx, profiles);
  const targets = skillTargets(ctx, profiles).map((target) => {
    const index = [PLUGIN_NAME, LEGACY_NAME].map((name) => skills.findIndex((skill) => samePath(skill.path, join(target.dir, name)))).find((i) => i >= 0);
    return { ...target, skill: index ?? null };
  });
  return { skills, skillTargets: targets, skillUpdates: skills.filter(skillUpdatable).length, mcp: mcpSnippet(globalSkill(skills, ctx)) };
}

/** Where a skill install goes. */
export type SkillPlace = { global: true; dir?: string } | { global: false; project: string; subdir?: string; full?: boolean };

/** What the skill actions are given besides the place. */
export interface SkillActionOptions {
  restartDaemon?: boolean;
  /** Writes a light SKILL.md in `dir/open-artifacts/` whose commands run `cli` (tests give their own). */
  renderLight?: (options: { dir: string; cli: string; workspace: string }) => void;
}

const defaultRenderLight: NonNullable<SkillActionOptions['renderLight']> = ({ dir, cli, workspace }) =>
  void installSkillFile({ command: PLUGIN_NAME, dir, cli, form: 'full', workspace, force: true });

/** A skill action in progress: its steps and what can be undone. */
interface Work {
  ctx: AgentsContext;
  steps: AgentStep[];
  swaps: FolderSwap[];
  stopped: boolean;
  options: SkillActionOptions;
  /** A project copy's project, as the ledger names it. */
  project?: string;
}

async function step<T>(work: Work, label: AgentStep['label'], run: () => Promise<T> | T): Promise<T> {
  try {
    const value = await run();
    work.steps.push({ label, command: null, code: 0, tail: '' });
    return value;
  } catch (error) {
    const message = (error as Error)?.message ?? String(error);
    work.steps.push({ label, command: null, code: null, tail: message.slice(-2000) });
    if (error instanceof AgentsError) throw error;
    throw new AgentsError(label === 'step-write-skill' ? 'copy_failed' : 'step_failed', { label, command: message }, message);
  }
}

/** Refuses a folder that is a link, or not a copy of the skill. */
function assertOurs(ctx: AgentsContext, path: string): void {
  if (!present(path)) return;
  if (isLink(path)) throw new AgentsError('dev_install', { path }, 'Update it with the tool that linked it.');
  if (!skillAt(ctx, path, 'global', false)) throw new AgentsError('foreign_folder', { path }, 'Move that folder away, or choose another folder.');
}

/** Stops the daemon when it runs from `path` (only with `restartDaemon`; otherwise refuses). */
async function freeFolder(work: Work, path: string): Promise<void> {
  const inUse = await folderInUse(work.ctx, [path], true);
  if (!inUse) return;
  if (!work.options.restartDaemon) throw new AgentsError('daemon_in_use', { path: inUse }, 'Run it again with --restart-daemon.');
  if (work.ctx.daemon.state()) {
    await step(work, 'step-daemon-stop', () => work.ctx.daemon.stop());
    work.stopped = true;
  }
}

/** Writes a whole copy at `path`. */
async function writeFull(work: Work, path: string): Promise<void> {
  const { ctx } = work;
  if (!ctx.runtimeDir) throw new AgentsError('runtime_incomplete', { path: 'no runtime folder' });
  assertOurs(ctx, path);
  await freeFolder(work, path);
  work.swaps.push(await step(work, 'step-write-skill', () => replaceFolder(ctx, path, (dest) => copySkill(ctx, dest))));
}

/** Writes a light copy at `path` that runs `cli`. */
async function writeLight(work: Work, path: string, cli: string, workspace: string): Promise<void> {
  const { ctx } = work;
  assertOurs(ctx, path);
  const render = work.options.renderLight ?? defaultRenderLight;
  work.swaps.push(
    await step(work, 'step-write-skill', () =>
      replaceFolder(ctx, path, async (dest) => {
        const parent = `${dest}-render`;
        rmSync(parent, { recursive: true, force: true });
        try {
          render({ dir: parent, cli, workspace });
          renameSync(join(parent, PLUGIN_NAME), dest);
        } finally {
          rmSync(parent, { recursive: true, force: true });
        }
      }),
    ),
  );
}

/** The command a light copy runs for the global copy at `path`. */
const lightCli = (ctx: AgentsContext, path: string): string => `node ${tildePath(ctx, join(path, 'scripts', 'open-artifacts.mjs'))}`;

/** Ends a skill action: keep or undo, the ledger, the daemon, and the result. */
async function finish(work: Work, path: string, done: (skill: SkillInstall | null) => boolean, ledger: (skills: LedgerSkill[], skill: SkillInstall | null) => LedgerSkill[], next: AgentMessage[], error: AgentsError | null, scope: SkillInstall['scope']): Promise<AgentsActionResult> {
  const { ctx } = work;
  const project = work.project ?? null;
  let skill = skillAt(ctx, path, scope, true, project);
  const ok = !error && done(skill);
  if (ok) {
    for (const swap of work.swaps) swap.commit();
    updateLedger(ctx, (file) => void (file.skills = ledger(file.skills.filter((entry) => !samePath(entry.path, path)), skill)));
  } else {
    for (const swap of [...work.swaps].reverse()) {
      try {
        swap.rollback();
      } catch {
        // put back what can be
      }
    }
    skill = skillAt(ctx, path, scope, readLedger(ctx).skills.some((entry) => samePath(entry.path, path)), project);
  }
  if (work.stopped) {
    await step(work, 'step-daemon-ensure', () => ctx.daemon.ensure()).catch(() => undefined);
    next.push({ code: 'daemon-restarted' });
  }
  const failure = error ?? (ok ? null : new AgentsError('verify_failed'));
  return { ok, app: null, steps: work.steps, next: ok ? next : next.filter((n) => n.code === 'daemon-restarted'), skill, ...(failure ? { error: { code: failure.agentCode, message: failure.fix ? `${failure.message} ${failure.fix}` : failure.message } } : {}) };
}

const isCurrent = (skill: SkillInstall | null): boolean => skill?.state === 'current';

const record_ = (ctx: AgentsContext, skill: SkillInstall | null, extra: Partial<LedgerSkill> = {}): LedgerSkill[] =>
  skill ? [{ path: skill.path, form: skill.form, scope: skill.scope, version: skill.version ?? ctx.version, at: ctx.now().toISOString(), ...extra }] : [];

/** `agents skill install`. */
export async function installSkill(ctx: AgentsContext, place: SkillPlace, options: SkillActionOptions = {}): Promise<AgentsActionResult> {
  const work: Work = { ctx, steps: [], swaps: [], stopped: false, options };
  const next: AgentMessage[] = [];
  if (place.global) {
    const path = join(resolve(expandTilde(ctx, place.dir ?? join(ctx.userHome, '.agents', 'skills'))), PLUGIN_NAME);
    let error: AgentsError | null = null;
    try {
      await writeFull(work, path);
    } catch (thrown) {
      error = asAgentsError(thrown);
    }
    return finish(work, path, isCurrent, (skills, skill) => [...skills, ...record_(ctx, skill)], next, error, 'global');
  }
  const project = resolve(expandTilde(ctx, place.project));
  const path = join(project, place.subdir ?? PROJECT_SKILLS, PLUGIN_NAME);
  work.project = project;
  let error: AgentsError | null = null;
  let cli: string | undefined;
  try {
    if (place.full) {
      await writeFull(work, path);
    } else {
      // A light copy runs the global one: it is put in place first when there is none.
      let global = globalSkill(findSkills(ctx, safeProfiles(ctx)), ctx);
      if (!global) {
        const globalPath = join(ctx.userHome, '.agents', 'skills', PLUGIN_NAME);
        await writeFull(work, globalPath);
        work.swaps.at(-1)?.commit();
        updateLedger(ctx, (file) => void (file.skills = [...file.skills.filter((entry) => !samePath(entry.path, globalPath)), ...record_(ctx, skillAt(ctx, globalPath, 'global', true))]));
        global = skillAt(ctx, globalPath, 'global', true);
      }
      if (!global) throw new AgentsError('skill_not_found', { path: join(ctx.userHome, '.agents', 'skills', PLUGIN_NAME) });
      cli = lightCli(ctx, global.path);
      await writeLight(work, path, cli, project);
      next.push({ code: 'install-global-first', args: { path: global.path } });
    }
  } catch (thrown) {
    error = asAgentsError(thrown);
  }
  return finish(work, path, isCurrent, (skills, skill) => [...skills, ...record_(ctx, skill, { ...(cli ? { cli } : {}), project })], next, error, 'project');
}

/**
 * `agents skill update <path>`: a copy found here brought to this version, in its own form. A copy under the old name
 * (`open-artifact`) is written under the new one beside it, and the old folder removed.
 */
export async function updateSkill(ctx: AgentsContext, target: string, options: SkillActionOptions = {}): Promise<AgentsActionResult> {
  const work: Work = { ctx, steps: [], swaps: [], stopped: false, options };
  const { path, skill, entry } = locateSkill(ctx, target);
  const scope = skill?.scope ?? 'global';
  const project = entry?.project ?? skill?.project?.dir;
  if (project) work.project = project;
  const dest = skill?.state === 'legacy' ? join(dirname(path), PLUGIN_NAME) : path;
  let error: AgentsError | null = null;
  const next: AgentMessage[] = [];
  try {
    if (!skill) throw new AgentsError('skill_not_found', { path });
    if (skill.state === 'dev') throw new AgentsError('dev_install', { path }, 'Update it with the tool that linked it.');
    if (skill.form === 'full') await writeFull(work, dest);
    else {
      const global = globalSkill(findSkills(ctx, safeProfiles(ctx)), ctx);
      const cli = entry?.cli ?? (global ? lightCli(ctx, global.path) : null);
      if (!cli) throw new AgentsError('skill_not_found', { path: join(ctx.userHome, '.agents', 'skills', PLUGIN_NAME) }, 'Install the global copy first: open-artifacts agents skill install --global');
      await writeLight(work, dest, cli, project ?? projectOf(path));
      if (global) next.push({ code: 'install-global-first', args: { path: global.path } });
    }
    if (dest !== path) {
      if (skill.form === 'full') await freeFolder(work, path);
      work.swaps.push(await step(work, 'step-remove-legacy-folder', () => removeFolder(ctx, path)));
    }
  } catch (thrown) {
    error = asAgentsError(thrown);
  }
  const extra: Partial<LedgerSkill> = { ...(entry?.cli ? { cli: entry.cli } : {}), ...(project ? { project } : {}) };
  return finish(work, dest, isCurrent, (skills, after) => [...skills.filter((other) => !samePath(other.path, path)), ...record_(ctx, after, extra)], next, error, scope);
}

/** `agents skill remove <path>`. */
export async function removeSkill(ctx: AgentsContext, target: string, options: SkillActionOptions = {}): Promise<AgentsActionResult> {
  const work: Work = { ctx, steps: [], swaps: [], stopped: false, options };
  const { path, skill } = locateSkill(ctx, target);
  let error: AgentsError | null = null;
  try {
    if (!skill) throw new AgentsError('skill_not_found', { path });
    if (skill.state === 'dev') throw new AgentsError('dev_install', { path }, 'Remove the link with the tool that made it.');
    if (skill.form === 'full') await freeFolder(work, path);
    work.swaps.push(await step(work, 'step-remove-folder', () => removeFolder(ctx, path)));
  } catch (thrown) {
    error = asAgentsError(thrown);
  }
  return finish(work, path, (after) => !after, (skills) => skills, [], error, skill?.scope ?? 'global');
}

/** The skill copy a path names: the folder itself, or a skills folder holding `open-artifacts/`. */
function locateSkill(ctx: AgentsContext, target: string): { path: string; skill: SkillInstall | null; entry: LedgerSkill | null } {
  let path = resolve(expandTilde(ctx, target));
  if (!skillAt(ctx, path, 'global', false) && skillAt(ctx, join(path, PLUGIN_NAME), 'global', false)) path = join(path, PLUGIN_NAME);
  const entry = readLedger(ctx).skills.find((e) => samePath(e.path, path)) ?? null;
  const found = findSkills(ctx, safeProfiles(ctx)).find((skill) => samePath(skill.path, path));
  return { path, skill: found ?? skillAt(ctx, path, entry?.scope ?? 'project', !!entry), entry };
}

/** The project a project copy is in (`<project>/<a>/<b>/open-artifacts`), for rendering it. */
const projectOf = (path: string): string => resolve(path, '..', '..', '..');

function safeProfiles(ctx: AgentsContext): AgentProfile[] | null {
  try {
    return ctx.profiles();
  } catch {
    return null;
  }
}

function asAgentsError(thrown: unknown): AgentsError {
  if (thrown instanceof AgentsError) return thrown;
  const message = (thrown as Error)?.message ?? String(thrown);
  return new AgentsError('step_failed', { label: 'the skill', command: message });
}
