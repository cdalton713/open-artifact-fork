/**
 * The part of OMP's extension API this package uses (OMP's `src/extensibility/extensions/types.ts`), declared here so
 * the package needs no copy of OMP: OMP provides its API to an extension at load time, and a package must not list
 * OMP among its dependencies. OMP validates tool parameters as JSON Schema, so the tools pass the daemon's schemas as
 * they are.
 */

/** One block of a tool result or a message. */
export interface OmpTextContent {
  type: 'text';
  text: string;
}

/** What a tool's `execute` answers. Throwing marks the call as failed, with the error's message as its text. */
export interface OmpToolResult<Details = unknown> {
  content: OmpTextContent[];
  details: Details;
}

/** One entry of a session's history (the fields this package reads). */
export interface OmpSessionEntry {
  /** `message`, `custom`, `compaction`, `reset_boundary` (`/clear`), … */
  type: string;
  /** Of a `custom` entry, which extensions add and the model never sees. */
  customType?: string;
  message?: { role: string; toolName?: string; isError?: boolean; details?: unknown };
}

/** A session, as `ctx.sessionManager` reads it. */
export interface OmpSessionManager {
  getSessionId(): string;
  getSessionName?(): string | undefined;
  /** The history the session goes on from, the first entry first. */
  getBranch?(): readonly OmpSessionEntry[];
}

/** The context every handler gets. Stale once its session is replaced (`/new`, `/resume`, `/fork`, `/reload`). */
export interface OmpContext {
  cwd: string;
  /** `tui`, `print`, `json`, `rpc` or `acp`. */
  mode?: string;
  hasUI: boolean;
  sessionManager: OmpSessionManager;
  /** False while OMP runs the agent, retries, compacts or continues with queued messages. */
  isIdle(): boolean;
  /** The session's model now, or none when no model is set up. */
  model?: OmpModel | undefined;
  /** OMP's models and their auth: here, only to read a model's key and headers. */
  modelRegistry?: OmpModelRegistry;
  /** Model lookups as OMP's own selection does them: role aliases (`@smol`, `@slow`), `provider/id`, bare ids. */
  models?: OmpModelQuery;
}

// ---- models (`@oh-my-pi/pi-ai`, which OMP serves to an extension that imports it) ----

/** A model OMP knows. */
export interface OmpModel {
  id: string;
  name?: string;
  provider: string;
  /** The wire protocol OMP speaks to it. */
  api?: string;
  /** What it reads: `text`, and `image` when it takes images. */
  input?: string[];
  /** It can think before it answers. */
  reasoning?: boolean;
  maxTokens?: number;
}

/** How long a model thinks. */
export type OmpEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface OmpImageContent {
  type: 'image';
  /** Base64 bytes. */
  data: string;
  mimeType: string;
}

export interface OmpToolCall {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface OmpUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

export type OmpStopReason = 'stop' | 'length' | 'toolUse' | 'error' | 'aborted';

export interface OmpUserMessage {
  role: 'user';
  content: string | Array<OmpTextContent | OmpImageContent>;
  timestamp: number;
}

export interface OmpAssistantMessage {
  role: 'assistant';
  content: Array<OmpTextContent | OmpToolCall | { type: string; [key: string]: unknown }>;
  api?: string;
  provider: string;
  model: string;
  usage: OmpUsage;
  stopReason: OmpStopReason;
  /** Why the provider stopped, when it said (Anthropic's `{type: 'refusal'}`). */
  stopDetails?: { type?: string; [key: string]: unknown } | null;
  errorMessage?: string;
  /** The HTTP status of a failed request. */
  errorStatus?: number;
  timestamp: number;
}

export interface OmpToolResultMessage {
  role: 'toolResult';
  toolCallId: string;
  toolName: string;
  content: OmpTextContent[];
  isError: boolean;
  timestamp: number;
}

export type OmpMessage = OmpUserMessage | OmpAssistantMessage | OmpToolResultMessage;

/** What one model call reads. OMP's system prompt is a list of blocks. */
export interface OmpLlmContext {
  systemPrompt?: string[];
  messages: OmpMessage[];
  tools?: Array<{ name: string; description: string; parameters: unknown }>;
}

export interface OmpStreamOptions {
  apiKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  maxTokens?: number;
  reasoning?: OmpEffort;
  toolChoice?: 'auto' | 'none';
  /** `false`: no server-side turn chaining (OpenAI's `previous_response_id`, Anthropic's threads). */
  statefulResponses?: boolean;
}

/** One event of a model call's stream (the ones this package reads; OMP sends more). */
export type OmpStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'done'; reason: OmpStopReason; message: OmpAssistantMessage }
  | { type: 'error'; reason: 'aborted' | 'error'; error: OmpAssistantMessage }
  | { type: string; [key: string]: unknown };

/** A model call's stream: its events, then `result()` with the final message. */
export interface OmpEventStream extends AsyncIterable<OmpStreamEvent> {
  result(): Promise<OmpAssistantMessage>;
}

/** The part of `@oh-my-pi/pi-ai` this package calls. */
export interface OmpAi {
  streamSimple(model: OmpModel, context: OmpLlmContext, options?: OmpStreamOptions): OmpEventStream;
}

export interface OmpModelRegistry {
  getApiKeyAndHeaders(model: OmpModel): Promise<{ ok: true; apiKey: string; headers?: Record<string, string> } | { ok: false; error: string }>;
}

export interface OmpModelQuery {
  /** Authenticated models available this session. */
  list(): OmpModel[];
  current(): OmpModel | undefined;
  /** A model string or role alias → a model, or undefined when nothing matches. */
  resolve(spec: string): OmpModel | undefined;
}

/** How a tool is presented when enabled: `essential` stays top-level, `discoverable` is hidden until found. */
export type OmpToolLoadMode = 'essential' | 'discoverable';

/** A tool the model can call. */
export interface OmpTool {
  name: string;
  label: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: unknown;
  /** Extension tools default to `discoverable`; these stay top-level. */
  loadMode?: OmpToolLoadMode;
  /** Registered but not given to the model until `setActiveTools` or `--tools` names it. */
  defaultInactive?: boolean;
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((partial: OmpToolResult) => void) | undefined,
    ctx: OmpContext,
  ): Promise<OmpToolResult>;
}

/** One line of a command's argument completions. */
export interface OmpCompletion {
  value: string;
  label: string;
  description?: string;
}

/** A slash command. */
export interface OmpCommand {
  description?: string;
  getArgumentCompletions?(prefix: string): OmpCompletion[] | null;
  handler(args: string, ctx: OmpContext): void | Promise<void>;
}

/** A custom message: in the model's context, shown in the transcript when `display` is true. */
export interface OmpCustomMessage {
  customType: string;
  content: string;
  display: boolean;
  details?: unknown;
}

/** How a message enters a session: steered into a running turn, after it, with the next turn, or at a step boundary. */
export type OmpDelivery = 'steer' | 'followUp' | 'nextTurn' | 'aside';

/** The `agent_end` event: `willContinue` is true for a loop stop inside a run (an automatic continuation follows). */
export interface OmpAgentEndEvent {
  willContinue?: boolean;
  awaitingAsyncWork?: boolean;
}

export interface OmpBeforeAgentStartEvent {
  reason: 'prompt' | 'revive';
  /** The already-transformed prompt text. */
  prompt: string;
  /** The system prompt blocks this request is built from. */
  systemPrompt: string[];
}

/**
 * `/new`, `/resume` and `/fork` replace the session id without a new `session_start`; `ctx.sessionManager` has the new
 * one. `/clear` keeps the id and sends `session_clear` instead.
 */
export interface OmpSessionSwitchEvent {
  reason: 'new' | 'resume' | 'fork';
  /** The session file the switch came from. */
  previousSessionFile?: string;
}

/** What a `before_agent_start` handler returns: a replacement system prompt, for this request and its continuations. */
export interface OmpBeforeAgentStartResult {
  systemPrompt?: string[];
}

export interface OmpToolResultEvent {
  toolName: string;
  input: Record<string, unknown>;
  isError: boolean;
}

/** The `omp` object an extension's default export is called with. */
export interface OmpExtensionAPI {
  registerTool(tool: OmpTool): void;
  /** The tools this session has, by name: what its settings, its agent and extensions left on. */
  getActiveTools?(): string[];
  /** Every tool registered in this session, active or not. */
  getAllTools?(): Array<{ name: string }>;
  /** The set of tools to give the model from its next request. */
  setActiveTools?(names: string[]): Promise<void>;
  /** Adds an entry to the session's history that the model does not see. */
  appendEntry?(customType: string, data?: unknown): void;
  registerCommand(name: string, command: OmpCommand): void;
  sendMessage(message: OmpCustomMessage, options?: { triggerTurn?: boolean; deliverAs?: OmpDelivery }): void;
  /** Idle starts a turn; streaming queues as steer unless `deliverAs` is set. `expandPromptTemplates` is not an option here. */
  sendUserMessage(content: string, options?: { deliverAs?: 'steer' | 'followUp' | 'aside' }): Promise<void>;
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: OmpContext) => unknown): void;
  on(event: 'session_switch', handler: (event: OmpSessionSwitchEvent, ctx: OmpContext) => unknown): void;
  on(
    event: 'before_agent_start',
    handler: (event: OmpBeforeAgentStartEvent, ctx: OmpContext) => OmpBeforeAgentStartResult | void | Promise<OmpBeforeAgentStartResult | void>,
  ): void;
  on(event: 'agent_start', handler: (event: unknown, ctx: OmpContext) => unknown): void;
  on(event: 'agent_end', handler: (event: OmpAgentEndEvent, ctx: OmpContext) => unknown): void;
  on(event: 'tool_result', handler: (event: OmpToolResultEvent, ctx: OmpContext) => unknown): void;
}
