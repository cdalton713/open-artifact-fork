/**
 * The subset of the DSH (DeepSeek Harness) server API this plugin uses, declared locally: DSH publishes no types for
 * it. Everything is optional where the plugin copes without it, so an older or smaller host still loads the plugin.
 */

/** A parameter of a DSH tool: DSH's schemas are a subset of JSON Schema without nested objects or arrays. */
export interface DshParameter {
  type?: 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  enum?: string[];
}

/** A DSH tool's parameter schema. */
export interface DshParameters {
  type: 'object';
  properties: Record<string, DshParameter>;
  required?: string[];
}

/** One part of a rendered tool result. */
export interface DshContentPart {
  type: 'text';
  text: string;
}

/** The agent a tool call runs for, as DSH hands it to `execute`. */
export interface DshAgentRef {
  /** The session id. */
  id: string;
  /** `idle` or `running`; other values are treated as running. */
  status?: string;
}

/** The second argument of a tool's `execute`. */
export interface DshToolExecution {
  agent?: DshAgentRef;
  signal?: AbortSignal;
}

/** A tool as `ctx.tools.register` takes it. */
export interface DshToolDefinition {
  name: string;
  description: string;
  parameters: DshParameters;
  output: { schema: Record<string, never>; render(args: unknown, value: unknown): DshContentPart[] };
  execute(args: Record<string, unknown> | undefined, exec: DshToolExecution | undefined): Promise<unknown>;
}

/** A user message as DSH's `createUserMessage` makes one. */
export interface DshUserMessage {
  readonly role: 'user';
  readonly id: string;
  readonly content: readonly DshContentPart[];
  /** Where the message came from; the browser half draws its own card for a wake's source kind. */
  readonly source: Readonly<Record<string, unknown>> & { kind: string; form: 'notice'; summary: string };
}

/** What the plugin reads of a session's history. */
export interface DshSession {
  /** What the session's last request carried beside its messages; undefined before the first. */
  requestHeader?(): { tools?: readonly { name: string }[] } | undefined;
  /** The messages the next request starts with, the system prompt's among them. */
  deriveMessages?(): readonly { role: string; content?: readonly { text?: unknown }[] }[];
}

/** A message in an agent's inbox: the person's, or one of ours ({@link DshUserMessage}). */
export interface DshInboxMessage {
  content?: readonly { type?: string; text?: unknown }[];
  source?: { kind?: string };
}

/** A live agent (`ctx.agents.get(session)`). */
export interface DshAgent {
  /** `idle`, `running`, … */
  status: string;
  /** The agent's own context: what is registered or restricted through it holds for this agent alone. */
  ctx?: { tools?: DshTools };
  /** The agent's session object: the key of the session events DSH emits. */
  session?: DshSession;
  /** Start a new turn with the message once the agent is idle. */
  followup(message: DshUserMessage): void;
  /** Hand the message to the running turn, which reads it at its next step. */
  inject(message: DshUserMessage): void;
  /** End the running turn. `keepInbox` keeps what was queued for the next one. */
  cancel?(cause: { kind: 'user' }, options: { keepInbox: boolean }): void;
  /** The session's model choice for its next steps. */
  model?: { current?(): DshModelSelection | undefined };
}

/** A foreground wait of a timed `ask_user_question` (the userQuestions service's own). */
export interface DshQuestionWait {
  /** What the wait ends with when its timer runs out ("pending": the person can still answer later). */
  timeout?: unknown;
  close?(reason: unknown): void;
}

/** `ctx.get('workingDirectory')`: the session folder the built-in file and shell tools use. */
export interface DshWorkingDirectory {
  ensure?(agent: DshAgentRef, signal?: AbortSignal): Promise<string | undefined> | string | undefined;
}

/** `ctx.get('sessions')`. */
export interface DshSessions {
  get?(id: string): { cwd?: string; meta?: { cwd?: string } } | undefined;
}

/** `ctx.get('agents')`. */
export interface DshAgents {
  get?(id: string): DshAgent | undefined;
}

/** What `resolveAgent` answers: the agent, or (in current DSH) the agent or why there is none. */
export type DshResolvedAgent = DshAgent | { agent?: DshAgent; error?: unknown } | undefined;

/** One part of what the person sends a session (`sessionController.prompt`). */
export interface DshPromptPart {
  type: 'text';
  text: string;
}

/** A model of a provider, as the model catalog lists it. */
export interface DshCatalogModel {
  id: string;
  name?: string;
  reasoning?: { efforts?: readonly { id: string; name?: string }[]; defaultEffort?: string };
}

/** `sessionController.modelCatalog()`: the models DSH can route to now, by provider, and the one new sessions use. */
export interface DshModelCatalog {
  default?: DshModelSelection;
  groups?: readonly { id: string; name?: string; models?: readonly DshCatalogModel[] }[];
}

/**
 * `ctx.get('sessionController')`: resumes a session with no live agent, and does for a plugin what the app does for
 * the person: start a session, pick its model, send it a message.
 */
export interface DshSessionController {
  resolveAgent?(id: string): Promise<DshResolvedAgent> | DshResolvedAgent;
  /** A session for a new conversation, in a workspace or (no workspace named) a folder; DSH's default folder else. */
  create?(request: { workspaceId?: string; cwd?: string }): Promise<{ sessionId: string }>;
  /** The session's model, checked by DSH; DSH also keeps it as the default of its next new sessions. */
  selectModel?(request: DshModelSelection & { sessionId: string }): Promise<unknown>;
  modelCatalog?(): Promise<DshModelCatalog>;
  /** A message of the person's: `queue` starts a turn with it once the agent is idle. `requestId` makes a retry safe. */
  prompt?(request: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: readonly DshPromptPart[] }, signal: AbortSignal): Promise<unknown>;
}

/** A workspace: a folder DSH lists sessions under. */
export interface DshWorkspace {
  id: string;
  /** Its folder. */
  path: string;
}

/** `ctx.get('workspaceRegistry')`: the workspaces, in the order the app lists them. */
export interface DshWorkspaceRegistry {
  list?(): readonly DshWorkspace[];
}

/** `ctx.get('userQuestions')`. */
export interface DshUserQuestions {
  /** agent → callId → wait. */
  waits?: { get(agent: DshAgent): Map<string, DshQuestionWait> | undefined };
}

/** What a section's text is resolved with: `scope` is the agent whose step the prompt is for. */
export interface DshAssembleContext {
  scope?: object;
}

/** A section of the system prompt. Empty text leaves it out, and withdraws what the session was told before. */
export interface DshPromptSection {
  name: string;
  order: number;
  text: string | ((context: DshAssembleContext) => string);
  interpolate: boolean;
}

/** `ctx.get('systemPrompt')`. */
export interface DshSystemPrompt {
  section?(section: DshPromptSection): unknown;
}

/** A route of the app's route registry (the `connection` service). */
export interface DshRoute {
  path: string;
  methods: string[];
  requestBody: 'buffered';
  fetch(request: Request): Promise<Response>;
}

/** What {@link DshContext.inject} hands its callback. */
export interface DshConnectionContext {
  connection: { fetch: { register(route: DshRoute): unknown } };
}

/** Who can load a skill: the model (by its own choice) and the person (a `/name` word in what they send). */
export interface DshSkillInvocation {
  modelInvocable: boolean;
  userInvocable: boolean;
}

/** A skill a provider lists (`@deepseek-ai/dsh-skill`). */
export interface DshSkillCandidate {
  name: string;
  description: string;
  invocation: DshSkillInvocation;
  provider: string;
  source: string;
  rank: number;
  /** The SKILL.md. */
  path: string;
  /** Where the skill's relative paths resolve. */
  resourceBase: { kind: 'directory'; path: string };
}

/** A skill as a provider loads it: the candidate without its rank, and what the model reads. */
export interface DshSkillDefinition extends Omit<DshSkillCandidate, 'rank'> {
  content: string;
}

/** A source of skills for the app's skill registry. */
export interface DshSkillProvider {
  name: string;
  list(): Promise<DshSkillCandidate[]>;
  get(candidate: DshSkillCandidate, options?: { signal?: AbortSignal }): Promise<DshSkillDefinition>;
}

/** The `skills` service. */
export interface DshSkillsContext {
  skills: { registerProvider(factory: () => DshSkillProvider): unknown };
}

/** A session event (`session/event`), as far as the plugin reads it. */
export interface DshSessionEvent {
  type?: string;
  data?: { name?: string; callId?: string; message?: { toolCallId?: string } };
}

/** An agent status change (`agent/status`). */
export interface DshAgentStatus {
  agent?: { id?: string };
  status?: string;
}

/** An agent made or gone (`agent/created`, `agent/disposed`). */
export interface DshAgentChange {
  agent?: DshAgent;
}

/** The events the plugin listens to. */
export interface DshEvents {
  /** An agent is ready and has read nothing yet. */
  'agent/created': (change: DshAgentChange) => undefined;
  'agent/disposed': (change: DshAgentChange) => void;
  /** An agent takes a message for its next step, before DSH reads its tools and system prompt for it. */
  'agent/inbox/claimed': (change: DshAgentChange & { message?: DshInboxMessage }) => void;
  'session/event': (session: object, event: DshSessionEvent) => void;
  'agent/status': (change: DshAgentStatus) => void;
}

/**
 * `ctx.tools`. `scope` is an agent: a tool it may not use (a bot's or a subagent's tool filter) reads as absent. Under a
 * root that has the model call tools from programs, `get` knows the program tool alone (`run_code`).
 */
export interface DshTools {
  register(tool: DshToolDefinition): unknown;
  /** The tool the agent can call, from its model or from its programs (DSH 0.4 and later). */
  getRegistration?(name: string, scope?: object): unknown;
  /** The tool the agent's model can call. */
  get?(name: string, scope?: object): unknown;
  /** Holds tools back from the agent whose context this is, until the function it returns is called. */
  restrict?(filter: { deny: readonly string[] }): () => void;
}

/** The Cordis context DSH hands a server plugin's `apply`: the subset this plugin uses. */
export interface DshContext {
  tools: DshTools;
  /** A service by name; throws or returns undefined when the host has none. */
  get(name: string): unknown;
  on?<K extends keyof DshEvents>(name: K, listener: DshEvents[K], options: { global: boolean }): unknown;
  /** Run `callback` in a context of its own once these services are there. */
  inject?<T = DshConnectionContext>(deps: string[], callback: (ctx: T) => void): unknown;
  /** Run `execute` while the plugin is on; its result is the disposer. */
  effect(execute: () => () => void, label?: string): unknown;
  logger?: Partial<Record<'debug' | 'info' | 'warn' | 'error', (message: string) => void>>;
}

/** A service, or undefined when the host has none (or refuses it). */
export function service<T>(ctx: DshContext, name: string): T | undefined {
  try {
    return (ctx.get(name) ?? undefined) as T | undefined;
  } catch {
    return undefined;
  }
}

// ---- models (`@deepseek-ai/dsh-llm`) ----

/** A provider route, a model, and an effort the model offers. */
export interface DshModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/** `ctx.get('agentDefaultModel')`: the model new sessions use. */
export interface DshAgentDefaultModel {
  currentSelection?(): DshModelSelection | undefined;
}

/** One block of a model message. A tool call's arguments are the raw JSON the model wrote. */
export type DshLlmBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool-call'; id: string; name: string; arguments: string }
  | { type: string; [key: string]: unknown };

/**
 * A message of one request: a user input of that request only (no id, no source), or the durable shape DSH gives a
 * model's answer and a tool's result.
 */
export type DshLlmMessage =
  | { role: 'user'; content: DshLlmBlock[] }
  | { role: 'assistant'; id: string; content: DshLlmBlock[]; source: { kind: 'model'; provider: string; model: string } }
  | { role: 'tool'; id: string; content: DshLlmBlock[]; source: { kind: 'tool'; callId: string }; toolCallId: string; isError?: boolean };

/** The call config `prepareCall` takes and resolves. */
export interface DshLlmCallConfig {
  provider: string;
  model: string;
  maxTokens?: number;
  reasoningEffort?: string;
}

/** What DSH knows of a model as a call is prepared. */
export interface DshLlmModelInfo {
  id?: string;
  inputModalities?: readonly string[];
  defaultMaxTokens?: number;
  reasoning?: { efforts: readonly { id: string }[]; defaultEffort?: string };
}

/** One request, fully assembled. */
export interface DshGenerateOptions extends DshLlmCallConfig {
  messages: DshLlmMessage[];
  system?: string;
  tools?: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
  signal?: AbortSignal;
  /** An auxiliary call's kind; the conversation's own requests leave it out. */
  purpose?: string;
}

/** A failure DSH reports: a stable code (`RATE_LIMIT`, `AUTH`, …), its words, the HTTP status. */
export interface DshLlmFailure {
  code: string;
  message: string;
  status?: number;
}

/** One chunk of a call's stream. Every call ends with one `finish`. */
export type DshLlmChunk =
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'block-end'; index: number; block: DshLlmBlock }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } }
  | { type: 'finish'; reason: { kind: string; failure?: DshLlmFailure } }
  | { type: string; [key: string]: unknown };

/** A call bound to the adapter that will make it. */
export interface DshPreparedLlmCall {
  readonly config: DshLlmCallConfig;
  readonly inputModalities?: readonly string[];
  stream(options: DshGenerateOptions): AsyncIterable<DshLlmChunk>;
}

/** `ctx.get('llm')`: DSH's model runtime, with the auth its settings hold. */
export interface DshLlm {
  prepareCall(
    config: DshLlmCallConfig,
    signal?: AbortSignal,
    configure?: (controls: Omit<DshLlmCallConfig, 'provider' | 'model'>, model: DshLlmModelInfo) => Omit<DshLlmCallConfig, 'provider' | 'model'>,
  ): Promise<DshPreparedLlmCall>;
}
