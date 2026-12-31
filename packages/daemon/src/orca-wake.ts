/**
 * Waking an idle agent in an Orca terminal or chat, from the daemon: the one place that does it, for every Orca. The
 * Orca plugin (`plugins/orca`) says which sessions are in the app it runs in and what the person set there
 * (`session.attach`'s `orca`, {@link OrcaApp}); a Remote Orca Server (`orca-ide serve`) runs no plugins, and the agents'
 * hooks alone say where they are.
 *
 * A session is in Orca when the plugin attached it with its terminal, when its hooks said so (`open-artifacts hook`
 * sends the terminal's pane, Orca's `ORCA_PANE_KEY`, or the chat, `ORCA_AGENT_SESSION_ID`; kept with the session in
 * `sessions.json`), or when it is an `orca` session, whose id is the pane key. When a message from a page lands in such a
 * session's inbox and nothing took it live, the wake router asks for a nudge; the daemon gives it to {@link OrcaWaker}
 * instead of the profile's nudge when {@link OrcaWaker.claims} says so, and the waker:
 *
 * 1. remembers the session while messages wait for it, and reads Orca's agents (`orca worktree ps --json --agent-wait
 *    --limit 10000`, one run for every session that waits) about 3 seconds later (at once when the plugin says the agent
 *    is idle), then less often while nothing changes, up to every 30 seconds, and again when the plugin says that it
 *    went idle;
 * 2. types one fixed line into the agent's terminal (`orca terminal send --terminal <address> --text <line> --enter
 *    --json`), or sends it to the agent's chat (`orca agent send --id orca_session_id:<chat> --text <line> --json`:
 *    `terminal send` takes no chat), once its row is `done` (idle) and has been for {@link ORCA_WAKE_TIMING}`.settleMs`,
 *    so the agent's Stop hook can take the messages first. Never while it is `working`, `blocked` or `waiting`, or Orca
 *    sees it waiting at a prompt (`agentWait`): the line could answer a permission prompt, and a working chat would
 *    queue it for a turn with nothing to do. No row for the pane or chat: nothing is sent;
 * 3. sends the line at most once for the messages that came since the last one; forgets the session when its inbox is empty
 *    (it took them; looked at before Orca is read and again just before the line goes), when it left Orca (a hook without
 *    a pane or chat), or after 24 hours.
 *
 * The line is fixed, never page text: agents with Open Artifacts hooks get the `orca.wakeLine` setting's line (their
 * hook hands them the messages at the start of the turn); the others (`orca`) a line that names the tool call that
 * hands them over. Claude Code sessions are never claimed: its own plugin's monitor wakes them.
 *
 * The commands run as `orca-cli.ts` runs them: no shell, each value one argument, without the variables of the
 * terminal that started the daemon. `OPEN_ARTIFACTS_ORCA=off` turns them all off.
 */

import { existsSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { hasScreen, type OrcaSettings, type SessionRef, type SessionWakeResult, type WakePayload } from '@openartifactsai/protocol';
import { harnessProfile, profiledHarnesses } from './harness-profiles.ts';
import { envelopeOf, orcaChatAddress, orcaPaneKey, orcaPlaceText, orcaProgram, orcaRunner, saidBy, unknownFlag, type HostRun, type HostRunResult, type OrcaPlace } from './orca-cli.ts';
import { sessionKeyOf } from './store.ts';

/** The line typed for agents with hooks, when the person has not set one (as the Orca plugin's). */
export const DEFAULT_WAKE_LINE = 'Open Artifacts: new messages from an artifact page are waiting. Handle them.';

/** The most characters a line may have. */
export const WAKE_LINE_MAX = 200;

/** Control characters, and the two Unicode line breaks: a line break would submit early. */
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

/** `value` as a line to type: one line of printable text, at most {@link WAKE_LINE_MAX} characters, not an option. */
export function wakeLineOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.trim();
  return line && line.length <= WAKE_LINE_MAX && !CONTROL.test(line) && !line.startsWith('-') ? line : null;
}

/** The line typed for agents with hooks: the `orca.wakeLine` setting when it is a line ({@link wakeLineOf}), else the default. */
export function wakeLine(setting: unknown): string {
  return wakeLineOf(setting) ?? DEFAULT_WAKE_LINE;
}

/**
 * The line typed for an agent with no hooks: it names the tool call that hands it the messages, with the artifact's
 * `open-artifacts://` link (made from its id, which the daemon makes), never page text. With no single artifact, a wait.
 */
export function toolLine(artifactId: string | null | undefined): string {
  const id = /^[A-Za-z0-9_-]{1,80}$/.test(String(artifactId ?? '')) ? artifactId : null;
  const args = id ? `{action: "read", url: "open-artifacts://artifact/${id}"}` : '{action: "wait"}';
  return `Open Artifacts: messages from an artifact page are waiting. Call ArtifactComments ${args} to receive them, then handle them.`;
}

/** The harness of agents with no Open Artifacts plugin, reached through an MCP server added in Orca: its session id is the pane key. */
export const ORCA_HARNESS = 'orca';

/**
 * Harnesses whose idle sessions something else wakes: Claude Code's plugin runs a monitor that starts a turn when a
 * message lands in the session's inbox, so a typed line would start a second one.
 */
export const WOKEN_ELSEWHERE: ReadonlySet<string> = new Set(['claude-code']);

/** Whether a harness's agents have Open Artifacts hooks (its profile names a hook dialect): the typed line starts a turn and the hook hands the messages over. */
export function hasHooks(harness: string): boolean {
  return harness !== ORCA_HARNESS && !!harnessProfile(harness).hookDialect;
}

/** How the waker paces itself, ms. */
export const ORCA_WAKE_TIMING = Object.freeze({
  /** The first read of Orca's agents after a message came, and the pace again once something changed. */
  firstMs: 3_000,
  /** The first read when the Orca plugin says the agent is idle already. */
  soonMs: 300,
  /** The slowest pace, while nothing changes. */
  maxMs: 30_000,
  /** How long an agent is `done` before the line is typed: its Stop hook may take the messages first. */
  settleMs: 1_500,
  /** A session nothing came for in this long is forgotten (its messages still wait in its inbox). */
  forgetMs: 24 * 60 * 60_000,
  /** How long `worktree ps` may take. */
  psTimeoutMs: 15_000,
  /** How long `terminal send` or `agent send` may take. */
  sendTimeoutMs: 15_000,
});

export type OrcaWakeTiming = { readonly [K in keyof typeof ORCA_WAKE_TIMING]: number };

/** Every workspace's agents are read: a pane may be in any of them (Orca's own agent list reads this many). */
export const ORCA_PS_LIMIT = 10_000;

/** How many times Orca may refuse the line for the same messages before the waker stops trying. */
const SEND_TRIES = 3;

/** A terminal address from a `worktree ps` row (`term_…`): one Orca made, never one that could read as an option. */
const ADDRESS = /^[A-Za-z0-9_][A-Za-z0-9._:@/+=-]{0,255}$/;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** An agent row of `worktree ps` (`RuntimeWorktreeAgentRow` in Orca), as far as the waker reads it. */
export interface OrcaAgentRow {
  paneKey: string;
  /** Orca's kind of the agent in the pane now (`claude`, `codex`, …). */
  agentType?: string;
  address?: string;
  /** Orca's id of the agent's conversation: a chat's own, or the one it was before it was cleared. */
  orcaSessionId?: string;
  state?: string;
  hasLivePty?: boolean;
  agentWait?: unknown;
  stateStartedAt?: number;
}

/** What the Orca plugin says of a session it attached (`session.attach`'s `orca`, checked), while it is connected. */
export interface OrcaApp {
  /** The person's "Wake idle agents" there. */
  wake: boolean;
  /** The agent's terminal (`term_…`); none for a chat. */
  terminal?: string;
  /** The wake line the person set there. */
  line?: string;
  /** The absolute path of that Orca's command line. */
  cli?: string;
  /** The plugin says the agent is not working now. */
  idle?: boolean;
}

/** `value` (`session.attach`'s `orca`) as an {@link OrcaApp}, less what is not well formed; `null` when it is no object. */
export function orcaAppOf(value: unknown): OrcaApp | null {
  const given = record(value);
  if (!given) return null;
  const line = wakeLineOf(given.line);
  return {
    wake: given.wake === true,
    ...(typeof given.terminal === 'string' && ADDRESS.test(given.terminal) ? { terminal: given.terminal } : {}),
    ...(line ? { line } : {}),
    ...(typeof given.cli === 'string' && isAbsolute(given.cli) ? { cli: given.cli } : {}),
  };
}

/** {@link OrcaWaker}'s options: everything outside it, so the tests run it with a fake Orca and a fake clock. */
export interface OrcaWakerOptions {
  /** The `orca` settings now. */
  settings: () => OrcaSettings | undefined;
  /** The Orca pane or chat the session is in, or `null`. */
  placeOf: (target: SessionRef) => OrcaPlace | null;
  /** What the Orca plugin says of the session, while it has it attached (default: nothing). */
  app?: (target: SessionRef) => OrcaApp | null;
  /** The session's folder (default: `target.workspace`). */
  workspaceOf?: (target: SessionRef) => string | null;
  /** How many messages wait in the session's inbox now. */
  waiting: (target: SessionRef) => number;
  /** Orca's command line, or `null` (default: {@link orcaProgram} of {@link env}). */
  program?: () => string | null;
  run?: HostRun;
  /** The environment the command line is found by and runs with, less the terminal's variables (default: this process's). */
  env?: NodeJS.ProcessEnv;
  /** Whether this computer has a screen (default: `hasScreen`), for `wakeIdleAgents: auto`. */
  screen?: () => boolean;
  /**
   * Whether the Orca of these terminals and chats is a server (`OrcaKindProbe`), for `wakeIdleAgents: auto`: its person is at a
   * paired desktop, even where this computer has a screen. Unset: never.
   */
  server?: () => boolean;
  /** The harnesses the daemon knows (default: those with a profile), to tell another agent in the pane by its kind. */
  harnesses?: () => readonly string[];
  /** Whether a harness's agents have hooks (default: {@link hasHooks}). */
  hasHooks?: (harness: string) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  timing?: Partial<OrcaWakeTiming>;
  log?: (line: string) => void;
}

/** Where the waker finds an agent: the terminal the Orca plugin named, else what the agent's hooks said. */
type WakePlace = OrcaPlace | { terminal: string };

/** A session messages wait for. */
interface Waiting {
  key: string;
  target: SessionRef;
  place: WakePlace;
  /** The artifacts the messages since the last line are about. */
  artifactIds: string[];
  /** When the latest message came. */
  since: number;
  /** How many wakes came, and how many of them a line was typed for. */
  added: number;
  typedFor: number;
  /** When the last line was typed (0: never). */
  typedAt: number;
  /** The row's state at the last read (`missing`: no row), and when it was first seen `done`. */
  state: string | null;
  doneSeenAt: number | null;
  /** How many times Orca refused the line for the messages since the last one typed. */
  refused: number;
}

/** Whether `path` is a folder. */
function isFolder(path: string | null | undefined): path is string {
  try {
    return !!path && existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** `place` for a log line. */
const placeText = (place: WakePlace): string => ('terminal' in place ? `Orca terminal ${place.terminal}` : orcaPlaceText(place));

/** The agent rows of a `worktree ps` result, every workspace's. */
export function orcaAgentRows(result: Record<string, unknown> | null): OrcaAgentRow[] {
  const rows: OrcaAgentRow[] = [];
  for (const worktree of Array.isArray(result?.worktrees) ? result.worktrees : []) {
    for (const agent of Array.isArray(record(worktree)?.agents) ? (record(worktree)!.agents as unknown[]) : []) {
      const row = record(agent);
      if (row && typeof row.paneKey === 'string') rows.push(row as unknown as OrcaAgentRow);
    }
  }
  return rows;
}

/** The leaf of a pane key (what stays when a pane moves to another tab). */
const leafOf = (pane: string): string => pane.slice(pane.indexOf(':') + 1);

/** The row of `pane`: the one with that pane key, else the one with the same leaf. */
export function rowOf(rows: readonly OrcaAgentRow[], pane: string): OrcaAgentRow | null {
  return rows.find((row) => row.paneKey === pane) ?? rows.find((row) => !!orcaPaneKey(row.paneKey) && /-/.test(leafOf(pane)) && leafOf(row.paneKey) === leafOf(pane)) ?? null;
}

/**
 * The row of the chat `chat`: the one Orca addresses by that id or keeps under it (a chat another agent started has an
 * address of its own), else the one whose conversation had it before it was cleared.
 */
export function chatRowOf(rows: readonly OrcaAgentRow[], chat: string): OrcaAgentRow | null {
  return (
    rows.find((row) => row.address === orcaChatAddress(chat) || row.paneKey.startsWith(`structured-agent-session-${chat}:`)) ?? rows.find((row) => row.orcaSessionId === chat) ?? null
  );
}

/** The row of the agent in `place`, or `null`. */
function rowAt(rows: readonly OrcaAgentRow[], place: WakePlace): OrcaAgentRow | null {
  if ('terminal' in place) return rows.find((row) => row.address === place.terminal) ?? null;
  return 'pane' in place ? rowOf(rows, place.pane) : chatRowOf(rows, place.chat);
}

/** Orca's agent kinds whose harness has another name. */
const KIND_HARNESS: Readonly<Record<string, string>> = { claude: 'claude-code', 'claude-agent-teams': 'claude-code' };

/**
 * The harness of the agent a row shows, by Orca's kind of it, when it is one of `known`; else `null` (no kind, or one
 * the daemon has no profile for, so nothing can be said).
 */
export function rowHarness(row: Pick<OrcaAgentRow, 'agentType'>, known: readonly string[]): string | null {
  const kind = typeof row.agentType === 'string' ? row.agentType.toLowerCase() : '';
  if (!kind) return null;
  const harness = KIND_HARNESS[kind] ?? kind;
  return harness !== ORCA_HARNESS && known.includes(harness) ? harness : null;
}

/** Whether Orca took the line: an `ok` envelope whose send was not refused. */
function accepted(ran: HostRunResult): boolean | null {
  const envelope = envelopeOf(ran);
  if (!envelope) return null;
  if (!envelope.ok) return false;
  const send = record(envelope.result?.send) ?? envelope.result;
  return send?.accepted !== false;
}

/** Wakes idle agents in Orca's terminals and chats by a fixed line (see the file's comment). */
export class OrcaWaker {
  readonly #options: OrcaWakerOptions;
  readonly #timing: OrcaWakeTiming;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #pending = new Map<string, Waiting>();
  #timer: unknown = null;
  #dueAt = Infinity;
  #interval: number;
  #running: Promise<void> | null = null;
  /** A wake came while a read ran: the next read comes soon. */
  #soon = false;
  /** This Orca takes `--agent-wait` (an older one does not). */
  #agentWait = true;
  #stopped = false;

  constructor(options: OrcaWakerOptions) {
    this.#options = options;
    this.#timing = { ...ORCA_WAKE_TIMING, ...(options.timing ?? {}) };
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => {});
    this.#interval = this.#timing.firstMs;
  }

  /** The environment the command line is found by and runs with. */
  get #env(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  /**
   * Orca's command line for these sessions, or `null`: the one found on this computer, else the one of the Orca app
   * whose plugin attached one of them (installed where the daemon does not look). `OPEN_ARTIFACTS_ORCA` decides alone.
   */
  #program(targets: Iterable<SessionRef>): string | null {
    const found = this.#options.program ? this.#options.program() : orcaProgram(this.#env);
    if (found || this.#env.OPEN_ARTIFACTS_ORCA !== undefined) return found;
    for (const target of targets) {
      const cli = this.#app(target)?.cli;
      if (cli && existsSync(cli)) return cli;
    }
    return null;
  }

  #app(target: SessionRef): OrcaApp | null {
    return this.#options.app?.(target) ?? null;
  }

  /** Where the session's agent is: the terminal the Orca plugin names now, else what its hooks said. */
  #placeOf(target: SessionRef): WakePlace | null {
    const terminal = this.#app(target)?.terminal;
    return terminal ? { terminal } : this.#options.placeOf(target);
  }

  #workspaceOf(target: SessionRef): string | null {
    return (this.#options.workspaceOf ? this.#options.workspaceOf(target) : target.workspace) || null;
  }

  /**
   * Whether waking is on for the session's agent in `place`. The person's `off`, here (`orca.wakeIdleAgents`) or in the
   * Orca plugin, is `off`. `on` is, and `auto` (the default) where they expect it: where the Orca plugin has the
   * session and its switch is on; in any chat; and in a terminal when they are not at this computer's screen (it has
   * none, or its Orca is a server, seen from a paired desktop). A terminal at a screen, with no plugin, is `screen`: a
   * line may land in what the person types there, so it takes their word.
   */
  #mode(target: SessionRef, place: WakePlace): 'on' | 'off' | 'screen' {
    const mode = this.#options.settings()?.wakeIdleAgents ?? 'auto';
    const app = this.#app(target);
    if (mode === 'off' || app?.wake === false) return 'off';
    if (mode === 'on' || app || 'chat' in place) return 'on';
    const screen = this.#options.screen ? this.#options.screen() : hasScreen(process.platform, this.#env);
    return !screen || this.#options.server?.() === true ? 'on' : 'screen';
  }

  /** The sessions messages wait for, by key (tests). */
  get pending(): ReadonlyMap<string, Readonly<Waiting>> {
    return this.#pending;
  }

  /**
   * Whether the waker takes this session's wake instead of the profile's nudge: waking is on, Orca's command line is
   * here, the session is in an Orca pane or chat and has a folder, and nothing else wakes its harness (Claude Code).
   */
  claims(target: SessionRef): boolean {
    if (this.#stopped || !target.session || WOKEN_ELSEWHERE.has(target.harness)) return false;
    const key = sessionKeyOf(target);
    const place = this.#placeOf(target);
    if (!key || !place) return false;
    const mode = this.#mode(target, place);
    if (mode === 'off') return false;
    const where = `${key} is in an Orca ${'chat' in place ? 'chat' : 'terminal'}`;
    if (mode === 'screen') {
      this.#log(`orca wake: ${where}; not woken there, as this computer has a screen and no Orca plugin says to (orca.wakeIdleAgents is auto)`);
      return false;
    }
    if (!this.#program([target])) {
      this.#log(`orca wake: ${where}, but Orca's command line was not found (or OPEN_ARTIFACTS_ORCA is off)`);
      return false;
    }
    if (!this.#workspaceOf(target)) {
      this.#log(`orca wake: ${where}, but its folder is not known`);
      return false;
    }
    return true;
  }

  /** A wake for a session {@link claims} took went to its inbox: the line is sent once its agent is idle. */
  add(target: SessionRef, payload: Pick<WakePayload, 'artifactId'>): void {
    const key = sessionKeyOf(target);
    const place = this.#placeOf(target);
    if (this.#stopped || !key || !place) return;
    const now = this.#now();
    let entry = this.#pending.get(key);
    if (!entry) {
      entry = { key, target, place, artifactIds: [], since: now, added: 0, typedFor: 0, typedAt: 0, state: null, doneSeenAt: null, refused: 0 };
      this.#pending.set(key, entry);
      this.#log(`orca wake: ${key} is in the ${placeText(place)}; its agent gets a line once it is idle`);
    }
    entry.target = target;
    entry.place = place;
    entry.since = now;
    entry.added += 1;
    if (payload.artifactId && !entry.artifactIds.includes(payload.artifactId)) entry.artifactIds.push(payload.artifactId);
    this.#interval = this.#timing.firstMs;
    if (this.#running) this.#soon = true;
    else this.#schedule(this.#app(target)?.idle ? Math.min(this.#timing.soonMs, this.#timing.firstMs) : this.#timing.firstMs);
  }

  /**
   * The Orca plugin attached the session (its first time, again after either went away, or because the person changed a
   * setting there) and messages about `artifactIds` wait in its inbox: they get a line too. One it waits for already
   * only gets a read sooner, never a second line for the same messages.
   */
  attached(target: SessionRef, artifactIds: readonly string[]): void {
    const key = sessionKeyOf(target);
    if (!key || this.#options.waiting(target) === 0) return;
    if (this.#pending.has(key)) this.idle(target);
    else if (this.claims(target)) for (const artifactId of artifactIds.length ? artifactIds : [undefined]) this.add(target, { artifactId } as Pick<WakePayload, 'artifactId'>);
  }

  /** The Orca plugin says the session's agent is not working: when messages wait for it, Orca is read once it settled. */
  idle(target: SessionRef): void {
    if (!this.#pending.has(sessionKeyOf(target) ?? '')) return;
    this.#interval = this.#timing.firstMs;
    if (this.#running) this.#soon = true;
    else this.#schedule(Math.min(this.#timing.settleMs + this.#timing.soonMs, this.#timing.firstMs));
  }

  /**
   * The person asked for the line now, about messages of `artifactIds`: sent whatever the switches say, but never to an
   * agent that is not idle.
   */
  async wakeNow(target: SessionRef, artifactIds: readonly string[] = []): Promise<SessionWakeResult> {
    // After the read that runs now: two never send to one agent at once.
    while (this.#running) await this.#running;
    let result: SessionWakeResult = { ok: false, reason: 'unavailable' };
    if (this.#stopped) return result;
    this.#work(async () => {
      result = await this.#ask(target, artifactIds);
    });
    await this.#running;
    return result;
  }

  async #ask(target: SessionRef, artifactIds: readonly string[]): Promise<SessionWakeResult> {
    const key = sessionKeyOf(target);
    if (!key || this.#options.waiting(target) === 0) return { ok: false, reason: 'empty' };
    const program = this.#program([target]);
    if (!program) return { ok: false, reason: 'unavailable' };
    const run = this.#runner(program);
    const cwd = this.#cwdOf(target);
    const result = await this.#list(run, cwd);
    if (!result) return { ok: false, reason: 'unavailable' };
    // Its hook may have taken them while Orca answered.
    if (this.#options.waiting(target) === 0) return { ok: false, reason: 'empty' };
    const { place, row } = this.#locate(target, orcaAgentRows(result));
    if (!place || !row || this.#another(target, row)) return { ok: false, reason: 'gone' };
    if (row.state !== 'done') return { ok: false, reason: row.state === 'working' || row.state === 'blocked' ? row.state : 'waiting' };
    if (!this.#open(place, row)) return { ok: false, reason: 'waiting' };
    const sent = await this.#line(target, place, row, artifactIds, cwd, run);
    if (sent.took === false) {
      this.#log(`orca wake: Orca did not take the line the person asked for, for ${key}: ${saidBy(sent.ran) || 'it was refused'}`);
      return { ok: false, reason: 'refused' };
    }
    const entry = this.#pending.get(key);
    if (entry) this.#typed(entry, entry.added);
    this.#log(`orca wake: ${sent.did} the wake line for ${key}, as the person asked`);
    return { ok: true };
  }

  /** The read that runs now, if any (tests). */
  flush(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  /** Stops: no more reads, nothing waits. */
  stop(): void {
    this.#stopped = true;
    this.#unschedule();
    this.#pending.clear();
  }

  #unschedule(): void {
    if (this.#timer !== null) (this.#options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)))(this.#timer);
    this.#timer = null;
    this.#dueAt = Infinity;
  }

  /** The next read in `ms`, unless one is due sooner. */
  #schedule(ms: number): void {
    if (this.#stopped || !this.#pending.size) return;
    const at = this.#now() + ms;
    if (this.#timer !== null && this.#dueAt <= at) return;
    this.#unschedule();
    this.#dueAt = at;
    const fire = (): void => {
      this.#timer = null;
      this.#dueAt = Infinity;
      if (this.#running) this.#soon = true;
      else this.#work(() => this.#tick());
    };
    if (this.#options.setTimer) this.#timer = this.#options.setTimer(fire, ms);
    else {
      const timer = setTimeout(fire, ms);
      timer.unref?.();
      this.#timer = timer;
    }
  }

  /** Runs `work` (a read, or a line the person asked for), then schedules the next read. */
  #work(work: () => Promise<void>): void {
    this.#running = work()
      .catch((error: unknown) => this.#log(`orca wake: ${(error as Error)?.message ?? error}`))
      .finally(() => {
        this.#running = null;
        if (this.#soon) this.#interval = this.#timing.firstMs;
        this.#soon = false;
        this.#schedule(this.#interval);
      });
  }

  #runner(program: string): ReturnType<typeof orcaRunner> {
    return orcaRunner(program, { ...(this.#options.run ? { run: this.#options.run } : {}), env: this.#env });
  }

  /** The session's folder to run Orca's command line in, when it is there. */
  #cwdOf(target: SessionRef): string | undefined {
    const folder = this.#workspaceOf(target);
    return isFolder(folder) ? folder : undefined;
  }

  /** What `orca worktree ps` answers now, or `null` (said in the log). */
  async #list(run: ReturnType<typeof orcaRunner>, cwd: string | undefined): Promise<Record<string, unknown> | null> {
    const ps = (wait: boolean): Promise<HostRunResult> =>
      run(['worktree', 'ps', '--json', ...(wait ? ['--agent-wait'] : []), '--limit', String(ORCA_PS_LIMIT)], { ...(cwd ? { cwd } : {}), timeoutMs: this.#timing.psTimeoutMs });
    let listed = await ps(this.#agentWait);
    if (this.#agentWait && unknownFlag(listed, 'agent-wait')) {
      this.#agentWait = false;
      this.#log('orca wake: this Orca does not know --agent-wait; its agents\' states alone say when one is idle');
      listed = await ps(false);
    }
    const envelope = envelopeOf(listed);
    if (envelope?.ok) return envelope.result ?? {};
    this.#log(`orca wake: orca worktree ps: ${saidBy(listed)}`);
    return null;
  }

  /** Where the session's agent is and its row: the terminal the Orca plugin names, else (no row there) what its hooks said. */
  #locate(target: SessionRef, rows: readonly OrcaAgentRow[]): { place: WakePlace | null; row: OrcaAgentRow | null } {
    const place = this.#placeOf(target);
    const row = place && rowAt(rows, place);
    if (!place || row || !('terminal' in place)) return { place, row };
    const hooks = this.#options.placeOf(target);
    const other = hooks && rowAt(rows, hooks);
    return other ? { place: hooks, row: other } : { place, row: null };
  }

  /** Forgets a session, saying why. */
  #forget(entry: Waiting, why: string): void {
    this.#pending.delete(entry.key);
    this.#log(`orca wake: ${entry.key} ${why}`);
  }

  /** One read of Orca's agents, and a line for each session whose agent is idle. */
  async #tick(): Promise<void> {
    const now = this.#now();
    for (const entry of [...this.#pending.values()]) {
      const place = this.#placeOf(entry.target);
      if (this.#mode(entry.target, place ?? entry.place) !== 'on') this.#forget(entry, 'is no longer woken there (orca.wakeIdleAgents)');
      else if (this.#options.waiting(entry.target) === 0) this.#forget(entry, 'took its messages');
      else if (now - entry.since >= this.#timing.forgetMs) this.#forget(entry, 'waited 24 hours; its messages stay in its inbox');
      else if (!place) this.#forget(entry, 'left Orca; its messages stay in its inbox');
      else entry.place = place;
    }
    if (!this.#pending.size) return;
    const targets = [...this.#pending.values()].map((entry) => entry.target);
    const program = this.#program(targets);
    if (!program) {
      for (const entry of [...this.#pending.values()]) this.#forget(entry, "is not woken there: Orca's command line is gone");
      return;
    }
    const run = this.#runner(program);
    const result = await this.#list(run, targets.map((target) => this.#cwdOf(target)).find(Boolean));
    if (!result) {
      this.#interval = Math.min(this.#interval * 2, this.#timing.maxMs);
      return;
    }
    const rows = orcaAgentRows(result);
    let changed = false;
    for (const entry of [...this.#pending.values()]) {
      if (this.#stopped) return;
      // Its hook may have taken them while Orca answered, or while the line for the session before this one went.
      if (this.#options.waiting(entry.target) === 0) {
        this.#forget(entry, 'took its messages');
        continue;
      }
      const { place, row } = this.#locate(entry.target, rows);
      if (place) entry.place = place;
      const state = row ? String(row.state ?? 'unknown') : 'missing';
      if (state !== entry.state) {
        changed = true;
        entry.doneSeenAt = state === 'done' ? now : null;
        if (state === 'missing' && result.truncated === true) this.#log(`orca wake: the ${placeText(entry.place)} of ${entry.key} is not among the agents Orca listed (it listed only some)`);
      }
      entry.state = state;
      if (row && this.#another(entry.target, row)) {
        this.#forget(entry, `is no longer the agent in the ${placeText(entry.place)} (a ${row.agentType} agent is); its messages stay in its inbox`);
        continue;
      }
      if (row && this.#ready(entry, row, now)) await this.#send(entry, row, run);
    }
    this.#interval = changed ? this.#timing.firstMs : Math.min(this.#interval * 2, this.#timing.maxMs);
  }

  /**
   * Whether another kind of agent runs in the session's pane or chat now: the session's own ended there and another
   * started (one without an Open Artifacts hook, which would have taken the place). Not for an `orca` session, which is the pane.
   */
  #another(target: SessionRef, row: OrcaAgentRow): boolean {
    if (target.harness === ORCA_HARNESS) return false;
    const harness = rowHarness(row, (this.#options.harnesses ?? profiledHarnesses)());
    return !!harness && harness !== target.harness;
  }

  /** Whether a line can go there now: Orca addresses the agent, and sees it wait at no prompt. */
  #open(place: WakePlace, row: OrcaAgentRow): boolean {
    // A chat is addressed by its id, which its agent's hook said; a terminal by what Orca says here.
    if (!('chat' in place) && (typeof row.address !== 'string' || !ADDRESS.test(row.address))) return false;
    if (row.hasLivePty === false) return false;
    // Null: Orca looked and saw no wait; absent: not looked at (an older Orca). Anything else is a wait.
    return row.agentWait === null || row.agentWait === undefined;
  }

  /** Whether the line goes now: messages came since the last line, and the agent is idle, not at a prompt, and has been for a moment. */
  #ready(entry: Waiting, row: OrcaAgentRow, now: number): boolean {
    if (entry.added <= entry.typedFor || row.state !== 'done' || !this.#open(entry.place, row)) return false;
    const started = typeof row.stateStartedAt === 'number' && Number.isFinite(row.stateStartedAt) && row.stateStartedAt <= now ? row.stateStartedAt : entry.doneSeenAt;
    return started !== null && now - started >= this.#timing.settleMs;
  }

  /**
   * Types the line into the agent's terminal, or sends it to its chat. `took`: whether Orca took it, `null` when it gave
   * no answer to read (the line may have gone in).
   */
  async #line(target: SessionRef, place: WakePlace, row: OrcaAgentRow, artifactIds: readonly string[], cwd: string | undefined, run: ReturnType<typeof orcaRunner>): Promise<{ took: boolean | null; ran: HostRunResult; name: string; did: string }> {
    const hooked = (this.#options.hasHooks ?? hasHooks)(target.harness);
    const text = hooked ? (this.#app(target)?.line ?? wakeLine(this.#options.settings()?.wakeLine)) : toolLine(artifactIds.length === 1 ? artifactIds[0] : null);
    const command =
      'chat' in place
        ? { name: 'agent send', did: 'sent', args: ['agent', 'send', '--id', orcaChatAddress(place.chat), '--text', text, '--json'] }
        : { name: 'terminal send', did: 'typed', args: ['terminal', 'send', '--terminal', row.address!, '--text', text, '--enter', '--json'] };
    const ran = await run(command.args, { ...(cwd ? { cwd } : {}), timeoutMs: this.#timing.sendTimeoutMs });
    return { took: accepted(ran), ran, name: command.name, did: command.did };
  }

  /** The line went for the first `added` wakes of `entry`. */
  #typed(entry: Waiting, added: number): void {
    entry.typedFor = added;
    entry.typedAt = this.#now();
    entry.artifactIds = [];
    entry.refused = 0;
  }

  /** Sends the line for `entry`, and keeps what came of it. */
  async #send(entry: Waiting, row: OrcaAgentRow, run: ReturnType<typeof orcaRunner>): Promise<void> {
    const added = entry.added;
    const { took, ran, name, did } = await this.#line(entry.target, entry.place, row, entry.artifactIds, this.#cwdOf(entry.target), run);
    if (took) {
      this.#typed(entry, added);
      this.#log(`orca wake: ${did} the wake line for ${entry.key}`);
    } else if (took === null) {
      // No answer to read (it timed out): the line may have gone in, and is not sent again.
      this.#typed(entry, added);
      this.#log(`orca wake: orca ${name} for ${entry.key} gave no answer (${saidBy(ran)}); not ${did} again`);
    } else {
      entry.refused += 1;
      const last = entry.refused >= SEND_TRIES;
      if (last) this.#typed(entry, added);
      this.#log(`orca wake: Orca did not take the wake line for ${entry.key}: ${saidBy(ran) || 'it was refused'}${last ? '; not tried again for these messages' : ''}`);
    }
  }
}
