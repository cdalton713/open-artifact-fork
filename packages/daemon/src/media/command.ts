/**
 * Running a media command source once: `<program> [args] describe` or `<program> [args] run`, the request on standard
 * input, the answer on standard output as JSON lines (`{"progress":…}`, then `{"result":…}` or `{"error":…}`).
 *
 * It runs as a profile's `generate` command does (`models/cli/process.ts`): no shell, an empty folder of its own as the
 * working folder (where it writes its files), a short list of environment variables and nothing else of the daemon's,
 * its own process group, and a cancel or its time limit ends the whole group. The key goes in `OPEN_ARTIFACTS_MEDIA_KEY`
 * only: never in the arguments, never on standard input. What it says on standard error is for the daemon's log, with
 * the key taken out; nothing it says reaches the agent but its `error.message`, also without the key.
 */

import { mkdtempSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { isMediaErrorCode, MEDIA_COMMAND, MEDIA_KEY_ENV, type MediaErrorCode } from '@openartifactsai/protocol';
import { scrubKey } from '@openartifactsai/model-gateway';
import { removeRunFolder, runCli, type CliRunOutcome } from '../models/cli/process.ts';

/** The variables a program of the person's gets from the daemon's environment (nothing else of it). */
export const CHILD_ENV = [
  'HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec',
  'PATHEXT', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'npm_config_registry', 'NPM_CONFIG_REGISTRY',
] as const;

/** The variables a media command gets. */
export const MEDIA_CHILD_ENV = [...CHILD_ENV, 'OPEN_ARTIFACTS_MEDIA_SPEECH_SDK'] as const;

/** A media call that failed, in the protocol's codes; `detail` (the command's own words) is for the log only. */
export class MediaFailure extends Error {
  readonly code: MediaErrorCode;
  readonly fix?: string;
  readonly detail?: string;
  constructor(code: MediaErrorCode, message: string, options: { fix?: string; detail?: string } = {}) {
    super(message);
    this.code = code;
    if (options.fix) this.fix = options.fix;
    if (options.detail) this.detail = options.detail;
  }
}

/** The program and its first arguments: `node` is this process's own runtime (no Node.js on PATH needed). */
export interface MediaProgram {
  command: string;
  args: string[];
  /** Set for a Node script run on an Electron host's executable. */
  node?: boolean;
}

/** A word of a command with a leading `~/` (or `~\\` on Windows) made the home folder: no shell runs it to do that. */
export function homeWord(word: string, home: string = homedir()): string {
  if (word === '~') return home;
  return /^~[\\/]/.test(word) ? join(home, word.slice(2)) : word;
}

/** A source's `command` as it runs: `node` is this runtime's Node, and `~/` the home folder in every word. */
export function programOf(command: readonly string[], home?: string): MediaProgram {
  const [first, ...rest] = command.map((word) => homeWord(word, home));
  if (!first) throw new MediaFailure('invalid_request', 'The source has no command.');
  if (first === 'node') return { command: process.execPath, args: rest, node: true };
  return { command: first, args: rest };
}

/** The environment a program of the person's runs with: `names` of the daemon's, and its key in `keyName`. */
export function childEnv(from: NodeJS.ProcessEnv, names: readonly string[], key: { name: string; value: string | undefined }, node: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = from[name];
    if (value !== undefined) env[name] = value;
  }
  env.NO_COLOR = '1';
  if (node && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  if (key.value) env[key.name] = key.value;
  return env;
}

/** The environment a media command runs with. */
export function mediaChildEnv(from: NodeJS.ProcessEnv, key: string | undefined, node: boolean): NodeJS.ProcessEnv {
  return childEnv(from, MEDIA_CHILD_ENV, { name: MEDIA_KEY_ENV, value: key }, node);
}

/** {@link runProgram}'s options. */
export interface ProgramRun<T> {
  program: MediaProgram;
  /** The last argument: what it is asked for. */
  verb: string;
  /** It answers lines (`progress`, then `result` or `error`); else one JSON value, taken as its result. */
  lines: boolean;
  /** Standard input (a JSON object), made with the run's own folder (its working folder). */
  input(dir: string): unknown;
  /** Taken out of everything it says. */
  key?: string;
  /** All of its environment ({@link childEnv}). */
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal: AbortSignal;
  /** How the run's folder is called, and where it is made (default the system's temporary folder). */
  folder: string;
  tmpRoot?: string;
  onProgress?(progress: unknown): void;
  /** Runs with the run's folder before it is removed; its answer is the run's. */
  use(end: ProgramEnd, dir: string): Promise<T> | T;
}

/** How a program of the person's ended, its key taken out. */
export interface ProgramEnd {
  answer: { result?: unknown; error?: unknown } | null;
  outcome: CliRunOutcome;
  stderr: string;
}

const MAX_STDOUT = 16 << 20;
const MAX_STDERR = 64 << 10;
const KILL_GRACE_MS = 2_000;
/** The most a program may write to its standard output, MB. */
export const PROGRAM_OUTPUT_MB = MAX_STDOUT >> 20;

/** Runs a program of the person's once, in a new empty folder that is removed afterwards. */
export async function runProgram<T>(run: ProgramRun<T>): Promise<T> {
  const dir = realpathSync(mkdtempSync(join(run.tmpRoot ?? tmpdir(), run.folder)));
  const scrub = (text: string): string => scrubKey(text, run.key);
  try {
    const decoder = new StringDecoder('utf8');
    let buffered = '';
    let answer: ProgramEnd['answer'] = null;
    const take = (line: string): void => {
      const text = line.trim();
      if (!text || answer) return;
      let value: unknown;
      try {
        // A program can echo its key even on success, for example in a model label or a failed line.
        value = JSON.parse(text, run.key ? (_, field: unknown) => typeof field === 'string' ? scrub(field) : field : undefined);
      } catch {
        return;
      }
      if (!value || typeof value !== 'object') return;
      if (!run.lines && (Array.isArray(value) || (!('result' in value) && !('error' in value)))) {
        answer = { result: value };
        return;
      }
      if (Array.isArray(value)) return;
      const record = value as Record<string, unknown>;
      if ('progress' in record) {
        run.onProgress?.(record.progress);
        return;
      }
      if ('result' in record) answer = { result: record.result };
      else if ('error' in record) answer = { error: record.error };
    };
    const outcome = await runCli({
      command: run.program.command,
      args: [...run.program.args, run.verb],
      input: JSON.stringify(run.input(dir)),
      cwd: dir,
      env: run.env,
      signal: run.signal,
      timeoutMs: run.timeoutMs,
      maxStdoutBytes: MAX_STDOUT,
      maxStderrBytes: MAX_STDERR,
      killGraceMs: KILL_GRACE_MS,
      onStdout: (chunk) => {
        buffered += decoder.write(chunk);
        let at: number;
        while ((at = buffered.indexOf('\n')) >= 0) {
          take(buffered.slice(0, at));
          buffered = buffered.slice(at + 1);
        }
      },
    });
    take(buffered + decoder.end());
    return await run.use({ answer, outcome, stderr: scrub(outcome.stderr.trim()) }, dir);
  } finally {
    await removeRunFolder(dir);
  }
}

/** {@link runMediaCommand}'s options. */
export interface MediaCommandRun<T> {
  program: MediaProgram;
  /** `describe`, `run`, or the provider package's `providers` (its catalog). */
  verb: typeof MEDIA_COMMAND.describe | typeof MEDIA_COMMAND.run | 'providers';
  /** Standard input (a JSON object), made with the run's own folder (where the command writes its files). */
  input(dir: string): unknown;
  key?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal: AbortSignal;
  /** What lists call the source (in messages). */
  label: string;
  /** Where the run's folder is made (default the system's temporary folder). */
  tmpRoot?: string;
  onProgress?(progress: unknown): void;
  /**
   * Runs with the run's folder before it is removed: the files the command wrote there are read in it. Its answer is
   * the run's.
   */
  use(answer: unknown, dir: string): Promise<T> | T;
  /** The command's standard error, key taken out (for the daemon's log). */
  stderr?(text: string): void;
}

/** Runs a media command once; resolves with `use`'s answer, rejects with a {@link MediaFailure}. */
export async function runMediaCommand<T>(run: MediaCommandRun<T>): Promise<T> {
  return runProgram({
    program: run.program,
    verb: run.verb,
    // `describe` and `providers` answer one JSON value; `run` answers lines.
    lines: run.verb === MEDIA_COMMAND.run,
    input: (dir) => run.input(dir),
    ...(run.key ? { key: run.key } : {}),
    env: mediaChildEnv(run.env, run.key, run.program.node === true),
    timeoutMs: run.timeoutMs,
    signal: run.signal,
    folder: 'open-artifacts-media-',
    ...(run.tmpRoot ? { tmpRoot: run.tmpRoot } : {}),
    onProgress: (progress) => run.onProgress?.(progress),
    use: async ({ answer, outcome, stderr }, dir) => {
      if (stderr) run.stderr?.(stderr);
      if (outcome.reason === 'aborted') throw new MediaFailure('cancelled', 'The call was cancelled.');
      if (outcome.reason === 'timeout') throw new MediaFailure('upstream_error', `${run.label} took longer than ${Math.round(run.timeoutMs / 1000)} seconds; it was stopped.`);
      if (outcome.reason === 'overflow') throw new MediaFailure('upstream_error', `${run.label} wrote more than ${PROGRAM_OUTPUT_MB} MB to its standard output; it was stopped.`);
      if (outcome.reason === 'spawn_error') {
        throw new MediaFailure('upstream_error', `${run.label} could not be started.`, { detail: scrubKey(outcome.error?.message ?? '', run.key), fix: 'Check the source\'s command in Settings → Models.' });
      }
      if (answer?.error !== undefined) {
        const error = answer.error as { code?: unknown; message?: unknown; fix?: unknown };
        const code: MediaErrorCode = isMediaErrorCode(error?.code) ? error.code : 'upstream_error';
        const message = typeof error?.message === 'string' && error.message.trim() ? scrubKey(error.message.trim(), run.key).slice(0, 1000) : `${run.label} failed.`;
        const fix = typeof error?.fix === 'string' ? scrubKey(error.fix, run.key).slice(0, 500) : undefined;
        throw new MediaFailure(code, message, { ...(fix ? { fix } : {}), ...(stderr ? { detail: stderr.slice(-2000) } : {}) });
      }
      if (answer?.result === undefined) {
        const how = outcome.code !== null ? `ended with code ${outcome.code}` : `ended (${outcome.signal ?? 'no code'})`;
        throw new MediaFailure('upstream_error', `${run.label} ${how} without an answer.`, { ...(stderr ? { detail: stderr.slice(-2000) } : {}) });
      }
      return run.use(answer.result, dir);
    },
  });
}
