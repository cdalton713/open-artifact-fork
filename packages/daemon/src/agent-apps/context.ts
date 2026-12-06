/**
 * Everything the `agents` engine reads from or does to the computer, in one object, so tests give their own: the
 * person's home folder, the environment, the platform, the Open Artifacts home, the runtime folder plugins are
 * assembled from, where apps and command lines are looked for, how a program is run and a folder copied, the daemon,
 * the harness profiles and the clock.
 *
 * Test-only variables, read by {@link defaultContext} (a Desktop or e2e run on a throwaway HOME):
 *   OPEN_ARTIFACTS_AGENTS_APP_DIRS      the folders `.app` bundles are looked for in (path list; empty: none), instead of
 *                                       /Applications and ~/Applications
 *   OPEN_ARTIFACTS_AGENTS_BIN_DIRS      the system folders command lines are looked for in (path list; empty: none),
 *                                       instead of /opt/homebrew/bin and /usr/local/bin
 *   OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL   `off`: the login shell's PATH is not read
 *   OPEN_ARTIFACTS_AGENTS_RUNTIME       the runtime folder (a built skill folder) plugins are assembled from
 */

import { spawn, spawnSync } from 'node:child_process';
import { cp, rm } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopDaemon } from '@openartifactsai/harness-kit';
import pkg from '../../package.json' with { type: 'json' };
import { ensureDaemon, ownRuntime } from '../client.ts';
import { harnessProfile, listProfiles } from '../harness-profiles.ts';
import { openArtifactsHome } from '../paths.ts';
import { isAlive } from './daemon-use.ts';
import { isBatchFile, shimCommand } from './shims.ts';

/** What a program printed and how it ended (`code` null: it could not start, or was stopped at its timeout). */
export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why it did not run to an end, when it did not. */
  error?: string;
}

/** Runs a program (absolute path, no shell, stdin closed; on Windows an npm `.cmd` shim as what it runs). */
export type Exec = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number; cwd?: string }) => Promise<ExecResult>;

/** The daemon, as far as the engine needs it. */
export interface DaemonControl {
  /** `daemon.json` of the home, when its process is alive (file reads only). */
  state(): { pid: number; version: string; startedAt: string } | null;
  /** Stops the running daemon and waits for it to exit. */
  stop(): Promise<void>;
  /** Starts the daemon (the newest compatible runtime). */
  ensure(): Promise<void>;
  /** The command line the daemon's process runs (`ps`), when it can be read; actions only. */
  commandLine(pid: number): Promise<string | null>;
}

/** A harness profile as the engine reads it. */
export interface AgentProfile {
  name: string;
  title: string;
  skillsDir?: string;
}

/** See the file's comment. */
export interface AgentsContext {
  /** The person's home folder (`~`). */
  userHome: string;
  /** The Open Artifacts home (`paths.ts`). */
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** The skill folder plugins are assembled from (it holds `vendor/agent-plugins/`), or `null` when none is found. */
  runtimeDir: string | null;
  /** The plugin version carried here. */
  version: string;
  /** Folders `.app` bundles are looked for in (macOS). */
  appDirs: string[];
  /** System folders command lines are looked for in, after PATH and the login shell's PATH. */
  binDirs: string[];
  /** The login shell's PATH (read at most once), or `null`. */
  loginPath: () => string | null;
  exists: (path: string) => boolean;
  exec: Exec;
  /** Copies a folder (or a file) to `to`, which must not exist. */
  copyTree: (from: string, to: string) => Promise<void>;
  daemon: DaemonControl;
  profiles: () => AgentProfile[];
  now: () => Date;
}

/** How long a login shell may take to print its PATH, ms. */
const LOGIN_SHELL_TIMEOUT_MS = 3000;
const START = '__OPEN_ARTIFACTS_PATH_START__';
const END = '__OPEN_ARTIFACTS_PATH_END__';

let loginPathCache: { value: string | null } | null = null;

/**
 * The PATH a login shell sets (`$SHELL -ilc`, between markers, so whatever the rc files print is left out), read at
 * most once per process; `null` on Windows, when it fails, or when it takes more than 3 s.
 */
export function readLoginPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (loginPathCache) return loginPathCache.value;
  let value: string | null = null;
  if (platform !== 'win32' && env.OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL !== 'off') {
    const shell = env.SHELL && isAbsolute(env.SHELL) ? env.SHELL : '/bin/sh';
    try {
      const run = spawnSync(shell, ['-ilc', `printf '%s' "${START}$PATH${END}"`], {
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: LOGIN_SHELL_TIMEOUT_MS,
        encoding: 'utf8',
        env,
        shell: false,
      });
      const out = String(run.stdout ?? '');
      const at = out.lastIndexOf(START);
      const to = out.lastIndexOf(END);
      if (at >= 0 && to > at) value = out.slice(at + START.length, to) || null;
    } catch {
      value = null;
    }
  }
  loginPathCache = { value };
  return value;
}

/** Spawns `file` with `args` (no shell, stdin closed), and kills it at its timeout. */
const spawnExec: Exec = (file, args, { env, timeoutMs, cwd }) =>
  new Promise((done) => {
    let stdout = '';
    let stderr = '';
    let finished = false;
    const end = (result: ExecResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...args], { env, cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      return done({ code: null, stdout: '', stderr: '', error: (error as Error).message });
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      end({ code: null, stdout, stderr, error: `stopped after ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => void (stdout += chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => void (stderr += chunk.toString('utf8')));
    child.on('error', (error) => end({ code: null, stdout, stderr, error: error.message }));
    child.on('close', (code) => end({ code, stdout, stderr }));
  });

/**
 * Spawns `file` with `args` (no shell, stdin closed), and kills it at its timeout. On Windows a `.cmd` (npm's command
 * shim) is not spawned itself: what it runs is, the Node.js script or `.exe` read from it (`shims.ts`).
 */
export const defaultExec: Exec = (file, args, options) => {
  if (process.platform !== 'win32' || !isBatchFile(file)) return spawnExec(file, args, options);
  const command = shimCommand(file, args, options.env);
  if ('error' in command) return Promise.resolve({ code: null, stdout: '', stderr: '', error: command.error });
  return spawnExec(command.file, command.args, options);
};

/**
 * A folder copy: on macOS `/bin/cp -cR` (an APFS clone, which takes almost no space; Node's own copy flags do not clone
 * there), else, or when that fails (another volume, not APFS), Node's recursive copy. Links are copied as links.
 */
export function folderCopier(platform: NodeJS.Platform, exec: Exec = defaultExec): (from: string, to: string) => Promise<void> {
  return async (from, to) => {
    if (platform === 'darwin' && existsSync('/bin/cp')) {
      const run = await exec('/bin/cp', ['-cR', from, to], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 120_000 });
      if (run.code === 0) return;
      await rm(to, { recursive: true, force: true });
    }
    await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  };
}

/**
 * The skill folder this engine assembles plugins from: `$OPEN_ARTIFACTS_AGENTS_RUNTIME`, else the runtime folder of the
 * running build (the skill folder whose `vendor/open-artifacts.mjs` this is), else, from a source checkout, its
 * `skills/open-artifacts/`.
 */
export function runtimeFolder(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.OPEN_ARTIFACTS_AGENTS_RUNTIME) return resolve(env.OPEN_ARTIFACTS_AGENTS_RUNTIME);
  const own = ownRuntime();
  if (own.dir) return own.dir;
  const here = fileURLToPath(import.meta.url);
  if (here.endsWith('.ts')) {
    const checkout = resolve(dirname(here), '..', '..', '..', '..', 'skills', 'open-artifacts');
    if (existsSync(join(checkout, 'scripts', 'open-artifacts.mjs'))) return checkout;
  }
  return null;
}

/** The version a runtime folder carries (`vendor/runtime.json`), else this build's. */
export function runtimeVersion(dir: string | null): string {
  if (dir) {
    try {
      const version = (JSON.parse(readFileSync(join(dir, 'vendor', 'runtime.json'), 'utf8')) as { version?: unknown }).version;
      if (typeof version === 'string' && version) return version;
    } catch {
      // no runtime.json: this build's version
    }
  }
  return (pkg as { version?: string }).version ?? '0.0.0';
}

const pathList = (value: string): string[] => value.split(delimiter).filter(Boolean);

/** The daemon of a home, read from its files (`daemon.json`, and whether its process is alive). */
function daemonState(home: string): ReturnType<DaemonControl['state']> {
  try {
    const state = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as { pid?: unknown; version?: unknown; startedAt?: unknown };
    if (typeof state.pid !== 'number' || !isAlive(state.pid)) return null;
    return { pid: state.pid, version: typeof state.version === 'string' ? state.version : '', startedAt: typeof state.startedAt === 'string' ? state.startedAt : '' };
  } catch {
    return null;
  }
}

/** This computer, as the engine sees it (each part can be replaced). */
export function defaultContext(overrides: Partial<AgentsContext> = {}): AgentsContext {
  const env = overrides.env ?? process.env;
  const platform = overrides.platform ?? process.platform;
  const userHome = overrides.userHome ?? homedir();
  const home = overrides.home ?? openArtifactsHome();
  const exec = overrides.exec ?? defaultExec;
  const runtimeDir = overrides.runtimeDir !== undefined ? overrides.runtimeDir : runtimeFolder(env);
  const appDirs =
    env.OPEN_ARTIFACTS_AGENTS_APP_DIRS !== undefined ? pathList(env.OPEN_ARTIFACTS_AGENTS_APP_DIRS) : platform === 'darwin' ? ['/Applications', join(userHome, 'Applications')] : [];
  const binDirs =
    env.OPEN_ARTIFACTS_AGENTS_BIN_DIRS !== undefined ? pathList(env.OPEN_ARTIFACTS_AGENTS_BIN_DIRS) : platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin'];
  return {
    userHome,
    home,
    env,
    platform,
    runtimeDir,
    version: runtimeVersion(runtimeDir),
    appDirs,
    binDirs,
    loginPath: () => readLoginPath(env, platform),
    exists: existsSync,
    exec,
    copyTree: folderCopier(platform, exec),
    daemon: {
      state: () => daemonState(home),
      stop: async () => void (await stopDaemon({ home })),
      ensure: async () => void (await ensureDaemon()),
      commandLine: async (pid) => {
        if (platform === 'win32') return null;
        const run = await exec('/bin/ps', ['-o', 'args=', '-p', String(pid)], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 5000 });
        return run.code === 0 ? run.stdout.trim() || null : null;
      },
    },
    profiles: () =>
      listProfiles().map(({ name, title }) => {
        const skillsDir = harnessProfile(name).skillsDir;
        return { name, title, ...(typeof skillsDir === 'string' && skillsDir ? { skillsDir } : {}) };
      }),
    now: () => new Date(),
    ...overrides,
  };
}

/** `~` and `~/…` against the context's home folder. */
export function expandTilde(ctx: Pick<AgentsContext, 'userHome'>, path: string): string {
  if (path === '~') return ctx.userHome;
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(ctx.userHome, path.slice(2));
  return path;
}

/** Whether `path` is a folder. */
export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
