/**
 * A person's computer for tests of the command line: folders of its own (home, types, installed types, the Open
 * Artifacts folder, a working folder), a daemon in this process and the in-process `open-artifacts` command line run
 * there. Several may be made, and what is on one stays while it is off, but only one is on at a time: a daemon finds its
 * folders by this process's environment.
 */

import { tempDir } from './helpers.ts';
import { runTestCli, type CliRunResult } from './cli-helper.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startDaemon, type Daemon } from '../src/daemon.ts';

export interface Computer {
  /** The folder all the others are in. */
  root: string;
  home: string;
  /** The person's own types. */
  types: string;
  installed: string;
  /** The Open Artifacts folder. */
  workspace: string;
  cwd: string;
  env: Record<string, string>;
  /** Its daemon while it is on. */
  daemon: Daemon | null;
}

/** A computer, off. `env` adds variables, the daemon's as well as the command line's. */
export function newComputer(env: Record<string, string> = {}): Computer {
  const root = tempDir('open-artifacts-computer-');
  const c: Computer = {
    root,
    home: path.join(root, 'home'),
    types: path.join(root, 'user-types'),
    installed: path.join(root, 'installed-types'),
    workspace: path.join(root, 'home-workspace'),
    cwd: path.join(root, 'cwd'),
    env: {},
    daemon: null,
  };
  for (const dir of [c.home, c.types, c.installed, c.workspace, c.cwd, path.join(root, 'shell')]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(c.home, 'settings.json'), JSON.stringify({ homeWorkspace: c.workspace }));
  c.env = {
    OPEN_ARTIFACTS_HOME: c.home,
    OPEN_ARTIFACTS_USER_TYPES: c.types,
    OPEN_ARTIFACTS_INSTALLED_TYPES: c.installed,
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
    ...env,
  };
  return c;
}

/** The computer that is on, and what its variables were before. */
let on: Computer | null = null;
let before: Record<string, string | undefined> = {};

/** Turns `c` on (its daemon started), and the one that was on before off. */
export async function turnOn(c: Computer): Promise<Computer> {
  if (on === c) return c;
  if (on) await turnOff(on);
  before = Object.fromEntries(Object.keys(c.env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, c.env);
  const shellDir = path.join(c.root, 'shell');
  c.daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
  on = c;
  return c;
}

export async function turnOff(c: Computer | undefined): Promise<void> {
  if (!c?.daemon) return;
  c.daemon.close();
  await c.daemon.drained();
  c.daemon = null;
  on = null;
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** `open-artifacts …` in `c`'s working folder, as the person's terminal: its exit code, output and errors. */
export const cli = (c: Computer, args: string[], env: Record<string, string> = {}): Promise<CliRunResult> => runTestCli(args, { cwd: c.cwd, env: { ...c.env, ...env } });

/** The JSON a run printed, once it ended well. */
export function json(run: CliRunResult): any {
  assert.equal(run.code, 0, run.stderr || run.stdout);
  return JSON.parse(run.stdout);
}

/** The type `id` as `types list` shows it. */
export const listedType = async (c: Computer, id: string): Promise<Record<string, any>> => json(await cli(c, ['types', 'list'])).find((t: { id: string }) => t.id === id);

/** What a call of the `Artifact` tool answers a session on `c`. */
export async function artifactCall(c: Computer, args: Record<string, unknown>): Promise<Record<string, any>> {
  const out = (await c.daemon!.tools.call('Artifact', args, { harness: 'dsh', session: 'cli-computer', workspace: c.workspace })) as Record<string, any>;
  assert.equal(out.error, undefined, JSON.stringify(out.error));
  return out;
}
