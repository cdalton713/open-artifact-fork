/**
 * New sessions of an app that has no adapter to ask: the daemon runs the app's own command line, as its profile's
 * `start` says ({@link HarnessStart}), because the person picked the app for an artifact no session owns
 * (`artifacts.start` with a `profile:<harness>` id).
 *
 * Like a nudge, the command is read only from a profile file on disk that ships with the daemon or is the person's
 * own (`startOf` in `harness-profiles.ts`), never from what an adapter reports, and runs without a shell. The message
 * is one argument by itself; the model is one of the ids the profile lists (`models`), or one the running app lists
 * when the profile says where to ask it (`modelsFrom`). The shipped one:
 *
 * - `antigravity`: `agentapi new-conversation [--model=<id>] [--title=<title>] -- <text>`, the Antigravity app's own
 *   command line, pointed at the running app by its hub file. It prints the new conversation's id, whose hooks
 *   register it with the daemon as any other conversation's do. Its models are the ones the app's own picker shows,
 *   asked of its language server (`GetAvailableModels`).
 */

import { execFile } from 'node:child_process';
import {
  PROFILE_MODELS_FROM_MAX,
  PROFILE_MODELS_TIMEOUT_MS,
  PROFILE_MODELS_TTL_MS,
  PROFILE_STARTER_PREFIX,
  PROFILE_START_TIMEOUT_MS,
  type HarnessStart,
  type HarnessStartModelsFrom,
  type SessionModelsResult,
  type SessionStarterInfo,
} from '@openartifactsai/protocol';
import { START_MODEL_ID, harnessProfile, modelsFromUrlAllowed, profiledHarnesses, startOf } from './harness-profiles.ts';
import { appHome, commandEnvs, liveEnvFiles, nudgeProgram } from './nudge.ts';

/** Runs a command; resolves with what it printed, or its error. */
export type StartRun = (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ stdout: string } | { error: Error }>;

/** Options of the functions here. */
export interface StarterOptions {
  /** The home folder `~/` stands for (default: `appHome`). */
  home?: string;
  /** Whether a process is alive (default: `process.kill(pid, 0)`). */
  alive?: (pid: number) => boolean;
  run?: StartRun;
  log?: (line: string) => void;
  /** The start of a harness (default: its profile's, {@link startOf}). */
  startOf?: (harness: string) => HarnessStart | null;
  /** The harnesses to look at (default: those with a profile file, {@link profiledHarnesses}). */
  harnesses?: () => string[];
  /** A harness's display name (default: its profile's title). */
  titleOf?: (harness: string) => string;
  /** Calls a `modelsFrom` URL (default: the global `fetch`). */
  fetch?: typeof fetch;
  /** The time, ms (default: `Date.now`): an answer of `modelsFrom` is kept {@link PROFILE_MODELS_TTL_MS}. */
  now?: () => number;
}

/** A model the person can pick for a new session. */
type ModelChoice = { id: string; label: string };

const defaultRun: StartRun = (command, args, env) =>
  new Promise((done) => {
    execFile(command, args, { env, timeout: PROFILE_START_TIMEOUT_MS, windowsHide: true, shell: false, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return done({ stdout: String(stdout) });
      const detail = String(stderr || stdout || '').trim();
      if (detail && !error.message.includes(detail.slice(0, 80))) {
        error.message = `${error.message} (${detail.replace(/\s+/g, ' ').slice(0, 300)})`;
      }
      done({ error });
    });
  });

/** The harness a `profile:<harness>` id names, or `null` for any other id. */
export function profileStarterHarness(id: string): string | null {
  return id.startsWith(PROFILE_STARTER_PREFIX) && id.length > PROFILE_STARTER_PREFIX.length ? id.slice(PROFILE_STARTER_PREFIX.length) : null;
}

/** What a start needs to run now: its program and candidate environments (newest `envFile` first), or why it cannot (`missing`). */
function ready(start: HarnessStart, options: StarterOptions): { command: string; args: string[]; envs: NodeJS.ProcessEnv[] } | { missing: string } {
  const home = options.home ?? appHome();
  const made = commandEnvs(start, home, options.alive);
  if ('missing' in made) return made;
  const program = nudgeProgram(start.command, home, { log: options.log });
  return program ? { ...program, envs: made.envs } : { missing: 'no command' };
}

/**
 * The apps the daemon can start a session of now: a harness whose profile has a `start`, whose program is found and
 * (with an `envFile`) whose app runs. `skip`: harnesses not to list (one with an adapter that starts sessions itself).
 */
export function profileStarters(skip: ReadonlySet<string> = new Set(), options: StarterOptions = {}): SessionStarterInfo[] {
  const starters: SessionStarterInfo[] = [];
  for (const harness of (options.harnesses ?? profiledHarnesses)()) {
    if (skip.has(harness)) continue;
    const start = (options.startOf ?? startOf)(harness);
    if (!start || 'missing' in ready(start, options)) continue;
    const title = options.titleOf?.(harness) ?? harnessProfile(harness).title ?? harness;
    starters.push({ id: `${PROFILE_STARTER_PREFIX}${harness}`, harness, title, models: !!start.models?.length || !!start.modelsFrom });
  }
  return starters;
}

/** Text a command line takes as a value: one line, no control characters, at most `max` characters. */
const plain = (text: string, max: number): string => text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);

/**
 * The values at `path` in `root`: field names joined by `.`, where `*` is every item of a list (or every value of an
 * object) and a field `${id}` is `id`. Only an object's own fields are read.
 */
export function pathValues(root: unknown, path: string, id?: string): unknown[] {
  let at: unknown[] = [root];
  for (const field of path.split('.')) {
    const name = field === '${id}' ? id : field;
    const next: unknown[] = [];
    for (const value of at) {
      if (!value || typeof value !== 'object') continue;
      if (field === '*') next.push(...(Array.isArray(value) ? value : Object.values(value)));
      else if (name !== undefined && !Array.isArray(value) && Object.hasOwn(value, name)) next.push((value as Record<string, unknown>)[name]);
    }
    at = next.slice(0, 10_000);
  }
  return at;
}

/**
 * The models an app's answer to a `modelsFrom` call names, in its order: ids that are plain words a command line takes,
 * each once, at most {@link PROFILE_MODELS_FROM_MAX}; a label is one line of at most 100 characters, else the id.
 */
export function modelsFromAnswer(answer: unknown, spec: Pick<HarnessStartModelsFrom, 'ids' | 'label'>): ModelChoice[] {
  const models: ModelChoice[] = [];
  for (const id of pathValues(answer, spec.ids)) {
    if (typeof id !== 'string' || !START_MODEL_ID.test(id) || models.some((m) => m.id === id)) continue;
    const label = spec.label ? pathValues(answer, spec.label, id).map((value) => (typeof value === 'string' ? plain(value, 100) : '')).find(Boolean) : undefined;
    models.push({ id, label: label || id });
    if (models.length >= PROFILE_MODELS_FROM_MAX) break;
  }
  return models;
}

const FILE_FIELD = /\$\{file\.([A-Za-z0-9_]+)\}/g;
/** The answers of `modelsFrom` calls, by what was called. */
const asked = new Map<string, { at: number; models: ModelChoice[] }>();
/** The largest answer read, characters. */
const ANSWER_MAX = 8 * 1024 * 1024;

/**
 * The models the running app lists now, as the start's `modelsFrom` says, or `null`: there is no `modelsFrom`, the app
 * is not running, or it did not answer with any (said in `log`). An answer is kept {@link PROFILE_MODELS_TTL_MS}.
 */
async function appModels(harness: string, start: HarnessStart, options: StarterOptions): Promise<ModelChoice[] | null> {
  const spec = start.modelsFrom;
  if (!spec) return null;
  const log = options.log ?? (() => undefined);
  const texts = [spec.url, ...Object.values(spec.headers ?? {})];
  const needs = [...new Set(texts.flatMap((text) => [...text.matchAll(FILE_FIELD)].map((m) => m[1]!)))];
  const files = start.envFile ? liveEnvFiles(start.envFile, needs, options.home ?? appHome(), options.alive) : [{}];
  if (!files.length) return null;
  const now = (options.now ?? Date.now)();
  const attempts = files.map((file) => {
    const fill = (text: string): string => text.replace(FILE_FIELD, (_, field: string) => String(file[field] ?? ''));
    const url = fill(spec.url);
    const headers: Record<string, string> = Object.fromEntries(Object.entries(spec.headers ?? {}).map(([name, value]) => [name, fill(value)]));
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    return { url, headers, key: JSON.stringify([harness, url, headers, spec]) };
  });
  for (const { key } of attempts) {
    const kept = asked.get(key);
    if (kept && now - kept.at < PROFILE_MODELS_TTL_MS) return kept.models;
  }
  let lastError: unknown = null;
  for (const { url, headers, key } of attempts) {
    // What the app's file says goes in the URL must not take it to another computer.
    if (!modelsFromUrlAllowed(url)) {
      log(`models ${harness}: the URL its profile names is not on this computer once filled in`);
      return null;
    }
    try {
      const response = await (options.fetch ?? fetch)(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(spec.body ?? {}),
        redirect: 'error',
        signal: AbortSignal.timeout(PROFILE_MODELS_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > ANSWER_MAX) throw new Error('its answer is too large');
      const models = modelsFromAnswer(JSON.parse(text), spec);
      if (!models.length) throw new Error('its answer names no models');
      asked.set(key, { at: now, models });
      return models;
    } catch (error) {
      lastError = error;
    }
  }
  log(`models ${harness}: the app did not list its models (${(lastError instanceof Error ? lastError.message : String(lastError)).split('\n')[0]!.slice(0, 200)}); its profile's own are offered`);
  return null;
}

/**
 * The models the person can pick for a new session of a harness started by its profile: the ones the running app
 * lists now (`modelsFrom`), else the ones the profile lists (`models`).
 */
export async function profileSessionModels(harness: string, options: StarterOptions = {}): Promise<SessionModelsResult> {
  const start = (options.startOf ?? startOf)(harness);
  if (!start) return { models: [] };
  const models = (await appModels(harness, start, options)) ?? start.models ?? [];
  return { models: models.map((model) => ({ id: model.id, label: model.label })) };
}

/** Whether `model` is one a start may pass: the profile lists it, or the running app does. */
async function offers(harness: string, start: HarnessStart, model: string, options: StarterOptions): Promise<boolean> {
  if (start.models?.some((m) => m.id === model)) return true;
  return !!(await appModels(harness, start, options))?.some((m) => m.id === model);
}

/**
 * The arguments of a start, filled in: `${text}` as its own argument, the groups that name `${model}` or `${title}`
 * only when there is one. A group is also left out when a value would begin one of its arguments with `-`, where a
 * command could take it for an option.
 */
export function startArgs(start: HarnessStart, values: { text: string; model?: string; title?: string }): string[] {
  const filled: Record<string, string | undefined> = { text: values.text, model: values.model || undefined, title: values.title ? plain(values.title, 200) || undefined : undefined };
  const out: string[] = [];
  for (const arg of start.args) {
    const parts = Array.isArray(arg) ? arg : [arg];
    let missing = false;
    const made = parts.map((part) => {
      const value = part.replace(/\$\{([A-Za-z]+)\}/g, (_, name: string) => {
        if (filled[name] === undefined) missing = true;
        return filled[name] ?? '';
      });
      // A value at the start of an argument of a group must not read as an option.
      if (Array.isArray(arg) && part.startsWith('${') && value.startsWith('-')) missing = true;
      return value;
    });
    if (Array.isArray(arg) && missing) continue;
    out.push(...made);
  }
  return out;
}

/** The session id at `path` (field names joined by `.`) in the JSON a start printed, or `null`. */
export function startedSession(stdout: string, path: string | undefined): string | null {
  if (!path) return null;
  let at: unknown;
  try {
    at = JSON.parse(stdout);
  } catch {
    return null;
  }
  for (const field of path.split('.')) {
    if (!at || typeof at !== 'object' || Array.isArray(at) || !Object.hasOwn(at, field)) return null;
    at = (at as Record<string, unknown>)[field];
  }
  return typeof at === 'string' && /^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]{0,255}$/.test(at) ? at : null;
}

/** What {@link startProfileSession} resolves with. */
export type ProfileStartResult = { started: true; session: string | null } | { started: false; reason: 'unavailable' | 'invalid_model' | 'failed'; message: string };

/**
 * Starts a session of `harness` with `text` as its first message, on `model` when it is one the profile or the running
 * app lists. `unavailable`: the profile has no `start`, the program is not there, or the app is not running.
 */
export async function startProfileSession(harness: string, request: { text: string; model?: string; title?: string }, options: StarterOptions = {}): Promise<ProfileStartResult> {
  const log = options.log ?? (() => undefined);
  const start = (options.startOf ?? startOf)(harness);
  if (!start) return { started: false, reason: 'unavailable', message: 'its profile has no start command' };
  const program = ready(start, options);
  if ('missing' in program) {
    log(`start ${harness}: ${program.missing}`);
    return { started: false, reason: 'unavailable', message: program.missing };
  }
  if (request.model && !(await offers(harness, start, request.model, options))) {
    return { started: false, reason: 'invalid_model', message: `${request.model} is not a model it offers here` };
  }
  const args = [...program.args, ...startArgs(start, request)];
  let ran: { stdout: string } | { error: Error } = { error: new Error('no environment') };
  for (const env of program.envs) {
    ran = await (options.run ?? defaultRun)(program.command, args, env);
    if (!('error' in ran)) break;
  }
  if ('error' in ran) {
    log(`start ${harness}: failed: ${ran.error.message}`);
    return { started: false, reason: 'failed', message: ran.error.message.split('\n')[0]!.slice(0, 300) };
  }
  const session = startedSession(ran.stdout, start.session);
  log(`start ${harness}: started${session ? ` ${session}` : ' (the command named no session)'}`);
  return { started: true, session };
}
