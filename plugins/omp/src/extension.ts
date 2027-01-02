/**
 * Open Artifacts in OMP: an L3 adapter over the Harness API, through `@openartifactsai/harness-kit`.
 *
 * - The Artifact, ArtifactData and ArtifactComments tools, registered as OMP tools with the daemon's own schemas and
 *   `loadMode: 'essential'` (OMP hides extension tools at the bottom of its tool list otherwise). A call names its
 *   session (`caller`), so the artifacts it makes belong to this OMP session. A daemon error fails the call (OMP shows
 *   it as an error), with the whole answer as its text; Esc cancels the wait.
 * - On demand, unless `loading` or `OPEN_ARTIFACTS_LOADING` says `always`: a session starts with a short text and one
 *   small tool, `open_artifacts`, and gets those three when it first needs them (`src/on-demand.ts`).
 * - Comments and edit requests from artifact pages wake this session: the owner's words become a user message, which
 *   starts a turn when OMP is idle and is steered into the running turn otherwise; a collaborator's or the system's
 *   become a custom message the model reads (never a user message), the same way. What waited in the session's inbox
 *   comes the same way when the session attaches (a resumed session gets what came while it was away).
 * - The always-on Open Artifacts prompt, added to the system prompt on `before_agent_start` (OMP takes the event's
 *   returned prompt, not a section of it); the `open-artifacts` skill, written into this package's `skills/` folder
 *   (not in a source checkout, where that file is tracked), which OMP scans as an extension package (it does not fire
 *   `resources_discover`); `/open-artifacts <type or template> <what to make>` with the installed types and templates
 *   as completions, which sends the skill and the request as one user message (OMP does not expand prompt templates in
 *   `sendUserMessage`).
 * - The session's state (`running` / `idle`) and the files OMP's own `write` and `edit` tools wrote (`agent.wrote`), so
 *   open pages follow at once.
 * - Pages asking a model for text (`sample.create`), answered with OMP's models and auth, outside the session's
 *   conversation (`src/sample.ts`).
 *
 * The daemon is only started by a tool call: a session that never makes an artifact starts nothing. When a daemon
 * already runs, the session connects at start so comments reach it.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adoptLegacyEnv, createHarness, installSkill, localSkill, pluginOff, readDaemon, renderSkill, toolLoading, type Harness, type InstallSkillOptions } from '@openartifactsai/harness-kit';
import { AGENT_PROMPT, needsArtifactTools, sessionPrompt, shortToolDefinitions, TOOL_DEFINITIONS, toolCallContent, type CommandEntry, type SessionParams, type ToolCallResult, type ToolDefinition, type ToolLoading, type WakeDeliverParams, type WakeDeliverStatus } from '@openartifactsai/protocol';
import { onDemand } from './on-demand.ts';
import type { OmpAgentEndEvent, OmpAi, OmpCompletion, OmpContext, OmpExtensionAPI, OmpTextContent, OmpToolResult } from './omp.ts';
import { hostRuntime } from './runtime.ts';
import { hostAi, ompSample } from './sample.ts';

/** The harness name: the daemon's profile `omp` (packages/daemon/harnesses/omp.json). */
export const HARNESS = 'omp';
/** What pages call the agent. */
export const AGENT_NAME = 'OMP';
/** The command, and the skill's name. */
export const COMMAND = 'open-artifacts';
/** The `customType` of the messages this extension puts in a session. */
export const MESSAGE_TYPE = 'open-artifacts';

/** How the skill reads for OMP: the entry form (`quickstart` answers the steps), native tools, and pages shown in the computer's browser (OMP has no page view). */
const SKILL: Omit<InstallSkillOptions, 'dir' | 'force'> = { command: COMMAND, form: 'entry', agentName: AGENT_NAME, tools: 'native', opens: 'system' };

/**
 * OMP's profile, also reported in `hello`: a daemon that does not ship `harnesses/omp.json` (an older one already
 * running) keeps it, so it still knows OMP's commands by their variables and refuses the person's commands there.
 */
export const PROFILE = {
  title: 'OMP',
  level: 'L3',
  entry: 'harness-api',
  plugin: 'omp-open-artifacts',
  sessionEnv: 'OMP_BASH_SESSION',
  markers: ['OMP_BASH_SESSION'],
  wake: ['live', 'inbox'],
  open: 'browser',
} as const;

/** Options of {@link openArtifacts}, for tests and hosts that embed OMP. */
export interface OpenArtifactsOmpOptions {
  /** The Open Artifacts home (default `$OPEN_ARTIFACTS_HOME`, else `~/.agents/open-artifacts`). */
  home?: string;
  /** The runtime this package carries (default {@link hostRuntime}); `null`: none, the kit finds one. */
  runtime?: { dir: string; version: string } | null;
  /**
   * Where the skill is written (default {@link defaultSkillsDir}: this package's `skills/`, which OMP scans as an
   * extension package); `null`: nowhere, OMP lists the skill this package ships.
   */
  skillsDir?: string | null;
  /** When a session gets the artifact tools (default `OPEN_ARTIFACTS_LOADING`, else `on-demand`). */
  loading?: ToolLoading;
  /**
   * How long a message given to OMP may take to be refused before it counts as taken (default 1000 ms). OMP's
   * `sendUserMessage` may settle only when the turn it starts ends, far past the daemon's wait for a wake's answer.
   */
  refusalWindowMs?: number;
  /** Diagnostic log (default: stderr when `OMP_OPEN_ARTIFACTS_DEBUG` is set). */
  log?: (line: string) => void;
  /** OMP's model library, which pages' model rounds call (default: the one OMP serves, `@oh-my-pi/pi-ai`). */
  ai?: () => Promise<OmpAi>;
}

/** A path as OMP's file tools take it (`@` prefix, `~`), made absolute against the session's folder. */
export function absolutePath(path: string, cwd: string): string {
  const bare = path.startsWith('@') ? path.slice(1) : path;
  if (bare === '~') return homedir();
  if (bare.startsWith('~/')) return join(homedir(), bare.slice(2));
  return resolve(cwd, bare);
}

/**
 * Where the extension writes the skill by default: this package's `skills/`, so OMP lists the daemon's rendering with
 * the installed types. In a source checkout of Open Artifacts (`scripts/build-skill.mjs` at the top of it) that file is
 * tracked and rendered by that script, so it is left alone: `null`.
 */
export function defaultSkillsDir(from: string = import.meta.url): string | null {
  if (existsSync(fileURLToPath(new URL('../../../scripts/build-skill.mjs', from)))) return null;
  return fileURLToPath(new URL('../skills', from));
}

/**
 * The prompt block's tag before the rename: a turn revived from a session of then carries `<open_artifact>` … and is
 * replaced the same way.
 */
const LEGACY_PROMPT_TAG = 'open_artifact';
/** An always-on Open Artifacts prompt: one block, `<open_artifacts>` … `</open_artifacts>` (or the older tag). */
const PROMPT_BLOCK = new RegExp(`^\\s*<(open_artifacts|${LEGACY_PROMPT_TAG})>[\\s\\S]*<\\/\\1>\\s*$`);

/** The system prompt with one Open Artifacts block, `prompt`, at the end (a revived turn already carries one); none when it is empty. */
export function withPrompt(systemPrompt: readonly string[], prompt: string): string[] {
  return [...systemPrompt.filter((block) => !PROMPT_BLOCK.test(block)), ...(prompt ? [prompt] : [])];
}

/**
 * Hands a message to OMP: `false` when OMP refused it within `windowMs`, else `true`. OMP may settle the send only once
 * the turn it started ends, so a later failure is only logged: the message was in the session by then.
 */
async function handedOver(send: () => Promise<void>, windowMs: number, log: (line: string) => void): Promise<boolean> {
  let sent: Promise<void>;
  try {
    sent = Promise.resolve(send());
  } catch (error) {
    log(`open-artifacts send: ${messageOf(error)}`);
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const window = new Promise<'open'>((done) => {
    timer = setTimeout(() => done('open'), windowMs);
  });
  const outcome = await Promise.race([
    sent.then(
      () => 'taken' as const,
      (error: unknown) => {
        log(`open-artifacts send: ${messageOf(error)}`);
        return 'refused' as const;
      },
    ),
    window,
  ]);
  // A refusal after the window is logged by the handler above all the same.
  clearTimeout(timer);
  return outcome !== 'refused';
}

/** The text after the command in a `commands.list` entry (`/open-artifacts slides ` → `slides `). */
function argumentOf(entry: CommandEntry): string {
  return entry.text.replace(/^\/\S+\s*/, '');
}

/** What a completion says beside the name: the title and, for a template, the types it makes. */
function aboutOf(entry: CommandEntry): string {
  return entry.base?.length ? `${entry.title} (template, makes ${entry.base.join(' or ')})` : entry.title;
}

/** Rejects when `signal` aborts first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(new Error('Cancelled.'));
  return new Promise<T>((done, fail) => {
    const onAbort = () => fail(new Error('Cancelled.'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        done(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        fail(error);
      },
    );
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The extension: `export default openArtifacts()` is what OMP loads. */
export function openArtifacts(options: OpenArtifactsOmpOptions = {}): (omp: OmpExtensionAPI) => void {
  return (omp) => setup(omp, options);
}

function setup(omp: OmpExtensionAPI, options: OpenArtifactsOmpOptions): void {
  // Our variables' names from before 0.23 (`OPEN_ARTIFACT_*`) count, as their new ones.
  adoptLegacyEnv();
  // Off in this session (`OPEN_ARTIFACTS_PLUGIN=off`): an app that runs OMP brings Open Artifacts itself.
  if (pluginOff()) return;
  const log = options.log ?? (process.env.OMP_OPEN_ARTIFACTS_DEBUG ? (line: string) => process.stderr.write(`${line}\n`) : () => undefined);
  const skillsDir = options.skillsDir === undefined ? defaultSkillsDir() : options.skillsDir;
  const refusalWindowMs = options.refusalWindowMs ?? 1000;

  /** The session's context, from `session_start` to `session_shutdown`. */
  let ctx: OmpContext | null = null;
  let session: SessionParams = {};
  /** The session ended: nothing connects again. */
  let closed = false;
  /** Whether OMP runs the agent now (`agent_start` … a terminal `agent_end`). */
  let running = false;
  let pending: Promise<Harness> | null = null;
  let harness: Harness | null = null;
  /** The always-on prompt, with the installed types once a daemon answered. */
  let prompt = AGENT_PROMPT;
  /** The skill's body, for `/open-artifacts` (OMP does not expand `/skill:` in a message an extension sends). */
  let skillBody = localSkill(SKILL).body;
  let commands: CommandEntry[] = [];
  let registered = '';
  const loading = toolLoading(options.loading, { warn: (message) => log(`open-artifacts: ${message}`) });
  const short = loading === 'on-demand';
  /** The session's tools until it needs them all; null when it has them from its start, as on an OMP that cannot add tools later. */
  const later = short && omp.getActiveTools && omp.getAllTools && omp.setActiveTools ? onDemand(omp, { prompt: () => prompt }) : null;
  const failedTools = (error: unknown): void => log(`open-artifacts tools: ${messageOf(error)}`);

  // ---- tools ----

  const callerOf = (c: OmpContext): SessionParams => ({ session: c.sessionManager.getSessionId(), workspace: c.cwd });

  const runTool = async (name: string, args: Record<string, unknown>, signal: AbortSignal | undefined, c: OmpContext): Promise<OmpToolResult<ToolCallResult>> => {
    const h = await untilAborted(connect(), signal);
    const result = await untilAborted(h.call(name, args, callerOf(c)), signal);
    const content = (toolCallContent(result).content as OmpTextContent[]) ?? [];
    // OMP shows a thrown error as the failed call's result: the text keeps all the daemon said (a conflict's `current`).
    if (result?.error) throw new Error(content.map((block) => block.text).join('\n\n'));
    return { content, details: result };
  };

  /** Registers the tools, again only when the definitions changed (a daemon of another version). */
  const registerTools = (definitions: ToolDefinition[]): void => {
    const key = JSON.stringify(definitions.map((d) => [d.name, d.description, d.inputSchema]));
    if (key === registered) return;
    registered = key;
    for (const definition of definitions) {
      omp.registerTool({
        name: definition.name,
        label: definition.name,
        description: definition.description,
        parameters: definition.inputSchema,
        loadMode: 'essential',
        ...(later ? { defaultInactive: true } : {}),
        execute: (_id, params, signal, _onUpdate, c) => runTool(definition.name, params ?? {}, signal, c),
      });
    }
    void later?.registered(definitions.map((d) => d.name)).catch(failedTools);
  };
  registerTools(short ? shortToolDefinitions(TOOL_DEFINITIONS) : TOOL_DEFINITIONS);

  // ---- wakes ----

  const wake = async (params: WakeDeliverParams): Promise<WakeDeliverStatus> => {
    if (closed || !ctx) return 'failed';
    if (params.session ? params.session !== session.session : params.workspace && params.workspace !== session.workspace) return 'failed';
    await later?.give().catch(failedTools);
    if (closed || !ctx) return 'failed';
    const idle = ctx.isIdle();
    if (params.source?.from?.kind === 'owner') {
      // The person's own words: a user message, as if typed. Started from idle, OMP may settle the send only when the
      // turn ends, past the daemon's wait: only a refusal within the window is `failed` (the daemon keeps the message).
      const taken = await handedOver(() => (idle ? omp.sendUserMessage(params.text) : omp.sendUserMessage(params.text, { deliverAs: 'steer' })), refusalWindowMs, log);
      if (!taken) return 'failed';
      return idle ? 'resumed' : 'delivered';
    }
    try {
      // A collaborator's or the system's: the model reads it, and it is never taken for the person's words.
      omp.sendMessage(
        { customType: MESSAGE_TYPE, content: params.text, display: true, details: { artifact: params.artifact, source: params.source } },
        { triggerTurn: true, deliverAs: idle ? 'followUp' : 'steer' },
      );
    } catch (error) {
      // A failed answer makes the daemon keep the message in the session's inbox instead of losing it.
      log(`open-artifacts wake: ${messageOf(error)}`);
      return 'failed';
    }
    return idle ? 'resumed' : 'delivered';
  };

  // ---- the connection ----

  /** Attaches a session and gives the daemon back what its wake callback did not take. */
  const attach = async (h: Harness, ref: SessionParams): Promise<void> => {
    const { inbox } = await h.attach({ ...ref, status: running ? 'running' : 'idle', pid: process.pid });
    // The attach took them out of the daemon; what `wake` did not take (a note, say) waits for the next tool call.
    if (inbox.length && h.features.includes('inbox.return')) {
      await h.client
        .request('inbox.return', { session: ref.session ?? null, workspace: ref.workspace ?? null, messages: inbox })
        .catch((error: unknown) => log(`open-artifacts inbox.return: ${messageOf(error)}`));
    }
  };

  /** Tools, prompt, skill and commands as the daemon has them now; each step on its own. */
  const refresh = async (h: Harness): Promise<void> => {
    try {
      registerTools(await h.tools({ short }));
    } catch (error) {
      log(`open-artifacts tools: ${messageOf(error)}`);
    }
    try {
      const { skill } = await renderSkill(h.client, SKILL);
      if (skill.prompt) prompt = skill.prompt;
      skillBody = skill.body;
    } catch (error) {
      log(`open-artifacts prompt: ${messageOf(error)}`);
    }
    if (skillsDir) {
      try {
        await h.installSkill({ dir: skillsDir, ...SKILL });
      } catch (error) {
        log(`open-artifacts skill: ${messageOf(error)}`);
      }
    }
    try {
      commands = await h.commands({ command: COMMAND });
    } catch (error) {
      log(`open-artifacts commands: ${messageOf(error)}`);
    }
  };

  const open = async (): Promise<Harness> => {
    const runtime = options.runtime === undefined ? hostRuntime() : options.runtime;
    // Pages may ask the session's model for text, outside the session's conversation.
    const sample = ompSample(() => ctx, options.ai ?? hostAi);
    const h = await createHarness({
      harness: HARNESS,
      agentName: AGENT_NAME,
      commands: [COMMAND],
      caps: { tools: 'native', wake: { resume: true } },
      profile: { ...PROFILE, markers: [...PROFILE.markers], wake: [...PROFILE.wake] },
      wake,
      log,
      ...(sample ? { sample } : {}),
      ...(options.home ? { home: options.home } : {}),
      ...(runtime ? { runtime } : {}),
    });
    try {
      // `createHarness` keeps trying in the background when its first try failed; this says why it could not.
      await h.ready();
      if (closed) throw new Error('The OMP session ended.');
      await attach(h, session);
    } catch (error) {
      h.close();
      throw error;
    }
    harness = h;
    h.on('state', (state) => {
      if (state === 'connected') void refresh(h);
    });
    await refresh(h);
    return h;
  };

  /** The connection, made once (starting the daemon when none runs); a failure lets the next call try again. */
  const connect = (): Promise<Harness> => {
    if (closed) return Promise.reject(new Error('The OMP session ended.'));
    pending ??= open().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };

  // ---- OMP's events ----

  omp.on('session_start', async (_event, c) => {
    ctx = c;
    session = callerOf(c);
    // Only a daemon that already runs: the session takes the comments made while it was away, and new ones.
    void readDaemon(options.home)
      .then((state) => (state && !closed ? connect() : null))
      .catch((error: unknown) => closed || log(`open-artifacts connect: ${messageOf(error)}`));
    // OMP waits for this before the first turn: a resumed session has its tools in it.
    await later?.begin(c).catch(failedTools);
  });

  omp.on('session_shutdown', () => {
    closed = true;
    ctx = null;
    harness?.close();
    harness = null;
    void pending?.then(
      (h) => h.close(),
      () => undefined,
    );
  });

  omp.on('session_switch', async (_event, c) => {
    if (closed) return;
    // `/new`, `/resume` and `/fork` change the id in place: the connection stays, its attachment moves.
    const previous = session;
    ctx = c;
    session = callerOf(c);
    running = !c.isIdle();
    void pending
      ?.then(async (h) => {
        if (previous.session && previous.session !== session.session) {
          await h.detach(previous).catch((error: unknown) => log(`open-artifacts detach: ${messageOf(error)}`));
        }
        await attach(h, session);
      }, () => undefined)
      .catch((error: unknown) => closed || log(`open-artifacts session switch: ${messageOf(error)}`));
    await later?.begin(c).catch(failedTools);
  });

  omp.on('before_agent_start', async (event, c) => {
    // The tools come before the prompt is made; OMP asks again when they changed what it starts from.
    if (later && needsArtifactTools(event.prompt ?? '')) await later.give().catch(failedTools);
    // OMP takes a replacement prompt from the handler's answer; there is no section list to patch. A revived turn may
    // already carry the block (an older one, before the daemon named the installed types): it is replaced, not repeated.
    // An agent may have only some of the tools (a subagent's own list, the person's settings).
    const active = omp.getActiveTools?.();
    const text = active ? (later?.shortPrompt(c) ?? sessionPrompt(prompt, (name) => active.includes(name))) : prompt;
    return { systemPrompt: withPrompt(event.systemPrompt, text) };
  });

  /**
   * Runs `work` on the connection once it is made, if one is made or being made; never starts one. A call that the
   * session's own shutdown cut off is not an error.
   */
  const onceConnected = (what: string, work: (h: Harness) => Promise<unknown>): void => {
    void pending
      ?.then(work, () => undefined)
      .catch((error: unknown) => closed || log(`open-artifacts ${what}: ${messageOf(error)}`));
  };

  const status = (state: 'running' | 'idle'): void => {
    running = state === 'running';
    onceConnected('status', (h) => h.status(session, state));
  };
  omp.on('agent_start', () => status('running'));
  omp.on('agent_end', (event: OmpAgentEndEvent) => {
    // A loop stop inside a run (`willContinue`) and a wait for background work are not the session settling.
    if (!event.willContinue && !event.awaitingAsyncWork) status('idle');
  });

  omp.on('tool_result', (event, c) => {
    if (event.isError || !['write', 'edit', 'read'].includes(event.toolName)) return;
    const path = event.input?.path;
    if (typeof path !== 'string' || !path) return;
    if (event.toolName === 'read') {
      // The model took up the skill by itself: it sends it to the tools.
      const skill = path.startsWith(`skill://${COMMAND}`) || (skillsDir && absolutePath(path, c.cwd).startsWith(join(resolve(skillsDir), COMMAND)));
      return skill ? later?.give().catch(failedTools) : undefined;
    }
    const paths = [absolutePath(path, c.cwd)];
    const caller = callerOf(c);
    onceConnected('wrote', (h) => h.wrote(paths, caller));
  });

  omp.registerCommand(COMMAND, {
    description: 'Make an Open Artifacts: /open-artifacts <type or template> <what to make>',
    getArgumentCompletions: (prefix) => {
      const items: OmpCompletion[] = commands
        // By the name the line gives it, or its id here: a marketplace's template may be installed under another one.
        .filter((entry) => argumentOf(entry).startsWith(prefix) || entry.type.startsWith(prefix))
        .map((entry) => ({ value: argumentOf(entry), label: argumentOf(entry).trim(), description: aboutOf(entry) }));
      return items.length ? items : null;
    },
    handler: (args, c) => {
      // OMP sends a message without expanding `/skill:`: the skill goes with the request, as Pi's expansion would.
      const text = args.trim() ? `${skillBody}\n\n/${COMMAND} ${args.trim()}` : skillBody;
      // Not awaited: from idle the send may settle only when the turn it starts ends, and the command is done once sent.
      const failed = (error: unknown) => log(`open-artifacts command: ${messageOf(error)}`);
      const send = () => (c.isIdle() ? omp.sendUserMessage(text) : omp.sendUserMessage(text, { deliverAs: 'followUp' }));
      if (later) return void later.give().catch(failedTools).then(send).catch(failed);
      try {
        void Promise.resolve(send()).catch(failed);
      } catch (error) {
        failed(error);
      }
    },
  });
}
