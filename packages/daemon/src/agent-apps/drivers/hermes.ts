/**
 * Hermes Agent: its plugin is a folder with a `plugin.yaml`, linked as `~/.hermes/plugins/open-artifacts` (before 0.23,
 * `open-artifact`) and turned on with `hermes plugins enable` (`plugins.enabled` in `config.yaml`); its skill is rendered
 * for Hermes into `~/.hermes/skills/open-artifacts/` by the runtime the folder carries.
 *
 * An install links that name to the managed folder `<home>/agent-plugins/hermes` (a symbolic link; a junction on
 * Windows), renders the skill (`node <link>/skills/open-artifacts/scripts/open-artifacts.mjs skill install --command
 * open-artifacts --dir ~/.hermes/skills --harness hermes --form entry`), and runs `hermes plugins enable open-artifacts` and `hermes
 * config set plugins.entries.open-artifacts.allow_gateway_injection true`. An update replaces the managed folder (the
 * link leads to it) and renders the skill again. An uninstall turns it off, removes the link and the skill Open
 * Artifacts rendered (its SKILL.md says `generated-by`); the old name the same way. A link or a skill folder a step
 * made or removed is put back when the action does not work.
 *
 * Measured with Hermes Agent 0.23.4 in a throwaway `$HERMES_HOME`: `plugins enable` of a plugin already on exits 0;
 * `plugins enable` and `disable` of a name with no folder in `plugins/` exit 1; without a terminal, `plugins enable`
 * turns the plugin on but grants none of the capabilities it asks for (`llm.model_override`): the person grants that
 * by running it in a terminal (`hermes-grant-model`).
 *
 * A link that leads into the managed folder is `managed`; a link to any other folder is `dev` (never changed); a folder
 * copied there by hand (a clone of the plugin's repository) is `copy`, which an install replaces only with `--replace`.
 * The home is `$HERMES_HOME`, else `~/.hermes`. `config.yaml` is read with `yaml.ts`' line reader: a file it cannot read
 * says nothing about whether the plugin is turned on.
 */

import { readlinkSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SKILL_GENERATED_BY, skillFileKey } from '@openartifactsai/protocol';
import type { AgentsContext } from '../context.ts';
import { expandTilde } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin, type StepIo } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { LEGACY_NAME, PLUGIN_NAME, isLink, linkFolder, present, readPluginYaml, readText, removeFolder } from '../files.ts';
import { findProgram } from '../programs.ts';
import { yamlList } from '../yaml.ts';
import { engineStep, isManaged, pluginAt, prepareSteps, preparedFolder, runStep } from './shared.ts';

const MANIFEST = 'plugin.yaml';

const hermesHome = (ctx: AgentsContext): string => (ctx.env.HERMES_HOME?.trim() ? expandTilde(ctx, ctx.env.HERMES_HOME.trim()) : join(ctx.userHome, '.hermes'));
const linkOf = (ctx: AgentsContext, name: string): string => join(hermesHome(ctx), 'plugins', name);
const skillOf = (ctx: AgentsContext, name: string): string => join(hermesHome(ctx), 'skills', name);
/** The launcher of the runtime the linked plugin carries. */
const launcherOf = (ctx: AgentsContext): string => join(linkOf(ctx, PLUGIN_NAME), 'skills', PLUGIN_NAME, 'scripts', 'open-artifacts.mjs');
const skillArgs = (ctx: AgentsContext): string[] => [launcherOf(ctx), 'skill', 'install', '--command', PLUGIN_NAME, '--dir', join(hermesHome(ctx), 'skills'), '--harness', 'hermes', '--form', 'entry'];

/** `plugins.enabled` and `plugins.disabled` of `config.yaml`, or `null` when it cannot be read. */
function pluginLists(ctx: AgentsContext): { enabled: string[]; disabled: string[] } | null {
  const content = readText(join(hermesHome(ctx), 'config.yaml'));
  if (content === null) return null;
  const enabled = yamlList(content, 'plugins', 'enabled');
  const disabled = yamlList(content, 'plugins', 'disabled');
  return enabled && disabled ? { enabled, disabled } : null;
}

/** Where the link `link` leads, or `null` when it cannot be read. */
function targetOf(link: string): string | null {
  try {
    return resolve(dirname(link), readlinkSync(link));
  } catch {
    return null;
  }
}

/** The plugin Hermes loads as `name` (a link, or a folder), or `null`. */
function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const link = linkOf(ctx, name);
  if (!present(link)) return null;
  const linked = isLink(link);
  const folder = linked ? targetOf(link) : link;
  if (!folder) return { version: null, path: null, source: 'unknown', problem: { code: 'broken-manifest-unreadable', args: { path: link } } };
  const said = readPluginYaml(folder, MANIFEST);
  if (said.readable && said.name !== PLUGIN_NAME && said.name !== LEGACY_NAME) {
    return { version: said.version, path: folder, source: 'unknown', foreign: { path: folder, name: said.name ?? '?' } };
  }
  const managed = linked && isManaged(ctx, folder, 'hermes');
  const plugin = pluginAt(folder, MANIFEST, linked ? (managed ? 'managed' : 'directory') : 'copy', null, (dir) => readPluginYaml(dir, MANIFEST));
  if (linked && !managed) plugin.dev = true;
  if (name === PLUGIN_NAME && !plugin.problem) {
    const lists = pluginLists(ctx);
    if (lists && (!lists.enabled.includes(name) || lists.disabled.includes(name))) plugin.disabled = true;
  }
  return plugin;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PLUGIN_NAME);
  detection.legacy = found(ctx, LEGACY_NAME);
  return detection;
}

/** Whether the skill folder `dir` holds a skill Open Artifacts rendered (its SKILL.md says `generated-by`). */
const rendered = (dir: string): boolean => !!skillFileKey(readText(join(dir, 'SKILL.md')) ?? '', SKILL_GENERATED_BY);

/** Links the plugin's name to the managed folder, unless it already leads there. */
async function linkPlugin(io: StepIo): Promise<void> {
  const link = linkOf(io.ctx, PLUGIN_NAME);
  const target = isLink(link) ? targetOf(link) : null;
  if (target && isManaged(io.ctx, target, 'hermes')) return;
  await io.swap('step-link-plugin', () => linkFolder(io.ctx, link, io.plugin));
}

/** Renders the skill for Hermes with the runtime the linked plugin carries (a skill folder it makes goes on a failure). */
async function renderSkill(io: StepIo): Promise<void> {
  const node = findProgram(io.ctx, 'node');
  if (!node) throw new AgentsError('cli_not_found', { program: 'node' }, 'Install Node.js 22.18 or newer, then run again.');
  const dir = skillOf(io.ctx, PLUGIN_NAME);
  if (!present(dir)) {
    await io.swap(null, () => ({
      target: dir,
      commit() {},
      rollback() {
        rmSync(dir, { recursive: true, force: true });
      },
    }));
  }
  await io.runProgram('step-write-skill', node, skillArgs(io.ctx));
}

/** Turns `name` off, removes its link (or folder) and the skill Open Artifacts rendered for it. */
async function remove(io: StepIo, name: string): Promise<void> {
  const legacy = name === LEGACY_NAME;
  const link = linkOf(io.ctx, name);
  if (present(link)) {
    // Hermes knows a plugin only by its folder: turn it off while the folder is there (tolerated: it may be off).
    await io.run(legacy ? 'step-legacy-disable' : 'step-plugin-disable', ['plugins', 'disable', name], { tolerate: true });
    await io.swap(legacy ? 'step-remove-legacy-folder' : 'step-unlink-plugin', () => removeFolder(io.ctx, link));
  }
  const skill = skillOf(io.ctx, name);
  if (rendered(skill)) await io.swap(legacy ? 'step-remove-legacy-skill' : 'step-remove-skill', () => removeFolder(io.ctx, skill));
}

async function install(io: StepIo): Promise<void> {
  await linkPlugin(io);
  await renderSkill(io);
  await io.run('step-plugin-enable', ['plugins', 'enable', PLUGIN_NAME]);
  await io.run('step-plugin-config', ['config', 'set', `plugins.entries.${PLUGIN_NAME}.allow_gateway_injection`, 'true']);
}

export const hermes: AgentDriver = {
  id: 'hermes',
  title: 'Hermes Agent',
  method: 'cli',
  program: 'hermes',
  configDir: hermesHome,
  wrapper: 'hermes',
  prepare: { manifest: MANIFEST, read: (dir) => readPluginYaml(dir, MANIFEST) },
  byHand: true,
  detect,
  cli: {
    install,
    async update(io) {
      // The managed folder was just replaced: the link leads to the new one (one that does not is put right).
      await linkPlugin(io);
      await renderSkill(io);
    },
    uninstall: (io) => remove(io, PLUGIN_NAME),
    removeLegacy: (io) => remove(io, LEGACY_NAME),
    async migrate(io) {
      await install(io);
      // Best effort: what stays under the old name does not stop the new one.
      await remove(io, LEGACY_NAME).catch(() => undefined);
    },
  },
  next: { install: ['hermes-restart', 'hermes-grant-model'], uninstall: ['hermes-restart'], 'remove-legacy': ['hermes-restart'] },
  guide: (ctx, status) => {
    const { state, source, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const prepared = preparedFolder(ctx, hermes)!;
    const link = linkOf(ctx, PLUGIN_NAME);
    const win = ctx.platform === 'win32';
    const linked = (state === 'current' || state === 'outdated' || state === 'newer') && source === 'managed';
    const steps = [...engineStep(hermes.id, status), ...(status.actions.includes('prepare') ? prepareSteps(hermes.id, prepared) : [])];
    if (!linked) steps.push(runStep(win ? ['mklink', '/J', link, prepared.path] : ['ln', '-sfn', prepared.path, link], ctx.platform, prepared.path));
    const disabled = status.notes.some((note) => note.code === 'disabled');
    if (!linked || disabled) {
      steps.push(runStep(['hermes', 'plugins', 'enable', PLUGIN_NAME], ctx.platform));
      steps.push(runStep(['hermes', 'config', 'set', `plugins.entries.${PLUGIN_NAME}.allow_gateway_injection`, 'true'], ctx.platform));
    }
    steps.push(runStep(['node', ...skillArgs(ctx)], ctx.platform));
    if (status.plugin.legacy || state === 'legacy') {
      steps.push(runStep(['hermes', 'plugins', 'disable', LEGACY_NAME], ctx.platform));
      steps.push(runStep(win ? ['rmdir', linkOf(ctx, LEGACY_NAME)] : ['rm', linkOf(ctx, LEGACY_NAME)], ctx.platform));
      steps.push(runStep(win ? ['rmdir', '/S', skillOf(ctx, LEGACY_NAME)] : ['rm', '-r', skillOf(ctx, LEGACY_NAME)], ctx.platform));
    }
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
