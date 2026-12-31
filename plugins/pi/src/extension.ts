/**
 * Open Artifacts in Pi: an L3 adapter over the Harness API, through `@openartifactsai/harness-kit`.
 *
 * - The Artifact, ArtifactData and ArtifactComments tools, registered as Pi tools with the daemon's own schemas. A call
 *   names its session (`caller`), so the artifacts it makes belong to this Pi session. A daemon error fails the call
 *   (Pi shows it as an error), with the whole answer as its text; Esc cancels the wait.
 * - On demand, unless `loading` or `OPEN_ARTIFACTS_LOADING` says `always`: a session starts with a short text and one
 *   small tool, `open_artifacts`, and gets those three when it first needs them (`src/on-demand.ts`).
 * - Comments and edit requests from artifact pages wake this session: the owner's words become a user message, which
 *   starts a turn when Pi is idle and is steered into the running turn otherwise; a collaborator's or the system's
 *   become a custom message the model reads (never a user message), the same way. What waited in the session's inbox
 *   comes the same way when the session attaches (a resumed session gets what came while it was away).
 * - The always-on Open Artifacts prompt as a section of Pi's system prompt; the `open-artifacts` skill, rendered for Pi,
 *   through `resources_discover`; `/open-artifacts <type or template> <what to make>` with the installed types and
 *   templates as completions.
 * - The session's state (`running` / `idle`) and the files Pi's own `write` and `edit` tools wrote (`agent.wrote`), so
 *   open pages follow at once.
 * - Pages asking a model for text (`sample.create`), answered with the session's model and Pi's own auth, outside the
 *   session's conversation (`src/sample.ts`).
 *
 * The daemon is only started by a tool call: a session that never makes an artifact starts nothing. When a daemon
 * already runs, the session connects at start so comments reach it.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { adoptLegacyEnv, createHarness, installSkill, openArtifactsHome, pluginOff, readDaemon, renderSkill, toolLoading, type Harness, type InstallSkillOptions } from '@openartifactsai/harness-kit';
import { AGENT_PROMPT, needsArtifactTools, sessionPrompt, shortToolDefinitions, TOOL_DEFINITIONS, toolCallContent, type CommandEntry, type SessionParams, type ToolCallResult, type ToolDefinition, type ToolLoading, type WakeDeliverParams, type WakeDeliverStatus } from '@openartifactsai/protocol';
import { onDemand } from './on-demand.ts';
import type { PiCompletion, PiContext, PiExtensionAPI, PiTextContent, PiToolResult } from './pi.ts';
import { hostRuntime } from './runtime.ts';
import { piSample } from './sample.ts';

/** The harness name: the daemon's profile `pi` (packages/daemon/harnesses/pi.json). */
export const HARNESS = 'pi';
/** What pages call the agent. */
export const AGENT_NAME = 'Pi';
/** The command, and the skill's name. */
export const COMMAND = 'open-artifacts';
/** The `customType` of the messages this extension puts in a session. */
export const MESSAGE_TYPE = 'open-artifacts';
/** The system prompt section the always-on prompt goes in (Pi wraps it in `<open_artifacts>`). */
export const PROMPT_SECTION = 'open_artifacts';

/** How the skill reads for Pi: the entry form (`quickstart` answers the steps), native tools, and pages shown in the computer's browser (Pi has no page view). */
const SKILL: Omit<InstallSkillOptions, 'dir' | 'force'> = { command: COMMAND, form: 'entry', agentName: AGENT_NAME, tools: 'native', opens: 'system' };

/**
 * Pi's profile, also reported in `hello`: a daemon that does not ship `harnesses/pi.json` (an older one already running)
 * keeps it, so it still knows Pi's commands by their variables and refuses the person's commands there.
 */
export const PROFILE = {
  title: 'Pi',
  level: 'L3',
  entry: 'harness-api',
  plugin: 'pi-open-artifacts',
  sessionEnv: 'PI_SESSION_ID',
  markers: ['PI_CODING_AGENT', 'PI_SESSION_ID'],
  wake: ['live', 'inbox'],
  open: 'browser',
} as const;

/** Options of {@link openArtifacts}, for tests and hosts that embed Pi. */
export interface OpenArtifactsPiOptions {
  /** The Open Artifacts home (default `$OPEN_ARTIFACTS_HOME`, else `~/.agents/open-artifacts`). */
  home?: string;
  /** The runtime this package carries (default {@link hostRuntime}); `null`: none, the kit finds one. */
  runtime?: { dir: string; version: string } | null;
  /** Where the skill is written (default `<home>/skills/pi`). */
  skillsDir?: string;
  /** When a session gets the artifact tools (default `OPEN_ARTIFACTS_LOADING`, else `on-demand`). */
  loading?: ToolLoading;
  /** Diagnostic log (default: stderr when `PI_OPEN_ARTIFACTS_DEBUG` is set). */
  log?: (line: string) => void;
}

/** The prompt block's tag before the rename: a daemon from then still running sends `<open_artifact>` … in `skill.get`. */
const LEGACY_PROMPT_TAG = 'open_artifact';
/** How long a command in `pi -p` waits for the run of the message it sent to begin. */
const COMMAND_START_MS = 10_000;

/** The prompt's text without its outer `<open_artifacts>` tags (or the older ones), which Pi's section adds. */
export function promptSection(prompt: string): string {
  return prompt
    .trim()
    .replace(new RegExp(`^<(?:open_artifacts|${LEGACY_PROMPT_TAG})>\\s*`), '')
    .replace(new RegExp(`\\s*<\\/(?:open_artifacts|${LEGACY_PROMPT_TAG})>$`), '');
}

/** A path as Pi's file tools take it (`@` prefix, `~`), made absolute against the session's folder. */
export function absolutePath(path: string, cwd: string): string {
  const bare = path.startsWith('@') ? path.slice(1) : path;
  if (bare === '~') return homedir();
  if (bare.startsWith('~/')) return join(homedir(), bare.slice(2));
  return resolve(cwd, bare);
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

/** The extension: `export default openArtifacts()` is what Pi loads. */
export function openArtifacts(options: OpenArtifactsPiOptions = {}): (pi: PiExtensionAPI) => void {
  return (pi) => setup(pi, options);
}

function setup(pi: PiExtensionAPI, options: OpenArtifactsPiOptions): void {
  // Our variables' names from before 0.23 (`OPEN_ARTIFACT_*`) count, as their new ones.
  adoptLegacyEnv();
  // Off in this session (`OPEN_ARTIFACTS_PLUGIN=off`): an app that runs Pi brings Open Artifacts itself.
  if (pluginOff()) return;
  const log = options.log ?? (process.env.PI_OPEN_ARTIFACTS_DEBUG ? (line: string) => process.stderr.write(`${line}\n`) : () => undefined);
  const skillsDir = options.skillsDir ?? join(openArtifactsHome(options.home), 'skills', HARNESS);

  /** The session's context, from `session_start` to `session_shutdown`. */
  let ctx: PiContext | null = null;
  let session: SessionParams = {};
  /** The session ended: nothing connects again. */
  let closed = false;
  /** Whether Pi runs the agent now (`agent_start` … `agent_settled`). */
  let running = false;
  let pending: Promise<Harness> | null = null;
  let harness: Harness | null = null;
  let prompt: string = AGENT_PROMPT;
  let commands: CommandEntry[] = [];
  let registered = '';
  const loading = toolLoading(options.loading, { warn: (message) => log(`open-artifacts: ${message}`) });
  const short = loading === 'on-demand';
  /** The session's tools until it needs them all; null when it has them from its start. */
  const later = short ? onDemand(pi, { prompt: () => prompt }) : null;

  // ---- tools ----

  const callerOf = (c: PiContext): SessionParams => ({ session: c.sessionManager.getSessionId(), workspace: c.cwd });

  const runTool = async (name: string, args: Record<string, unknown>, signal: AbortSignal | undefined, c: PiContext): Promise<PiToolResult<ToolCallResult>> => {
    const h = await untilAborted(connect(), signal);
    const result = await untilAborted(h.call(name, args, callerOf(c)), signal);
    const content = (toolCallContent(result).content as PiTextContent[]) ?? [];
    // Pi shows a thrown error as the failed call's result: the text keeps all the daemon said (a conflict's `current`).
    if (result?.error) throw new Error(content.map((block) => block.text).join('\n\n'));
    return { content, details: result };
  };

  /** Registers the tools, again only when the definitions changed (a daemon of another version). */
  const registerTools = (definitions: ToolDefinition[]): void => {
    const key = JSON.stringify(definitions.map((d) => [d.name, d.description, d.inputSchema]));
    if (key === registered) return;
    registered = key;
    for (const definition of definitions) {
      pi.registerTool({
        name: definition.name,
        label: definition.name,
        description: definition.description,
        parameters: definition.inputSchema,
        ...(later ? { defaultActive: false } : {}),
        execute: (_id, params, signal, _onUpdate, c) => runTool(definition.name, params ?? {}, signal, c),
      });
    }
    later?.registered(definitions.map((d) => d.name));
  };
  registerTools(short ? shortToolDefinitions(TOOL_DEFINITIONS) : TOOL_DEFINITIONS);

  // ---- wakes ----

  const wake = (params: WakeDeliverParams): WakeDeliverStatus => {
    if (closed || !ctx) return 'failed';
    if (params.session ? params.session !== session.session : params.workspace && params.workspace !== session.workspace) return 'failed';
    const idle = ctx.isIdle();
    later?.give();
    if (params.source?.from?.kind === 'owner') {
      // The person's own words: a user message, as if typed.
      if (idle) pi.sendUserMessage(params.text);
      else pi.sendUserMessage(params.text, { deliverAs: 'steer' });
    } else {
      // A collaborator's or the system's: the model reads it, and it is never taken for the person's words.
      pi.sendMessage(
        { customType: MESSAGE_TYPE, content: params.text, display: true, details: { artifact: params.artifact, source: params.source } },
        { triggerTurn: true, deliverAs: idle ? 'followUp' : 'steer' },
      );
    }
    return idle ? 'resumed' : 'delivered';
  };

  // ---- the connection ----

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
    } catch (error) {
      log(`open-artifacts prompt: ${messageOf(error)}`);
    }
    try {
      await h.installSkill({ dir: skillsDir, ...SKILL });
    } catch (error) {
      log(`open-artifacts skill: ${messageOf(error)}`);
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
    const sample = piSample(() => ctx);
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
      if (closed) throw new Error('The Pi session ended.');
      const { inbox } = await h.attach({ ...session, status: running ? 'running' : 'idle', pid: process.pid });
      // The attach took them out of the daemon; what `wake` did not take (a note, say) waits for the next tool call.
      if (inbox.length && h.features.includes('inbox.return')) {
        await h.client
          .request('inbox.return', { session: session.session ?? null, workspace: session.workspace ?? null, messages: inbox })
          .catch((error: unknown) => log(`open-artifacts inbox.return: ${messageOf(error)}`));
      }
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
    if (closed) return Promise.reject(new Error('The Pi session ended.'));
    pending ??= open().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };

  // ---- Pi's events ----

  pi.on('session_start', (_event, c) => {
    ctx = c;
    session = callerOf(c);
    later?.started();
    // Only a daemon that already runs: the session takes the comments made while it was away, and new ones.
    void readDaemon(options.home)
      .then((state) => (state && !closed ? connect() : null))
      .catch((error: unknown) => closed || log(`open-artifacts connect: ${messageOf(error)}`));
  });

  pi.on('session_shutdown', () => {
    closed = true;
    ctx = null;
    harness?.close();
    harness = null;
    void pending?.then(
      (h) => h.close(),
      () => undefined,
    );
  });

  pi.on('resources_discover', async () => {
    try {
      if (harness?.connected) await harness.installSkill({ dir: skillsDir, ...SKILL });
      else await installSkill(null, { dir: skillsDir, ...SKILL });
    } catch (error) {
      log(`open-artifacts skill: ${messageOf(error)}`);
    }
    return { skillPaths: [skillsDir] };
  });

  pi.on('input', (event) => {
    if (later && needsArtifactTools(event.text)) later.give();
  });

  pi.on('before_agent_start', (event, c) => {
    const options = event.systemPromptOptions;
    if (!options) return;
    options.sections ??= {};
    // A run may leave some of the tools out (`--tools`, `--exclude-tools`, another extension).
    const selected = options.selectedTools;
    const text = selected ? (later?.shortPrompt(selected, c) ?? sessionPrompt(prompt, (name) => selected.includes(name))) : prompt;
    if (text) options.sections[PROMPT_SECTION] = promptSection(text);
    else delete options.sections[PROMPT_SECTION];
  });

  /**
   * Runs `work` on the connection once it is made, if one is made or being made; never starts one. A call that the
   * session's own shutdown cut off (Pi's last `idle` as it exits) is not an error.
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
  /** Told of the next run's start (the command below). */
  const starts = new Set<() => void>();
  pi.on('agent_start', () => {
    status('running');
    for (const started of starts) started();
    starts.clear();
  });
  pi.on('agent_settled', () => status('idle'));

  pi.on('tool_result', (event, c) => {
    if (event.isError || !['write', 'edit', 'read'].includes(event.toolName)) return;
    const path = event.input?.path;
    if (typeof path !== 'string' || !path) return;
    const paths = [absolutePath(path, c.cwd)];
    if (event.toolName === 'read') {
      // The model took up the skill by itself: it sends it to the tools.
      if (paths[0]!.startsWith(join(resolve(skillsDir), COMMAND))) later?.give();
      return;
    }
    const caller = callerOf(c);
    onceConnected('wrote', (h) => h.wrote(paths, caller));
  });

  pi.registerCommand(COMMAND, {
    description: 'Make an Open Artifacts: /open-artifacts <type or template> <what to make>',
    getArgumentCompletions: (prefix) => {
      const items: PiCompletion[] = commands
        // By the name the line gives it, or its id here: a marketplace's template may be installed under another one.
        .filter((entry) => argumentOf(entry).startsWith(prefix) || entry.type.startsWith(prefix))
        .map((entry) => ({ value: argumentOf(entry), label: argumentOf(entry).trim(), description: aboutOf(entry) }));
      return items.length ? items : null;
    },
    handler: async (args, c) => {
      // The skill's text takes the command's place in the message: said again, or the model reads its words as a plain request.
      const text = `/skill:${COMMAND}${args.trim() ? ` /${COMMAND} ${args.trim()}` : ''}`;
      later?.give();
      if (!c.isIdle()) return pi.sendUserMessage(text, { expandPromptTemplates: true, deliverAs: 'followUp' });
      // `pi -p` ends when the command returns, before the message it sent has begun a run: stay for that run.
      const run = c.hasUI === false ? new Promise<void>((done) => (starts.add(done), setTimeout(done, COMMAND_START_MS).unref())) : null;
      pi.sendUserMessage(text, { expandPromptTemplates: true });
      if (run) await run.then(() => c.waitForIdle?.());
    },
  });
}
