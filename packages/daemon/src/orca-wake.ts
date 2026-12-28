/**
 * Waking an idle agent in an Orca terminal or chat, from the daemon, where no Orca plugin does it: for the agents of a
 * Remote Orca Server (`orca-ide serve` on a computer without a screen), which runs no plugins, and for chats anywhere
 * (`plugins/orca` wakes the agents on the person's own computer, but can type into terminals only).
 *
 * A session is in Orca when its hooks said so (`open-artifacts hook` sends the terminal's pane, Orca's `ORCA_PANE_KEY`,
 * or the chat, `ORCA_AGENT_SESSION_ID`; kept with the session in `sessions.json`), or when it is an `orca` session,
 * whose id is the pane key. When a message from a page lands in such a session's inbox and nothing took it live, the
 * wake router asks for a nudge; the daemon gives it to {@link OrcaWaker} instead of the profile's nudge when
 * {@link OrcaWaker.claims} says so, and the waker:
 *
 * 1. remembers the session while messages wait for it, and reads Orca's agents (`orca worktree ps --json --agent-wait
 *    --limit 10000`, one run for every session that waits) about 3 seconds later, then less often while nothing
 *    changes, up to every 30 seconds;
 * 2. types one fixed line into the agent's terminal (`orca terminal send --terminal <address> --text <line> --enter
 *    --json`), or sends it to the agent's chat (`orca agent send --id orca_session_id:<chat> --text <line> --json`:
 *    `terminal send` takes no chat), once its row is `done` (idle) and has been for {@link ORCA_WAKE_TIMING}`.settleMs`,
 *    so the agent's Stop hook can take the messages first. Never while it is `working`, `blocked` or `waiting`, or Orca
 *    sees it waiting at a prompt (`agentWait`): the line could answer a permission prompt, and a working chat would
 *    queue it for a turn with nothing to do. No row for the pane or chat: nothing is sent;
 * 3. sends the line at most once for the messages that came since the last one; forgets the session when its inbox is empty
 *    (it took them), when it left Orca (a hook without a pane or chat), or after 24 hours.
 *
 * The line is fixed, never page text: agents with Open Artifacts hooks get the `orca.wakeLine` setting's line (their
 * hook hands them the messages at the start of the turn); the others (`orca`) a line that names the tool call that
 * hands them over. Claude Code sessions are never claimed: its own plugin's monitor wakes them.
 *
 * The commands run as `orca-cli.ts` runs them: no shell, each value one argument, without the variables of the
 * terminal that started the daemon. `OPEN_ARTIFACTS_ORCA=off` turns them all off.
 */

import { existsSync, statSync } from 'node:fs';
import { hasScreen, type OrcaSettings, type SessionRef, type WakePayload } from '@openartifactsai/protocol';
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

/** {@link OrcaWaker}'s options: everything outside it, so the tests run it with a fake Orca and a fake clock. */
export interface OrcaWakerOptions {
  /** The `orca` settings now. */
  settings: () => OrcaSettings | undefined;
  /** The Orca pane or chat the session is in, or `null`. */
  placeOf: (target: SessionRef) => OrcaPlace | null;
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

/** A session messages wait for. */
interface Waiting {
  key: string;
  target: SessionRef;
  place: OrcaPlace;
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

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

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

  /** Orca's command line, or `null`. */
  #program(): string | null {
    return this.#options.program ? this.#options.program() : orcaProgram(this.#options.env ?? process.env);
  }

  #workspaceOf(target: SessionRef): string | null {
    return (this.#options.workspaceOf ? this.#options.workspaceOf(target) : target.workspace) || null;
  }

  /**
   * Whether waking is on for an agent in `place`: `orca.wakeIdleAgents` `on`, or `auto` (the default) where nothing else
   * can do it. That is any chat, as the Orca plugin types into terminals only, and a terminal when the person is not at
   * this computer's screen: it has none, or its Orca is a server, seen from a paired desktop.
   */
  #mode(place: OrcaPlace): 'on' | 'off' | 'screen' {
    const mode = this.#options.settings()?.wakeIdleAgents ?? 'auto';
    if (mode === 'on' || mode === 'off') return mode;
    if ('chat' in place) return 'on';
    const screen = this.#options.screen ? this.#options.screen() : hasScreen(process.platform, this.#options.env ?? process.env);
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
    const place = this.#options.placeOf(target);
    if (!key || !place) return false;
    const mode = this.#mode(place);
    if (mode === 'off') return false;
    const where = `${key} is in an Orca ${'pane' in place ? 'terminal' : 'chat'}`;
    if (mode === 'screen') {
      this.#log(`orca wake: ${where}; not woken there, as this computer has a screen and its Orca is not a server (orca.wakeIdleAgents is auto)`);
      return false;
    }
    if (!this.#program()) {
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
    const place = this.#options.placeOf(target);
    if (this.#stopped || !key || !place) return;
    const now = this.#now();
    let entry = this.#pending.get(key);
    if (!entry) {
      entry = { key, target, place, artifactIds: [], since: now, added: 0, typedFor: 0, typedAt: 0, state: null, doneSeenAt: null, refused: 0 };
      this.#pending.set(key, entry);
      this.#log(`orca wake: ${key} is in the ${orcaPlaceText(place)}; its agent gets a line once it is idle`);
    }
    entry.target = target;
    entry.place = place;
    entry.since = now;
    entry.added += 1;
    if (payload.artifactId && !entry.artifactIds.includes(payload.artifactId)) entry.artifactIds.push(payload.artifactId);
    this.#interval = this.#timing.firstMs;
    if (this.#running) this.#soon = true;
    else this.#schedule(this.#timing.firstMs);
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
      this.#running = this.#tick()
        .catch((error: unknown) => this.#log(`orca wake: ${(error as Error)?.message ?? error}`))
        .finally(() => {
          this.#running = null;
          if (this.#soon) this.#interval = this.#timing.firstMs;
          this.#soon = false;
          this.#schedule(this.#interval);
        });
    };
    if (this.#options.setTimer) this.#timer = this.#options.setTimer(fire, ms);
    else {
      const timer = setTimeout(fire, ms);
      timer.unref?.();
      this.#timer = timer;
    }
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
      const place = this.#options.placeOf(entry.target);
      if (this.#mode(place ?? entry.place) !== 'on') this.#forget(entry, 'is no longer woken there (orca.wakeIdleAgents)');
      else if (this.#options.waiting(entry.target) === 0) this.#forget(entry, 'took its messages');
      else if (now - entry.since >= this.#timing.forgetMs) this.#forget(entry, 'waited 24 hours; its messages stay in its inbox');
      else if (!place) this.#forget(entry, 'left Orca; its messages stay in its inbox');
      else entry.place = place;
    }
    if (!this.#pending.size) return;
    const program = this.#program();
    if (!program) {
      for (const entry of [...this.#pending.values()]) this.#forget(entry, "is not woken there: Orca's command line is gone");
      return;
    }
    const run = orcaRunner(program, { ...(this.#options.run ? { run: this.#options.run } : {}), env: this.#options.env ?? process.env });
    const cwdOf = (entry: Waiting): string | undefined => {
      const folder = this.#workspaceOf(entry.target);
      return isFolder(folder) ? folder : undefined;
    };
    const cwd = [...this.#pending.values()].map(cwdOf).find(Boolean);
    const ps = (wait: boolean): Promise<HostRunResult> =>
      run(['worktree', 'ps', '--json', ...(wait ? ['--agent-wait'] : []), '--limit', String(ORCA_PS_LIMIT)], { ...(cwd ? { cwd } : {}), timeoutMs: this.#timing.psTimeoutMs });
    let listed = await ps(this.#agentWait);
    if (this.#agentWait && unknownFlag(listed, 'agent-wait')) {
      this.#agentWait = false;
      this.#log('orca wake: this Orca does not know --agent-wait; its agents\' states alone say when one is idle');
      listed = await ps(false);
    }
    const envelope = envelopeOf(listed);
    if (!envelope?.ok) {
      this.#log(`orca wake: orca worktree ps: ${saidBy(listed)}`);
      this.#interval = Math.min(this.#interval * 2, this.#timing.maxMs);
      return;
    }
    const rows = orcaAgentRows(envelope.result);
    let changed = false;
    for (const entry of [...this.#pending.values()]) {
      if (this.#stopped) return;
      const row = 'pane' in entry.place ? rowOf(rows, entry.place.pane) : chatRowOf(rows, entry.place.chat);
      const state = row ? String(row.state ?? 'unknown') : 'missing';
      if (state !== entry.state) {
        changed = true;
        entry.doneSeenAt = state === 'done' ? now : null;
        if (state === 'missing' && envelope.result?.truncated === true) this.#log(`orca wake: the ${orcaPlaceText(entry.place)} of ${entry.key} is not among the agents Orca listed (it listed only some)`);
      }
      entry.state = state;
      if (row && this.#another(entry, row)) {
        this.#forget(entry, `is no longer the agent in the ${orcaPlaceText(entry.place)} (a ${row.agentType} agent is); its messages stay in its inbox`);
        continue;
      }
      if (row && this.#ready(entry, row, now)) await this.#send(entry, row, cwdOf(entry), run);
    }
    this.#interval = changed ? this.#timing.firstMs : Math.min(this.#interval * 2, this.#timing.maxMs);
  }

  /**
   * Whether another kind of agent runs in the session's pane or chat now: the session's own ended there and another
   * started (one without an Open Artifacts hook, which would have taken the place). Not for an `orca` session, which is the pane.
   */
  #another(entry: Waiting, row: OrcaAgentRow): boolean {
    if (entry.target.harness === ORCA_HARNESS) return false;
    const harness = rowHarness(row, (this.#options.harnesses ?? profiledHarnesses)());
    return !!harness && harness !== entry.target.harness;
  }

  /** Whether the line goes now: messages came since the last line, and the agent is idle, not at a prompt, and has been for a moment. */
  #ready(entry: Waiting, row: OrcaAgentRow, now: number): boolean {
    if (entry.added <= entry.typedFor || row.state !== 'done') return false;
    // A chat is addressed by its id, which its agent's hook said; a terminal by what Orca says here.
    if ('pane' in entry.place && (typeof row.address !== 'string' || !ADDRESS.test(row.address))) return false;
    if (row.hasLivePty === false) return false;
    // Null: Orca looked and saw no wait; absent: not looked at (an older Orca). Anything else is a wait.
    if (row.agentWait !== null && row.agentWait !== undefined) return false;
    const started = typeof row.stateStartedAt === 'number' && Number.isFinite(row.stateStartedAt) && row.stateStartedAt <= now ? row.stateStartedAt : entry.doneSeenAt;
    return started !== null && now - started >= this.#timing.settleMs;
  }

  /** Types the line into the agent's terminal, or sends it to its chat. */
  async #send(entry: Waiting, row: OrcaAgentRow, cwd: string | undefined, run: ReturnType<typeof orcaRunner>): Promise<void> {
    const hooked = (this.#options.hasHooks ?? hasHooks)(entry.target.harness);
    const text = hooked ? wakeLine(this.#options.settings()?.wakeLine) : toolLine(entry.artifactIds.length === 1 ? entry.artifactIds[0] : null);
    const added = entry.added;
    const command =
      'pane' in entry.place
        ? { name: 'terminal send', did: 'typed', args: ['terminal', 'send', '--terminal', row.address!, '--text', text, '--enter', '--json'] }
        : { name: 'agent send', did: 'sent', args: ['agent', 'send', '--id', orcaChatAddress(entry.place.chat), '--text', text, '--json'] };
    const ran = await run(command.args, { ...(cwd ? { cwd } : {}), timeoutMs: this.#timing.sendTimeoutMs });
    const took = accepted(ran);
    const typed = (): void => {
      entry.typedFor = added;
      entry.typedAt = this.#now();
      entry.artifactIds = [];
      entry.refused = 0;
    };
    if (took) {
      typed();
      this.#log(`orca wake: ${command.did} the wake line for ${entry.key}`);
    } else if (took === null) {
      // No answer to read (it timed out): the line may have gone in, and is not sent again.
      typed();
      this.#log(`orca wake: orca ${command.name} for ${entry.key} gave no answer (${saidBy(ran)}); not ${command.did} again`);
    } else {
      entry.refused += 1;
      const last = entry.refused >= SEND_TRIES;
      if (last) typed();
      this.#log(`orca wake: Orca did not take the wake line for ${entry.key}: ${saidBy(ran) || 'it was refused'}${last ? '; not tried again for these messages' : ''}`);
    }
  }
}
