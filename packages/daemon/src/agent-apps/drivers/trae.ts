/**
 * Trae (`Trae.app`, ByteDance's AI IDE, the international edition): loads the plugins in its data folder,
 * `~/.trae/plugins/<marketplace>/<plugin>/<version>/`, each with `.trae-plugin/plugin.json`. The marketplace `local`
 * is one it takes without an entry anywhere, and turned on. It looks when a window opens, and keeps no registry to
 * write: `installed-plugins.json` is what it found.
 *
 * The folder of the version can have any name, but has to be there (a plugin right in `<plugin>/` is not loaded), and of
 * several the one whose manifest says the newest version wins. So the plugin always goes in `current/`: its path stays
 * the same from version to version, and an older copy beside it is a note (`trae-other-copy`), as is Open Artifacts in
 * another marketplace's folder. The folders an install builds and sets aside go in the data folder (`aside`), since
 * Trae would load them there.
 *
 * Trae's plugins carry no hooks (it drops the field), and its hooks for every project are in `~/.trae/hooks.json`. An
 * install adds three there (`SessionStart`, `UserPromptSubmit`, `Stop`), in Claude Code's format, and an uninstall takes
 * them out; whatever else is in the file stays. A file that is not what Trae reads is never written
 * (`trae_hooks_unreadable`).
 *
 * The China edition (`Trae CN.app`, `~/.trae-cn`) is not looked for.
 */

import { isDeepStrictEqual } from 'node:util';
import { readdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentAction, AgentGuide } from '../contract.ts';
import type { AgentsContext } from '../context.ts';
import type { AgentDriver, Detection } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { PLUGIN_NAME, PLUGIN_SKILL, isLink, present, readJsonFile, readText, record, replaceFile, text, type FolderSwap } from '../files.ts';
import { copyDriver } from './copy.ts';

const MANIFEST = join('.trae-plugin', 'plugin.json');
/** The marketplace folder Trae takes plugins from with no marketplace registered. */
const LOCAL = 'local';
/** The hook events the plugin installs, and what each entry holds besides its command. */
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'] as const;
const HOOK_TIMEOUT_S = 30;
/** How many times in a row a `Stop` may have the agent go on (Trae's own field, for `Stop` only). */
const STOP_LOOPS = 10;

/** Trae's data folder (Windows and Linux too). */
export const traeDataDir = (ctx: AgentsContext): string => join(ctx.userHome, '.trae');
const pluginsOf = (ctx: AgentsContext): string => join(traeDataDir(ctx), 'plugins');
/** Trae's hooks for every project. */
export const traeHooksFile = (ctx: AgentsContext): string => join(traeDataDir(ctx), 'hooks.json');

/** The folders in `dir` (`[]`: none, or not readable). */
function foldersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

/** The other plugin folders Trae would load as Open Artifacts: another version beside ours, or in another marketplace. */
function otherCopies(ctx: AgentsContext, ours: string): string[] {
  return foldersIn(pluginsOf(ctx))
    .flatMap(foldersIn)
    .flatMap(foldersIn)
    .filter((dir) => dir !== ours && text(record(readJsonFile(join(dir, MANIFEST)))?.name) === PLUGIN_NAME);
}

// ---- its hooks file

type Hooks = Record<string, Array<Record<string, unknown>>>;

/** The command of one of our hooks, with the plugin's own launcher (its path does not change with the version). */
const commandOf = (ctx: AgentsContext, target: string, event: string): string => {
  const script = join(target, PLUGIN_SKILL, 'scripts', 'open-artifacts.mjs');
  // Always quoted: Trae runs it in a shell (PowerShell on Windows).
  const quoted = ctx.platform === 'win32' ? `"${script}"` : `"${script.replace(/(["$`\\])/g, '\\$1')}"`;
  return `node ${quoted} hook ${event} --harness trae`;
};

/** The entry an install adds for `event`. */
const entryOf = (ctx: AgentsContext, target: string, event: string): Record<string, unknown> => ({
  ...(event === 'Stop' ? { loop_limit: STOP_LOOPS } : {}),
  hooks: [{ type: 'command', command: commandOf(ctx, target, event), timeout: HOOK_TIMEOUT_S }],
});

/** Whether a hook of the file is one of ours: Open Artifacts' launcher, run for Trae. */
function isOurs(hook: unknown): boolean {
  const command = text(record(hook)?.command);
  return !!command && /open-artifacts\.mjs["']?\s+hook\s/.test(command) && /--harness[ =]trae\b/.test(command);
}

/** The hooks file as Trae reads it: `null` when there is none, an error when it is something else. */
function readHooks(file: string): { value: Record<string, unknown>; hooks: Hooks } | null {
  if (!present(file)) return null;
  const unreadable = (): AgentsError => new AgentsError('trae_hooks_unreadable', { path: file });
  const source = readText(file);
  if (source === null) throw unreadable();
  if (!source.trim()) return null;
  let value: Record<string, unknown> | null;
  try {
    value = record(JSON.parse(source));
  } catch {
    throw unreadable();
  }
  const hooks = value && value.hooks !== undefined ? record(value.hooks) : {};
  if (!value || !hooks || !Object.values(hooks).every((groups) => Array.isArray(groups) && groups.every((group) => record(group)))) throw unreadable();
  return { value, hooks: hooks as Hooks };
}

/** `hooks` without ours: what a person added to the same group or event stays. */
function withoutOurs(hooks: Hooks): Hooks {
  const left: Hooks = {};
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = groups.flatMap((group) => {
      if (!Array.isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      const others = group.hooks.filter((hook) => !isOurs(hook));
      return others.length ? [{ ...group, hooks: others }] : [];
    });
    // An event that only had ours goes with them; an empty one that was there stays.
    if (kept.length || !groups.length) left[event] = kept;
  }
  return left;
}

const ourGroups = (hooks: Hooks, event: string): Array<Record<string, unknown>> => (hooks[event] ?? []).filter((group) => Array.isArray(group.hooks) && group.hooks.some(isOurs));

/** Whether the file runs our hook on every event, with the launcher at `target`. */
function hasHooks(ctx: AgentsContext, target: string, hooks: Hooks): boolean {
  return EVENTS.every((event) => ourGroups(hooks, event).some((group) => (group.hooks as unknown[]).some((hook) => record(hook)?.command === commandOf(ctx, target, event))));
}

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Adds our hooks to the file (nothing is written when they are there, each once, as they should be). */
function addHooks(ctx: AgentsContext, target: string): FolderSwap | undefined {
  const file = traeHooksFile(ctx);
  const read = readHooks(file);
  const hooks = read?.hooks ?? {};
  const next = withoutOurs(hooks);
  for (const event of EVENTS) next[event] = [...(next[event] ?? []), entryOf(ctx, target, event)];
  const same = Object.keys(next).length === Object.keys(hooks).length && Object.keys(next).every((event) => isDeepStrictEqual(ourGroups(hooks, event), ourGroups(next, event)));
  if (read && same) return undefined;
  return replaceFile(file, jsonText({ version: 1, ...read?.value, hooks: next }));
}

/** Takes our hooks out of the file; a file left with nothing but its version goes too. */
function removeHooks(ctx: AgentsContext): FolderSwap | undefined {
  const file = traeHooksFile(ctx);
  const read = readHooks(file);
  if (!read || !Object.keys(read.hooks).some((event) => ourGroups(read.hooks, event).length)) return undefined;
  const hooks = withoutOurs(read.hooks);
  const swap = replaceFile(file, jsonText({ ...read.value, hooks }));
  if (Object.keys(hooks).length || Object.keys(read.value).some((key) => key !== 'version' && key !== 'hooks')) return swap;
  return {
    ...swap,
    commit() {
      swap.commit();
      // A link (to a dotfiles folder) is the person's: it stays, with what it points to.
      if (!isLink(file)) rmSync(file, { force: true });
    },
  };
}

const copied = copyDriver({
  id: 'trae',
  title: 'Trae',
  bundles: ['Trae.app'],
  configDir: traeDataDir,
  plugins: (ctx) => join(pluginsOf(ctx), LOCAL),
  inside: 'current',
  wrapper: 'trae',
  manifest: MANIFEST,
  aside: traeDataDir,
  next: ['trae-new-window'],
});

/** Reads the hooks file before anything changes, so that a file Trae cannot read stops the action first. */
function prepareRegistration(ctx: AgentsContext, action: AgentAction): () => Promise<FolderSwap | void> {
  const target = copied.copy!.target(ctx);
  readHooks(traeHooksFile(ctx));
  if (action !== 'uninstall') return async () => addHooks(ctx, target);
  return async () => {
    const swap = removeHooks(ctx);
    return {
      target,
      commit() {
        swap?.commit();
        try {
          // `open-artifacts/`, which held only `current/`.
          rmdirSync(dirname(target));
        } catch {
          // another version is in it
        }
      },
      rollback: () => swap?.rollback(),
    };
  };
}

export const trae: AgentDriver = {
  ...copied,
  copy: { ...copied.copy!, prepareRegistration, registrationStep: { install: 'step-trae-hooks', uninstall: 'step-trae-hooks-remove' } },
  detect(ctx): Detection {
    const detection = copied.detect(ctx);
    const target = copied.copy!.target(ctx);
    for (const path of otherCopies(ctx, target)) detection.notes.push({ code: 'trae-other-copy', args: { path } });
    if (detection.current && !detection.current.foreign) {
      const path = traeHooksFile(ctx);
      let there = false;
      try {
        there = hasHooks(ctx, target, readHooks(path)?.hooks ?? {});
      } catch {
        // not readable: they do not run
      }
      if (!there) detection.notes.push({ code: 'trae-hooks-missing', args: { path } });
    }
    return detection;
  },
  guide: (ctx, status): AgentGuide['steps'] => [
    ...copied.guide(ctx, status),
    { code: 'guide-trae-hooks', args: { path: traeHooksFile(ctx) }, path: traeHooksFile(ctx) },
    { code: 'trae-new-window' },
  ],
};
