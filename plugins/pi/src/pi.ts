/**
 * The part of Pi's extension API this package uses (`@earendil-works/pi-coding-agent`, docs/extensions.md), declared
 * here so the package needs no copy of Pi: Pi provides its API to an extension at load time, and a package must not
 * list Pi among its dependencies. Pi validates tool parameters as JSON Schema, so the tools pass the daemon's schemas
 * as they are.
 */

/** One block of a tool result or a message. */
export interface PiTextContent {
  type: 'text';
  text: string;
}

/** What a tool's `execute` answers. Throwing marks the call as failed, with the error's message as its text. */
export interface PiToolResult<Details = unknown> {
  content: PiTextContent[];
  details: Details;
}

/** One entry of a session's history (the fields this package reads). */
export interface PiSessionEntry {
  /** `message`, `compaction`, … */
  type: string;
  message?: { role: string; toolName?: string; isError?: boolean; details?: unknown };
}

/** A session, as `ctx.sessionManager` reads it. */
export interface PiSessionManager {
  getSessionId(): string;
  getSessionName?(): string | undefined;
  /** The history the session goes on from, the first entry first. */
  getBranch?(): PiSessionEntry[];
}

/** The context every handler gets. Stale once its session is replaced (`/new`, `/resume`, `/fork`, `/reload`). */
export interface PiContext {
  cwd: string;
  /** `interactive`, `print`, `json` or `rpc`. */
  mode?: string;
  hasUI: boolean;
  sessionManager: PiSessionManager;
  /** False while Pi runs the agent, retries, compacts or continues with queued messages. */
  isIdle(): boolean;
  ui: { notify(message: string, level?: 'info' | 'warning' | 'error'): void };
  /** The model the session uses now (a live getter), or none when no model is set up. */
  model?: PiModel | undefined;
  /** Pi's models and their configured auth: a call made here is outside the session's conversation. */
  modelRegistry?: PiModelRegistry;
}

// ---- models (`@earendil-works/pi-ai`, as `ctx.modelRegistry` hands them over) ----

/** A model Pi knows. */
export interface PiModel {
  id: string;
  name?: string;
  provider: string;
  /** The wire protocol Pi speaks to it (`anthropic-messages`, `openai-responses`, …). */
  api?: string;
  /** What it reads: `text`, and `image` when it takes images. */
  input?: string[];
  /** It can think before it answers. */
  reasoning?: boolean;
  maxTokens?: number;
}

/** How long a model thinks. */
export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface PiImageContent {
  type: 'image';
  /** Base64 bytes. */
  data: string;
  mimeType: string;
}

export interface PiThinkingContent {
  type: 'thinking';
  thinking: string;
}

export interface PiToolCall {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface PiUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

export type PiStopReason = 'stop' | 'length' | 'toolUse' | 'error' | 'aborted';

export interface PiUserMessage {
  role: 'user';
  content: string | Array<PiTextContent | PiImageContent>;
  timestamp: number;
}

export interface PiAssistantMessage {
  role: 'assistant';
  content: Array<PiTextContent | PiThinkingContent | PiToolCall>;
  api?: string;
  provider: string;
  model: string;
  usage: PiUsage;
  stopReason: PiStopReason;
  /** The provider's own stop reason, when it said one (`refusal`, `content_filter`, `SAFETY`, …). */
  rawStopReason?: string;
  errorMessage?: string;
  timestamp: number;
}

export interface PiToolResultMessage {
  role: 'toolResult';
  toolCallId: string;
  toolName: string;
  content: PiTextContent[];
  isError: boolean;
  timestamp: number;
}

export type PiMessage = PiUserMessage | PiAssistantMessage | PiToolResultMessage;

/** What one model call reads. */
export interface PiLlmContext {
  systemPrompt?: string;
  messages: PiMessage[];
  tools?: Array<{ name: string; description: string; parameters: unknown }>;
}

export interface PiStreamOptions {
  signal?: AbortSignal;
  maxTokens?: number;
  reasoning?: PiThinkingLevel;
  toolChoice?: 'auto' | 'none';
  /** Neither use nor record the provider's server-side conversation state. */
  disableContinuation?: boolean;
}

/** One event of a model call's stream (the ones this package reads; Pi sends more). */
export type PiStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'toolcall_end'; toolCall: PiToolCall }
  | { type: 'done'; reason: PiStopReason; message: PiAssistantMessage }
  | { type: 'error'; reason: 'aborted' | 'error'; error: PiAssistantMessage }
  | { type: string; [key: string]: unknown };

/** A model call's stream: its events, then `result()` with the final message. */
export interface PiEventStream extends AsyncIterable<PiStreamEvent> {
  result(): Promise<PiAssistantMessage>;
}

export interface PiModelRegistry {
  /** Streams one call with the model's configured auth. Throws when the model has no auth. */
  streamSimple(model: PiModel, context: PiLlmContext, options?: PiStreamOptions): PiEventStream | Promise<PiEventStream>;
  find?(provider: string, id: string): PiModel | undefined;
  /** The models that have auth configured. */
  getAvailable?(): PiModel[] | Promise<PiModel[]>;
}

/** A tool the model can call. */
export interface PiTool {
  name: string;
  label: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: unknown;
  /** `false`: registered but not given to the model until `setActiveTools`, `--tools` or a resumed session names it. */
  defaultActive?: boolean;
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((partial: PiToolResult) => void) | undefined,
    ctx: PiContext,
  ): Promise<PiToolResult>;
}

/** One line of a command's argument completions. */
export interface PiCompletion {
  value: string;
  label: string;
  description?: string;
}

/** A slash command. */
/** What a command gets besides. */
export interface PiCommandContext extends PiContext {
  /** Settles when the run that is on has ended; at once when none is. */
  waitForIdle?(): Promise<void>;
}

export interface PiCommand {
  description?: string;
  getArgumentCompletions?(prefix: string): PiCompletion[] | null | Promise<PiCompletion[] | null>;
  handler(args: string, ctx: PiCommandContext): void | Promise<void>;
}

/** A custom message: in the model's context, shown in the transcript when `display` is true. */
export interface PiCustomMessage {
  customType: string;
  content: string;
  display: boolean;
  details?: unknown;
}

/** How a message enters a session: steered into a running turn, after it, or with the next prompt. */
export type PiDelivery = 'steer' | 'followUp' | 'nextTurn';

export interface PiSessionStartEvent {
  reason: 'startup' | 'reload' | 'new' | 'resume' | 'fork';
}

export interface PiSessionShutdownEvent {
  reason: 'quit' | 'reload' | 'new' | 'resume' | 'fork';
}

export interface PiBeforeAgentStartEvent {
  /** Mutable: Pi patches the model's prompt with what changed. `sections[tag]` is wrapped in `<tag>…</tag>`. */
  systemPromptOptions: {
    sections?: Record<string, string>;
    /** The tools of the next request: what `--tools`, `--exclude-tools` and extensions left on. */
    selectedTools?: readonly string[];
  };
}

/** What the person typed, or an extension sent for them, before skills and prompt templates are expanded in it. */
export interface PiInputEvent {
  text: string;
}

export interface PiToolResultEvent {
  toolName: string;
  input: Record<string, unknown>;
  isError: boolean;
}

export interface PiResourcesDiscoverEvent {
  cwd: string;
  reason: 'startup' | 'reload';
}

export interface PiResources {
  skillPaths?: string[];
  promptPaths?: string[];
  themePaths?: string[];
}

/** The `pi` object an extension's default export is called with. */
export interface PiExtensionAPI {
  registerTool(tool: PiTool): void;
  /** The names of the tools the model has now, of every tool registered, and the set to give it from its next request. */
  getActiveTools(): string[];
  getAllTools(): Array<{ name: string }>;
  setActiveTools(names: string[]): void;
  registerCommand(name: string, command: PiCommand): void;
  sendMessage(message: PiCustomMessage, options?: { triggerTurn?: boolean; deliverAs?: PiDelivery }): void;
  sendUserMessage(content: string, options?: { deliverAs?: 'steer' | 'followUp'; expandPromptTemplates?: boolean }): void;
  on(event: 'session_start', handler: (event: PiSessionStartEvent, ctx: PiContext) => unknown): void;
  on(event: 'session_shutdown', handler: (event: PiSessionShutdownEvent, ctx: PiContext) => unknown): void;
  on(event: 'input', handler: (event: PiInputEvent, ctx: PiContext) => unknown): void;
  on(event: 'before_agent_start', handler: (event: PiBeforeAgentStartEvent, ctx: PiContext) => unknown): void;
  on(event: 'agent_start' | 'agent_settled', handler: (event: unknown, ctx: PiContext) => unknown): void;
  on(event: 'tool_result', handler: (event: PiToolResultEvent, ctx: PiContext) => unknown): void;
  on(event: 'resources_discover', handler: (event: PiResourcesDiscoverEvent, ctx: PiContext) => PiResources | Promise<PiResources>): void;
}
