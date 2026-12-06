/**
 * Hermes Agent: its plugin is a folder with a `plugin.yaml`, linked as `~/.hermes/plugins/open-artifacts` (before 0.23,
 * `open-artifact`) and turned on with `hermes plugins enable` (`plugins.enabled` in `config.yaml`). Hermes asks for the
 * plugin's capabilities only at a terminal, so the engine gives the steps and, with `agents prepare`, the folder to link:
 * `<home>/agent-plugins/hermes`.
 *
 * A link that leads into that folder is `managed` (re-running `prepare` updates it); a link to any other folder is `dev`;
 * a folder copied there by hand is `copy`. The home is `$HERMES_HOME`, else `~/.hermes`. `config.yaml` is read with
 * `yaml.ts`' line reader: a file it cannot read says nothing about whether the plugin is turned on.
 */

import { readlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { expandTilde } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { LEGACY_NAME, PLUGIN_NAME, isLink, present, readPluginYaml, readText } from '../files.ts';
import { yamlList } from '../yaml.ts';
import { isManaged, pluginAt, prepareSteps, preparedFolder, runStep } from './shared.ts';

const MANIFEST = 'plugin.yaml';

const hermesHome = (ctx: AgentsContext): string => (ctx.env.HERMES_HOME?.trim() ? expandTilde(ctx, ctx.env.HERMES_HOME.trim()) : join(ctx.userHome, '.hermes'));
const linkOf = (ctx: AgentsContext, name: string): string => join(hermesHome(ctx), 'plugins', name);

/** `plugins.enabled` and `plugins.disabled` of `config.yaml`, or `null` when it cannot be read. */
function pluginLists(ctx: AgentsContext): { enabled: string[]; disabled: string[] } | null {
  const content = readText(join(hermesHome(ctx), 'config.yaml'));
  if (content === null) return null;
  const enabled = yamlList(content, 'plugins', 'enabled');
  const disabled = yamlList(content, 'plugins', 'disabled');
  return enabled && disabled ? { enabled, disabled } : null;
}

/** The plugin Hermes loads as `name` (a link, or a folder), or `null`. */
function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const link = linkOf(ctx, name);
  if (!present(link)) return null;
  const linked = isLink(link);
  let folder = link;
  if (linked) {
    try {
      folder = resolve(dirname(link), readlinkSync(link));
    } catch {
      return { version: null, path: null, source: 'unknown', problem: { code: 'broken-manifest-unreadable', args: { path: link } } };
    }
  }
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

export const hermes: AgentDriver = {
  id: 'hermes',
  title: 'Hermes Agent',
  method: 'guide',
  program: 'hermes',
  configDir: hermesHome,
  wrapper: 'hermes',
  prepare: { manifest: MANIFEST, read: (dir) => readPluginYaml(dir, MANIFEST) },
  detect,
  guide: (ctx, status) => {
    const { state, source, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const prepared = preparedFolder(ctx, hermes)!;
    const link = linkOf(ctx, PLUGIN_NAME);
    const win = ctx.platform === 'win32';
    const linked = (state === 'current' || state === 'outdated' || state === 'newer') && source === 'managed';
    const steps = prepareSteps(hermes.id, prepared);
    if (!linked) steps.push(runStep(win ? ['mklink', '/J', link, prepared.path] : ['ln', '-sfn', prepared.path, link], ctx.platform, prepared.path));
    const disabled = status.notes.some((note) => note.code === 'disabled');
    if (!linked || disabled) {
      steps.push(runStep(['hermes', 'plugins', 'enable', PLUGIN_NAME], ctx.platform));
      steps.push(runStep(['hermes', 'config', 'set', `plugins.entries.${PLUGIN_NAME}.allow_gateway_injection`, 'true'], ctx.platform));
    }
    steps.push(runStep(['node', join(link, 'skills', PLUGIN_NAME, 'scripts', 'open-artifacts.mjs'), 'skill', 'install', '--command', PLUGIN_NAME, '--dir', join(hermesHome(ctx), 'skills'), '--harness', 'hermes'], ctx.platform));
    if (status.plugin.legacy || state === 'legacy') {
      steps.push(runStep(['hermes', 'plugins', 'disable', LEGACY_NAME], ctx.platform));
      steps.push(runStep(win ? ['rmdir', linkOf(ctx, LEGACY_NAME)] : ['rm', linkOf(ctx, LEGACY_NAME)], ctx.platform));
      steps.push(runStep(win ? ['rmdir', '/S', join(hermesHome(ctx), 'skills', LEGACY_NAME)] : ['rm', '-r', join(hermesHome(ctx), 'skills', LEGACY_NAME)], ctx.platform));
    }
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
