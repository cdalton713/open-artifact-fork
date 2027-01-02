/**
 * Orca's command line, as the daemon runs it: showing an agent's page (`orca-open.ts`) and waking an idle agent in an
 * Orca terminal or chat (`orca-wake.ts`).
 *
 * - Where it is: {@link hostProgram} (`OPEN_ARTIFACTS_ORCA`, a path or `off`, which turns every Orca call off; else
 *   `PATH` and where Orca installs it; `orca-ide` first on Linux, never GNOME's screen reader).
 * - What it runs with: this process's environment less {@link ORCA_CONTEXT_ENV}, the variables that point the command
 *   line at one terminal, pane, workspace or machine, or have it speak as one chat. The daemon may have them from
 *   whichever agent started it. `ORCA_USER_DATA_PATH`, which says which Orca, is kept.
 * - How: without a shell, each value one argument, with a time limit.
 * - What it said: its `--json` envelope (`{ok, result}` or `{ok: false, error}`), read by {@link envelopeOf}.
 */

import { defaultRun, envelopeOf, failure, hostProgram, type HostRun, type HostRunResult } from './host-starters.ts';

export { envelopeOf, failure, type HostRun, type HostRunResult };

/**
 * The variables Orca gives an agent that point its command line at a terminal, pane, workspace or other machine, and
 * those that say which chat or bot is calling.
 */
export const ORCA_CONTEXT_ENV = [
  'ORCA_CLI_CWD',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_ENVIRONMENT',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_AGENT_SESSION_TOOL_TOKEN',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_ACP_DIRECT_MCP_AGENT',
  'ORCA_SHARED_TOOL_PROCESS_PROVIDER',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_MCP_TOKEN',
] as const;

/** Orca's command line on this computer, or `null` (`OPEN_ARTIFACTS_ORCA` is `off`, or none was found). */
export function orcaProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  return hostProgram('orca', { env });
}

/** `env` without {@link ORCA_CONTEXT_ENV}: what Orca's command line runs with. `env` itself is not changed. */
export function orcaEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  for (const name of ORCA_CONTEXT_ENV) delete clean[name];
  return clean;
}

/** Runs Orca's command line with `args`, in the folder `cwd` (none: the daemon's), for at most `timeoutMs`. */
export type OrcaRun = (args: string[], options: { cwd?: string; timeoutMs: number }) => Promise<HostRunResult>;

/** An {@link OrcaRun} of `program`, through `run` (default: no shell), with `env` less {@link ORCA_CONTEXT_ENV}. */
export function orcaRunner(program: string, { run = defaultRun, env = process.env }: { run?: HostRun; env?: NodeJS.ProcessEnv } = {}): OrcaRun {
  const childEnv = orcaEnv(env);
  return (args, { cwd, timeoutMs }) => run(program, args, { ...(cwd ? { cwd } : {}), env: childEnv, timeoutMs });
}

/** What Orca said when it refused, in a line (empty when it answered `ok`). */
export function saidBy(run: HostRunResult): string {
  const envelope = envelopeOf(run);
  if (envelope) return envelope.ok ? '' : envelope.message || envelope.code || 'it failed';
  return failure(run) || 'it printed nothing to read';
}

/** A refusal that says the command line does not know `--<flag>` (an Orca older than the flag). */
export function unknownFlag(run: HostRunResult, flag: string): boolean {
  if (envelopeOf(run)?.ok) return false;
  const said = saidBy(run);
  return said.toLowerCase().includes(flag) && /unknown|not allowed|unexpected|invalid/i.test(said);
}

/** The longest pane key Orca takes (its hook listener's `MAX_PANE_KEY_LEN`). */
export const ORCA_PANE_KEY_MAX = 200;

/**
 * An Orca pane key (`ORCA_PANE_KEY`, a `worktree ps` row's `paneKey`): `<tab id>:<leaf>`, the tab id without `:`, the
 * leaf a UUID (or the number of an older Orca's pane); at most {@link ORCA_PANE_KEY_MAX} characters. `null` for
 * anything else.
 */
export function orcaPaneKey(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > ORCA_PANE_KEY_MAX) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*:(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\d{1,12})$/.test(value) ? value : null;
}

/**
 * Whether two pane keys name one pane: the same key, or the same leaf UUID (a pane moved to another tab keeps its leaf,
 * while the processes started in it keep the key they had).
 */
export function sameOrcaPane(a: string, b: string): boolean {
  if (a === b) return true;
  const leaf = (pane: string): string => pane.slice(pane.indexOf(':') + 1);
  return leaf(a).includes('-') && leaf(a) === leaf(b);
}

/**
 * The id Orca gives a chat (`ORCA_AGENT_SESSION_ID` in its agent's environment, a `worktree ps` row's `orcaSessionId`):
 * 8 to 128 letters, digits, `_` and `-`, here never starting with `-`. `null` for anything else.
 */
export function orcaChatId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{7,127}$/.test(value) ? value : null;
}

/** How Orca's command line names the chat `chat`. */
export function orcaChatAddress(chat: string): string {
  return `orca_session_id:${chat}`;
}

/** Where in Orca an agent runs: the pane of a terminal, or a chat (Orca's own chat window, which has no pane). */
export type OrcaPlace = { pane: string } | { chat: string };

/** `value` (a hook call's `orca`, a session's in `sessions.json`) as an {@link OrcaPlace}, or `null`. */
export function orcaPlace(value: unknown): OrcaPlace | null {
  const given = record(value);
  const pane = orcaPaneKey(given?.pane);
  if (pane) return { pane };
  const chat = orcaChatId(given?.chat);
  return chat ? { chat } : null;
}

/**
 * Where in Orca the agent whose environment `env` is runs. Orca gives a terminal's agent the pane (`ORCA_PANE_KEY`) and
 * a chat's agent the chat (`ORCA_AGENT_SESSION_ID`), never both. `null` outside Orca, and for a chat whose agent shares
 * one process with other chats (Codex's app server): Orca names no chat to it.
 */
export function orcaPlaceFrom(env: NodeJS.ProcessEnv): OrcaPlace | null {
  return orcaPlace({ pane: env.ORCA_PANE_KEY, chat: env.ORCA_AGENT_SESSION_ID });
}

/** Whether two places are one: the same pane ({@link sameOrcaPane}), or the same chat. */
export function sameOrcaPlace(a: OrcaPlace, b: OrcaPlace): boolean {
  if ('pane' in a) return 'pane' in b && sameOrcaPane(a.pane, b.pane);
  return 'chat' in b && a.chat === b.chat;
}

/** `place` for a log line: `Orca pane <key>`, `Orca chat <id>`. */
export function orcaPlaceText(place: OrcaPlace): string {
  return 'pane' in place ? `Orca pane ${place.pane}` : `Orca chat ${place.chat}`;
}

/**
 * Which Orca the command line reaches: `server` (`orca serve`, or the server package's `orca-ide serve`): its terminals
 * are seen from a paired desktop on another computer, even where this one has a screen of its own, such as a desktop
 * session over remote desktop; `desktop` (the Orca app on this computer).
 */
export type OrcaKind = 'server' | 'desktop';

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/**
 * The {@link OrcaKind} an `orca status --json` result says: its runtime's `remoteUpdateSupport.installMode`
 * (`interactive` for the app, `…-headless-serve` for a server), else `app.desktopWindowStatus` (`blocked` on a server
 * without a window, `available` in the app with one). `null` when it says neither (an older Orca, or a runtime it
 * could not reach).
 */
export function orcaKindOf(result: Record<string, unknown> | null): OrcaKind | null {
  const mode = record(record(result?.runtime)?.remoteUpdateSupport)?.installMode;
  if (mode === 'interactive') return 'desktop';
  if (typeof mode === 'string' && /headless-serve$/.test(mode)) return 'server';
  const window = record(result?.app)?.desktopWindowStatus;
  return window === 'blocked' ? 'server' : window === 'available' ? 'desktop' : null;
}

/** {@link OrcaKindProbe}'s options. */
export interface OrcaKindProbeOptions {
  /** Orca's command line, or `null` (default: {@link orcaProgram} of {@link env}). */
  program?: () => string | null;
  run?: HostRun;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (line: string) => void;
}

/** How long an answer holds, ms: a known one, and none (no Orca, or it did not say). */
const KIND_KNOWN_MS = 10 * 60_000;
const KIND_UNKNOWN_MS = 30_000;
/** How long `orca status` may take, ms. */
const STATUS_TIMEOUT_MS = 8_000;

/**
 * Asks Orca's command line which Orca it reaches ({@link orcaKindOf}), and keeps the answer a while. The daemon asks
 * only for sessions in Orca: whether their person is at this computer's screen or at a paired desktop.
 */
export class OrcaKindProbe {
  readonly #options: OrcaKindProbeOptions;
  #answer: { kind: OrcaKind | null; at: number } | null = null;
  #reading: Promise<OrcaKind | null> | null = null;

  constructor(options: OrcaKindProbeOptions = {}) {
    this.#options = options;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #fresh(): boolean {
    const answer = this.#answer;
    return !!answer && this.#now() - answer.at < (answer.kind ? KIND_KNOWN_MS : KIND_UNKNOWN_MS);
  }

  /** The answer known now (`null`: none yet); one that is old is read again meanwhile. */
  known(): OrcaKind | null {
    if (!this.#fresh()) void this.read();
    return this.#answer?.kind ?? null;
  }

  /** The answer, read now (in `cwd`) when there is none or it is old. */
  read(cwd?: string): Promise<OrcaKind | null> {
    if (this.#fresh()) return Promise.resolve(this.#answer!.kind);
    this.#reading ??= this.#ask(cwd).finally(() => (this.#reading = null));
    return this.#reading;
  }

  async #ask(cwd?: string): Promise<OrcaKind | null> {
    const env = this.#options.env ?? process.env;
    const program = this.#options.program ? this.#options.program() : orcaProgram(env);
    let kind: OrcaKind | null = null;
    if (program) {
      const ran = await orcaRunner(program, { ...(this.#options.run ? { run: this.#options.run } : {}), env })(['status', '--json'], { ...(cwd ? { cwd } : {}), timeoutMs: STATUS_TIMEOUT_MS }).catch(() => null);
      const envelope = ran ? envelopeOf(ran) : null;
      kind = envelope?.ok ? orcaKindOf(envelope.result ?? null) : null;
    }
    const before = this.#answer?.kind;
    this.#answer = { kind, at: this.#now() };
    if (kind && kind !== before) this.#options.log?.(`orca: the Orca here is ${kind === 'server' ? 'a server (orca serve): its terminals are seen from a paired desktop' : 'the desktop app'}`);
    return kind;
  }
}
