/**
 * Nudges: waking an agent session that is idle, for harnesses whose hooks hand over the inbox only when a turn runs.
 * A wake that went to such a session's inbox starts a turn there with a short message; the harness's hook then gives
 * the agent the waiting messages themselves.
 *
 * How a harness is nudged is its profile's `nudge` ({@link HarnessNudge}): a program and its arguments, run without a
 * shell, with `${session}` and `${text}` filled in. It is read only from a profile file on disk that ships with the
 * daemon or is the person's own (`nudgeOf` in `harness-profiles.ts`), never from what an adapter reports: whoever can
 * put a file there can run commands on this computer anyway. The shipped ones:
 *
 * - `antigravity`: `agentapi send-message <conversationId> <text>`, the Antigravity app's own command line, pointed at
 *   the running app by its hub file (`~/.gemini/antigravity/daemon/hub_<port>.json`, `envFile`).
 * - `codex`: `codex queue --thread <threadId> --message <text>`, Codex's own queue of messages for a thread
 *   (`~/.codex/queue_1.sqlite`); the desktop app runs a queued message as soon as the thread is idle.
 */

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { HarnessNudge, SessionRef } from '@openartifactsai/protocol';
import { withLegacyEnv } from '@openartifactsai/harness-kit/legacy';
import { nudgeOf } from './harness-profiles.ts';

/** How long a nudge command may run, ms. */
const NUDGE_TIMEOUT_MS = 15_000;

/** Runs a command; resolves with its error, if any. */
export type NudgeRun = (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<Error | null>;

/** Options of {@link nudgeSession}. */
export interface NudgeOptions {
  /** The home folder `~/` stands for (default: {@link appHome}). */
  home?: string;
  /** Whether a process is alive (default: `process.kill(pid, 0)`). */
  alive?: (pid: number) => boolean;
  run?: NudgeRun;
  log?: (line: string) => void;
  /** The nudge of a harness (default: its profile's, {@link nudgeOf}). */
  nudgeOf?: (harness: string) => HarnessNudge | null;
  /** The message the turn starts with (default: {@link nudgeText}). */
  text?: string;
}

const defaultRun: NudgeRun = (command, args, env) =>
  new Promise((done) => {
    execFile(command, args, { env, timeout: NUDGE_TIMEOUT_MS, windowsHide: true, shell: false }, (error, stdout, stderr) => {
      if (!error) return done(null);
      // Commands like Antigravity's `agentapi` write structured errors to stdout while stderr is empty.
      const detail = String(stderr || stdout || '').trim();
      if (detail && !error.message.includes(detail.slice(0, 80))) {
        error.message = `${error.message} (${detail.replace(/\s+/g, ' ').slice(0, 300)})`;
      }
      done(error);
    });
  });

const defaultAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // EPERM means the PID belongs to another user (e.g. a recycled system PID), never this user's own app.
    return false;
  }
};

/**
 * The home folder `~/` stands for in a profile's `nudge` and `start`, where agent apps keep their programs and the
 * files they write while they run: `$OPEN_ARTIFACTS_APP_HOME`, else the person's. Tests set the variable, so a daemon
 * under test never finds, wakes or starts a session of an app that runs on the computer the tests run on.
 */
export function appHome(): string {
  return process.env.OPEN_ARTIFACTS_APP_HOME || homedir();
}

/** `~/…` in the home folder. */
function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? join(home, path.slice(2)) : path;
}

/** `${env:NAME}` filled in from the daemon's environment; `null` when a variable it names is unset. */
export function fillEnv(text: string): string | null {
  let missing = false;
  const filled = text.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const value = process.env[name];
    if (!value) missing = true;
    return value ?? '';
  });
  return missing ? null : filled;
}

export const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** A Windows batch file: Node refuses to run one without a shell (CVE-2024-27980), and a nudge never adds a shell. */
const isBatch = (path: string): boolean => /\.(cmd|bat)$/i.test(path);

/**
 * A program on `PATH`. On Windows an `.exe` is looked for first, through every folder; a `.cmd` or `.bat` is only
 * reported (`batch`), never run: Node runs those only through a shell, and the session id and message must not pass
 * through one.
 */
export function onPath(name: string, platform: NodeJS.Platform = process.platform, path: string = process.env.PATH ?? ''): { found: string } | { batch: string } | null {
  const dirs = path.split(delimiter).filter(Boolean);
  const at = (dir: string, file: string): string => join(dir, file);
  if (platform !== 'win32') {
    for (const dir of dirs) if (isFile(at(dir, name))) return { found: at(dir, name) };
    return null;
  }
  const exe = /\.exe$/i.test(name) ? [name] : isBatch(name) ? [] : [`${name}.exe`];
  for (const file of exe) for (const dir of dirs) if (isFile(at(dir, file))) return { found: at(dir, file) };
  for (const file of isBatch(name) ? [name] : [`${name}.cmd`, `${name}.bat`]) for (const dir of dirs) if (isFile(at(dir, file))) return { batch: at(dir, file) };
  return null;
}

/**
 * The program a nudge runs, with the arguments that go before its own: the first of `command` that is found. A
 * `${env:NAME}` one is taken as it is; a path must exist; a bare name is looked up on `PATH`.
 */
export function nudgeProgram(
  command: HarnessNudge['command'],
  home: string,
  options: { log?: (line: string) => void; platform?: NodeJS.Platform; path?: string } = {},
): { command: string; args: string[] } | null {
  const platform = options.platform ?? process.platform;
  const skipBatch = (path: string): void => options.log?.(`nudge: ${path} is a .cmd/.bat script, which Node runs only through a shell; not run (no .exe found)`);
  const candidates = typeof command === 'string' ? [command] : Array.isArray(command) ? command : [];
  for (const candidate of candidates) {
    const [program, ...before] = typeof candidate === 'string' ? [candidate] : Array.isArray(candidate) ? candidate : [];
    if (typeof program !== 'string' || !program || !before.every((arg) => typeof arg === 'string')) continue;
    const named = /\$\{env:/.test(program);
    const filled = fillEnv(program);
    if (!filled) continue;
    if (named) {
      if (platform === 'win32' && isBatch(filled)) {
        skipBatch(filled);
        continue;
      }
      return { command: filled, args: before };
    }
    const path = expandHome(filled, home);
    if (isAbsolute(path) || path.includes('/') || path.includes('\\')) {
      if (platform === 'win32' && isBatch(path)) {
        if (existsSync(path)) skipBatch(path);
        continue;
      }
      if (existsSync(path)) return { command: path, args: before };
      continue;
    }
    const found = onPath(path, platform, options.path);
    if (found && 'found' in found) return { command: found.found, args: before };
    if (found) skipBatch(found.batch);
  }
  return null;
}

/**
 * All live `envFile` entries (see {@link HarnessNudge.envFile}) that have every field in `needs`, ordered newest
 * first by modification time so a stale file with a recycled PID never shadows the running app's hub file.
 */
export function liveEnvFiles(
  spec: NonNullable<HarnessNudge['envFile']>,
  needs: readonly string[],
  home: string,
  alive: (pid: number) => boolean = defaultAlive,
): Record<string, unknown>[] {
  let pattern: RegExp;
  try {
    pattern = new RegExp(spec.pattern);
  } catch {
    return [];
  }
  const dir = expandHome(spec.dir, home);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => pattern.test(name));
  } catch {
    return [];
  }
  const ordered = names
    .map((name) => {
      try {
        return { name, mtimeMs: statSync(join(dir, name)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { name: string; mtimeMs: number } => entry !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  const out: Record<string, unknown>[] = [];
  for (const { name } of ordered) {
    try {
      const fields = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;
      if (!fields || typeof fields !== 'object' || needs.some((field) => fields[field] === undefined || fields[field] === null || fields[field] === '')) continue;
      const pid = spec.pid ? Number(fields[spec.pid]) : 0;
      if (pid && !alive(pid)) continue;
      out.push(fields);
    } catch {
      // a file being written: skip it
    }
  }
  return out;
}

/**
 * The fields of the newest live `envFile` (see {@link HarnessNudge.envFile}) that has every field in `needs`, or
 * `null` when there is none (the harness's app is not running).
 */
export function liveEnvFile(
  spec: NonNullable<HarnessNudge['envFile']>,
  needs: readonly string[],
  home: string,
  alive: (pid: number) => boolean = defaultAlive,
): Record<string, unknown> | null {
  return liveEnvFiles(spec, needs, home, alive)[0] ?? null;
}

/**
 * Candidate environments for a profile's command, newest live `envFile` first, so an async caller can fall through
 * past a stale file whose PID was recycled by an unrelated process.
 */
export function commandEnvs(
  spec: Pick<HarnessNudge, 'env' | 'envFile'>,
  home: string,
  alive: (pid: number) => boolean = defaultAlive,
): { envs: NodeJS.ProcessEnv[] } | { missing: string } {
  // Our variables under their names from before 0.23 too: the app may run an older plugin or hook of ours.
  const base: NodeJS.ProcessEnv = withLegacyEnv(process.env);
  if (!spec.env) return { envs: [base] };
  const needs = [...new Set(Object.values(spec.env).flatMap((value) => [...String(value).matchAll(/\$\{file\.([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!)))];
  const candidates = spec.envFile ? liveEnvFiles(spec.envFile, needs, home, alive) : needs.length ? [] : [{}];
  if (!candidates.length) return { missing: `the app is not running (no live ${spec.envFile?.dir ?? 'file'})` };
  const envs: NodeJS.ProcessEnv[] = [];
  for (const file of candidates) {
    const env: NodeJS.ProcessEnv = { ...base };
    for (const [name, template] of Object.entries(spec.env)) {
      const value = fillEnv(String(template).replace(/\$\{file\.([A-Za-z0-9_]+)\}/g, (_, field: string) => String(file[field] ?? '')));
      if (value === null) return { missing: `${name} names a variable that is not set` };
      env[name] = value;
    }
    envs.push(env);
  }
  return { envs };
}

/**
 * The environment a profile's command runs in: the daemon's, with `spec.env` filled in from the live `spec.envFile`
 * and the daemon's own variables. `missing`: why it cannot run (the app is not running, or a variable is not set).
 */
export function commandEnv(
  spec: Pick<HarnessNudge, 'env' | 'envFile'>,
  home: string,
  alive: (pid: number) => boolean = defaultAlive,
): { env: NodeJS.ProcessEnv } | { missing: string } {
  const made = commandEnvs(spec, home, alive);
  return 'missing' in made ? made : { env: made.envs[0]! };
}

/** Fills `${session}` and `${text}` into one argument, in one pass (what is filled in is never read again). */
export function fillArg(arg: string, values: { session: string; text: string }): string {
  return arg.replace(/\$\{(session|text)\}/g, (_, name: 'session' | 'text') => values[name]);
}

/** The message a nudge starts the turn with; the hook, or the next tool call, adds the waiting messages themselves. */
export function nudgeText(artifact: string): string {
  return `Open Artifacts: the person sent comments or requests from ${artifact}. They come with this message or your next Open Artifacts tool call; handle them (ArtifactComments {action: "read", url: "${artifact}"} shows them too).`;
}

/** A session id a nudge passes on: no control characters, and never one an argument parser could take for an option. */
const SAFE_SESSION = /^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]{0,255}$/;

/** Whether `session` is an id a nudge can pass to a command. */
export const nudgeableSession = (session: string | null | undefined): session is string => !!session && SAFE_SESSION.test(session);

/**
 * Whether a session of `harness` can be nudged now: its profile has a nudge, the program is found and (with an
 * `envFile` that `env` reads) its app runs. It says nothing of any one session: the command may still fail for it.
 */
export function nudgeReady(harness: string, options: NudgeOptions = {}): boolean {
  const nudge = (options.nudgeOf ?? nudgeOf)(harness);
  if (!nudge) return false;
  const home = options.home ?? appHome();
  return !('missing' in commandEnv(nudge, home, options.alive)) && !!nudgeProgram(nudge.command, home);
}

/**
 * Wakes `ref`'s session when its harness's profile has a nudge; `false` when it was not (no nudge, no session, the
 * app not running, no program, or the command failed).
 */
export async function nudgeSession(ref: SessionRef, artifact: string, options: NudgeOptions = {}): Promise<boolean> {
  if (!ref.session) return false;
  const log = options.log ?? (() => undefined);
  const nudge = (options.nudgeOf ?? nudgeOf)(ref.harness);
  if (!nudge) return false;
  const who = `${ref.harness}:${ref.session}`;
  if (!SAFE_SESSION.test(ref.session)) {
    log(`nudge ${who}: not a session id a command takes`);
    return false;
  }
  const home = options.home ?? appHome();
  const made = commandEnvs(nudge, home, options.alive);
  if ('missing' in made) {
    log(`nudge ${who}: ${made.missing}`);
    return false;
  }
  const program = nudgeProgram(nudge.command, home, { log });
  if (!program) {
    log(`nudge ${who}: no command`);
    return false;
  }
  const values = { session: ref.session, text: options.text ?? nudgeText(artifact) };
  const args = [...program.args, ...nudge.args.map((arg) => fillArg(String(arg), values))];
  let error: Error | null = null;
  for (const env of made.envs) {
    error = await (options.run ?? defaultRun)(program.command, args, env);
    if (!error) break;
  }
  log(`nudge ${who}: ${error ? `failed: ${error.message}` : 'sent'}`);
  return !error;
}
