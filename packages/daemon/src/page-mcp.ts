/**
 * Pages' connector calls (`use("mcp")`), and the connectors themselves: one {@link ConnectorsHost} for the computer,
 * which type servers reach too (Type API `mcp.tools` and `mcp.call`), so a connector runs once whoever uses it.
 *
 * A page's call (`mcp.page.call`, streamed as `McpStreamEvent`s) goes through, in order:
 *
 * 1. The declaration (`capabilities.mcp.servers` in the artifact's record): a tool it does not name is
 *    `not_in_manifest`, before anything is asked or started.
 * 2. The connector: a `connectors.json` key that is not there is `server_not_found`; a `host:<name>` no connected agent
 *    app lends (adapters with `caps.mcp`, the artifact owner's app first) is `server_not_connected`.
 * 3. The person's permission for the connector (`grants.json`, per artifact). Without one the call waits on a
 *    question (`mcp/ask` on the Library event stream: every Shell showing the artifact opens it, the first answer
 *    counts); a `watchTool` poll never asks and fails `consent_required`. "Don't allow" holds for the artifact, in
 *    memory. A lent server's permission names the app that lent it: another app lending the same name asks again.
 * 4. The tool: one the connector marks `readOnlyHint: true` runs. Any other waits on a confirmation naming the tool
 *    and its whole arguments, unless the person remembered it (`always` for the tool); a poll fails
 *    `approval_required`. Arguments larger than {@link MCP_CONFIRM_INPUT_MAX_BYTES} as indented JSON are refused
 *    (`bad_request`) before any dialog. One confirmation of an artifact is open at a time (the others wait behind
 *    it), and "Don't allow" on one refuses that tool of the artifact for a cooldown without asking again.
 * 5. The limits of an artifact: {@link MCP_PAGE_MAX_RUNNING} calls run at once, {@link MCP_PAGE_MAX_WAITING} more
 *    wait, and {@link MCP_PAGE_PER_ARTIFACT_PER_HOUR} calls run per hour; past them a call is `rate_limited`.
 * 6. The call, then one count for its connector and tool (`connector-usage.json`, never the arguments or result),
 *    written in batches.
 */

import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  MCP_APP_RESOURCE_MAX_BYTES,
  MCP_CALL_TIMEOUT_MS,
  MCP_CONFIRM_INPUT_MAX_BYTES,
  MCP_HOST_PREFIX,
  MCP_INPUT_MAX_BYTES,
  MCP_PAGE_MAX_RUNNING,
  MCP_PAGE_MAX_WAITING,
  MCP_PAGE_PER_ARTIFACT_PER_HOUR,
  SAMPLE_CONSENT_COOLDOWN_MS,
  SAMPLE_STREAM_CONTENT_TYPE,
  OpenArtifactsError,
  declaredMcpServers,
  hostServerName,
  mcpDeclarationProblem,
  mcpConfirmArgumentsText,
  mcpPayloadOf,
  mcpToolDeclared,
  type FrameMcpState,
  type HarnessMcpListToolsParams,
  type HarnessMcpListToolsResult,
  type HarnessMcpCallToolParams,
  type McpAskEvent,
  type McpDeclaredServer,
  type McpRemember,
  type McpServerGrant,
  type McpStreamEvent,
  type McpUsageCount,
  type PageMcpAppResource,
  type PageMcpError,
  type PageMcpErrorCode,
  type PageMcpLibraryEvent,
  type PageMcpListResult,
  type PageMcpServerInfo,
  type PageMcpToolAnnotations,
  type PageMcpToolDescription,
  type PageMcpToolResult,
} from '@openartifactsai/protocol';
import { ConnectorsHost, McpError, connectorsFile, parseConnectors, type ConnectorToolInfo } from '@openartifactsai/server-sdk/connectors';
import { readFileSync } from 'node:fs';
import type { GrantStore } from './models/grants.ts';
import { openArtifactsHome, readJson, writeJson } from './paths.ts';

/** An artifact as a page's connector call needs it. */
export interface McpArtifact {
  id: string;
  title: string;
  typeNotice?: string;
  capabilities?: Record<string, unknown> | null;
  /** The app whose session owns the artifact: its adapter is asked first for a `host:` server. */
  ownerHarness?: string | null;
}

/** A connected adapter that lends its app's MCP servers (`caps.mcp`, Harness feature `mcp.proxy`). */
export interface McpHostAdapter {
  harness: string;
  /** The app's name, as a connect question names the lender. */
  title?: string;
  /** A key for the connection (cached tool lists are dropped when it goes). */
  key: string;
  listTools(params: HarnessMcpListToolsParams): Promise<HarnessMcpListToolsResult>;
  callTool(params: HarnessMcpCallToolParams, signal: AbortSignal): Promise<PageMcpToolResult>;
}

export interface PageMcpOptions {
  grants: GrantStore;
  emit(event: PageMcpLibraryEvent): void;
  /** Whether a Shell may be showing the artifact (one that can open the question). */
  shellShowing(artifactId: string): boolean;
  /** The artifact's Shell page, where the person can answer. */
  shellUrl(artifactId: string): string;
  /** The adapters that lend MCP servers now. */
  hosts(): McpHostAdapter[];
  log(line: string): void;
  connectors?: ConnectorsHost;
  /** Where the per-tool call counts are kept (default `<home>/connector-usage.json`). */
  usageFile?: string;
  /**
   * How long "Don't allow" on a confirmation refuses that tool of the artifact without asking, ms. Default
   * {@link SAMPLE_CONSENT_COOLDOWN_MS}, as for the model dialog.
   */
  confirmCooldownMs?: number;
  /** How long counted calls wait before they are written, ms (default 1000). */
  usageFlushMs?: number;
  /** Calls per artifact per hour (default {@link MCP_PAGE_PER_ARTIFACT_PER_HOUR}; tests). */
  perArtifactPerHour?: number;
  now?: () => number;
}


/** A failure of a page's call, with its page code. */
export class PageMcpFailure extends Error {
  readonly code: PageMcpErrorCode;
  readonly retryable?: boolean;
  readonly retryAfterMs?: number;
  readonly result?: PageMcpToolResult;
  constructor(code: PageMcpErrorCode, message: string, extra: { retryable?: boolean; retryAfterMs?: number; result?: PageMcpToolResult } = {}) {
    super(message);
    this.code = code;
    if (extra.retryable) this.retryable = true;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
    if (extra.result) this.result = extra.result;
  }
}

const fail = (code: PageMcpErrorCode, message: string, extra?: ConstructorParameters<typeof PageMcpFailure>[2]): PageMcpFailure => new PageMcpFailure(code, message, extra);

/** The page error body of anything thrown. */
export function pageMcpErrorOf(error: unknown, server?: string, tool?: string): PageMcpError {
  const where = { ...(server ? { server } : {}), ...(tool ? { tool } : {}) };
  if (error instanceof PageMcpFailure) {
    return {
      code: error.code,
      message: error.message,
      ...where,
      ...(error.retryable ? { retryable: true } : {}),
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.result ? { result: error.result } : {}),
    };
  }
  return { code: 'upstream_error', message: error instanceof Error ? error.message : String(error), ...where, retryable: true };
}

/** A connector client's failure as the page hears it. */
function connectorFailure(error: unknown, server: string): PageMcpFailure {
  if (error instanceof PageMcpFailure) return error;
  if (error instanceof McpError) {
    if (error.code === 'needs_reauth') return fail('needs_reauth', error.message);
    // The client says it could not start or reach the server: for a page that is a connector that is down.
    if (error.code === 'server_not_connected') return fail('server_unavailable', error.message, { retryable: true });
    return fail('upstream_error', error.message, error.retryable ? { retryable: true } : {});
  }
  return fail('upstream_error', `${server}: ${error instanceof Error ? error.message : String(error)}`, { retryable: true });
}

/** An adapter's refusal (a JSON-RPC error with `data.code`) as the page hears it. */
function hostFailure(error: unknown, server: string): PageMcpFailure {
  if (error instanceof PageMcpFailure) return error;
  const e = error as { code?: unknown; data?: { code?: unknown; retryAfterMs?: unknown }; message?: unknown } | null;
  const code = typeof e?.data?.code === 'string' ? e.data.code : typeof e?.code === 'string' ? e.code : '';
  const message = typeof e?.message === 'string' ? e.message : `${server} did not answer.`;
  if (code === 'rate_limited') return fail('rate_limited', message, { retryable: true, ...(typeof e?.data?.retryAfterMs === 'number' ? { retryAfterMs: e.data.retryAfterMs } : {}) });
  if (code === 'needs_reauth') return fail('needs_reauth', message);
  if (code === 'server_unavailable' || code === 'disconnected') return fail('server_unavailable', message, { retryable: true });
  if (code === 'timeout') return fail('upstream_error', message, { retryable: true });
  return fail('upstream_error', message);
}

/** The tool result as it may cross to the page: content always an array, the rest kept as the server sent it. */
function resultOf(value: unknown): PageMcpToolResult {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const out: PageMcpToolResult = { ...(raw as object), content: Array.isArray(raw.content) ? (raw.content as PageMcpToolResult['content']) : [] };
  if (!raw.structuredContent || typeof raw.structuredContent !== 'object' || Array.isArray(raw.structuredContent)) delete out.structuredContent;
  if (raw.isError !== true) delete out.isError;
  return out;
}

const annotationsOf = (value: unknown): PageMcpToolAnnotations | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const out: PageMcpToolAnnotations = {};
  for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) if (typeof v[key] === 'boolean') out[key] = v[key] as boolean;
  if (typeof v.title === 'string') out.title = v.title;
  return Object.keys(out).length ? out : undefined;
};

/** One tool as the daemon keeps it from a listing. */
interface ToolMeta {
  name: string;
  description?: string;
  annotations?: PageMcpToolAnnotations;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** The page it shows its answers in, and whether that page may not call it. */
  app?: string;
  forApps?: boolean;
}

const metaOf = (tool: ConnectorToolInfo | HarnessMcpListToolsResult['servers'][number]['tools'][number]): ToolMeta => {
  const annotations = annotationsOf((tool as { annotations?: unknown }).annotations);
  const t = tool as { name: string; description?: unknown; inputSchema?: unknown; outputSchema?: unknown; app?: unknown; forApps?: unknown };
  return {
    name: t.name,
    ...(typeof t.description === 'string' ? { description: t.description } : {}),
    ...(annotations ? { annotations } : {}),
    ...(t.inputSchema && typeof t.inputSchema === 'object' ? { inputSchema: t.inputSchema as Record<string, unknown> } : {}),
    ...(t.outputSchema && typeof t.outputSchema === 'object' ? { outputSchema: t.outputSchema as Record<string, unknown> } : {}),
    ...(typeof t.app === 'string' ? { app: t.app } : {}),
    ...(t.forApps === false ? { forApps: false } : {}),
  };
};

/** How long a server's tool list is used before it is read again, ms. */
const TOOLS_TTL_MS = 60_000;
/** How long an adapter's `mcp.listTools` may take, ms. */
const HOST_LIST_TIMEOUT_MS = 15_000;
/** How long a connector may take to give a page of an app, ms. */
const MCP_APP_READ_TIMEOUT_MS = 30_000;
const CLOSED_KEPT = 200;
export const MCP_ASK_PREFIX = 'mcpask_';

interface Waiter {
  view: string;
  resolve(answer: { remember: McpRemember }): void;
  reject(error: unknown): void;
}

interface PendingAsk {
  event: McpAskEvent;
  waiters: Set<Waiter>;
  /** The app that lends the server (a connect question about a `host:` server): its permission records it. */
  lender?: { harness: string; title: string };
}

/** `connector-usage.json`: artifact → server → tool → counts. */
type UsageFile = { artifacts?: Record<string, Record<string, Record<string, { calls: number; errors: number; last: string }>>> };

/** The names `connectors.json` sets up (an unreadable file sets up none). */
export function configuredConnectorNames(file: string = connectorsFile()): string[] {
  try {
    return [...parseConnectors(readFileSync(file, 'utf8')).keys()];
  } catch {
    return [];
  }
}

/**
 * What `Artifact` publish says of a page's `mcp` declaration: its shape problem (refused), or the declared connectors
 * this computer has not set up (a note; `host:` servers are lent by agent apps, so they are not listed).
 */
export function mcpPublishCheck(capabilities: Record<string, unknown> | null | undefined, names: () => string[] = configuredConnectorNames): { problem: string | null; notes: string[] } {
  const config = capabilities && typeof capabilities === 'object' ? capabilities.mcp : undefined;
  if (config === undefined || config === false) return { problem: null, notes: [] };
  if (config === true) {
    return { problem: null, notes: ['mcp: declared without its tools, so every call answers server_not_connected. Declare {"mcp": {"servers": [{"server": "<name in connectors.json>", "tools": ["<tool>"]}]}}.'] };
  }
  const problem = mcpDeclarationProblem(config);
  if (problem) return { problem, notes: [] };
  const configured = new Set(names());
  const missing = declaredMcpServers(capabilities).map((s) => s.server).filter((s) => !hostServerName(s) && !configured.has(s));
  const file = connectorsFile();
  return {
    problem: null,
    notes: missing.length
      ? [`mcp: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set up on this computer (${file}), so calls to ${missing.length === 1 ? 'it' : 'them'} answer server_not_found until the person adds ${missing.length === 1 ? 'it' : 'them'}; the page should handle that.`]
      : [],
  };
}

export class PageMcpService {
  readonly connectors: ConnectorsHost;
  readonly #o: PageMcpOptions;
  readonly #usageFile: string;
  readonly #tools = new Map<string, { at: number; tools: Map<string, ToolMeta>; authStatus: 'connected' | 'needs_reauth' }>();
  readonly #hostLists = new Map<string, { at: number; list: HarnessMcpListToolsResult }>();
  readonly #asks = new Map<string, PendingAsk>();
  /** The open connect question of each artifact and server. */
  readonly #connectAsk = new Map<string, string>();
  readonly #closed: string[] = [];
  /** Where the person said no to a connector, for the artifact (every view of it): `artifact\nserver`. */
  readonly #declined = new Set<string>();
  /** Until when a refused confirmation keeps refusing: `artifact\nserver\ntool` → ms. */
  readonly #confirmCooldown = new Map<string, number>();
  /** The confirmation shown for each artifact (one at a time), and the calls waiting to show theirs. */
  readonly #confirmOpen = new Map<string, string>();
  readonly #confirmQueue = new Map<string, Array<() => void>>();
  /** Calls of each artifact under way (running or waiting), and those running their tool. */
  readonly #inFlight = new Map<string, number>();
  readonly #running = new Map<string, number>();
  readonly #runQueue = new Map<string, Array<() => void>>();
  /** When each artifact's calls of the last hour ran, oldest first. */
  readonly #hour = new Map<string, number[]>();
  readonly #now: () => number;
  /** The counts, read once and written in batches. */
  #usage: UsageFile | null = null;
  #usageTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: PageMcpOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.connectors = options.connectors ?? new ConnectorsHost({ log: (line) => options.log(line) });
    this.#usageFile = options.usageFile ?? join(openArtifactsHome(), 'connector-usage.json');
  }

  // ---- the raw connectors (a type's own editor) ------------------------------------------------------------------

  /** `type.mcp.tools`. */
  async rawTools(server?: string): Promise<{ servers: Awaited<ReturnType<ConnectorsHost['listTools']>> }> {
    return { servers: await this.connectors.listTools(server) };
  }

  /** `type.mcp.call`: the tool's answer; a connector failure is thrown as an {@link McpError}. */
  rawCall(body: { server?: unknown; tool?: unknown; args?: unknown; timeoutMs?: unknown }, signal: AbortSignal): Promise<unknown> {
    if (typeof body.server !== 'string' || !body.server || typeof body.tool !== 'string' || !body.tool) throw new OpenArtifactsError('invalid_argument', 'server and tool are required.');
    const args = body.args ?? {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new OpenArtifactsError('invalid_argument', 'args must be an object.');
    const timeoutMs = typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0 ? body.timeoutMs : undefined;
    return this.connectors.callTool(body.server, body.tool, args as Record<string, unknown>, { signal, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  }

  // ---- tools of a server -------------------------------------------------------------------------------------------

  /** The adapters to ask for a `host:` server: the owner's app first. */
  #hostOrder(artifact: McpArtifact): McpHostAdapter[] {
    const all = this.#o.hosts();
    const owner = artifact.ownerHarness ?? null;
    return [...all.filter((h) => h.harness === owner), ...all.filter((h) => h.harness !== owner)];
  }

  #cachedHostList(host: McpHostAdapter, artifactId: string, mode?: 'status'): HarnessMcpListToolsResult | undefined {
    const have = this.#hostLists.get(`${host.key}\n${artifactId}`);
    return have && (mode === 'status' || Date.now() - have.at < TOOLS_TTL_MS) ? have.list : undefined;
  }

  /** An adapter lists its servers for one artifact: its listing is kept for that artifact only. */
  async #hostList(host: McpHostAdapter, artifactId: string): Promise<HarnessMcpListToolsResult> {
    const cached = this.#cachedHostList(host, artifactId);
    if (cached) return cached;
    const list = await Promise.race([
      host.listTools({ artifactId }),
      new Promise<never>((_, reject) => setTimeout(() => reject(fail('upstream_error', `${host.harness} did not list its MCP servers in time.`, { retryable: true })), HOST_LIST_TIMEOUT_MS).unref?.()),
    ]);
    const clean: HarnessMcpListToolsResult = { servers: Array.isArray(list?.servers) ? list.servers.filter((s) => s && typeof s.server === 'string' && Array.isArray(s.tools)) : [] };
    this.#hostLists.set(`${host.key}\n${artifactId}`, { at: Date.now(), list: clean });
    return clean;
  }

  /** The adapter lending `name` (owner's app first), and that server's listing; `server_not_connected` when none. */
  async #hostOf(artifact: McpArtifact, name: string): Promise<{ host: McpHostAdapter; server: HarnessMcpListToolsResult['servers'][number] }> {
    for (const host of this.#hostOrder(artifact)) {
      try {
        const found = (await this.#hostList(host, artifact.id)).servers.find((s) => s.server === name);
        if (found) return { host, server: found };
      } catch (error) {
        this.#o.log(`mcp: ${host.harness} could not list its servers: ${(error as Error)?.message ?? error}`);
      }
    }
    throw fail('server_not_connected', `No connected agent app lends the MCP server ${name} (host:${name}). Open the app that has it, with Open Artifacts' plugin.`);
  }

  /** A configured connector's tools (read again after {@link TOOLS_TTL_MS}). */
  async #connectorTools(server: string): Promise<{ tools: Map<string, ToolMeta>; authStatus: 'connected' | 'needs_reauth' }> {
    const have = this.#tools.get(server);
    if (have && Date.now() - have.at < TOOLS_TTL_MS) return have;
    const [entry] = await this.connectors.listTools(server);
    if (!entry) throw fail('server_not_found', `No connector named "${server}" is set up in ${this.connectors.file}.`);
    if (entry.authStatus === 'needs_auth') throw fail('needs_reauth', entry.error ?? `${server} refused its credentials.`);
    if (entry.authStatus !== 'connected') throw fail('server_unavailable', entry.error ?? `${server} is turned off in ${this.connectors.file}.`, { retryable: entry.authStatus === 'error' });
    const out = { at: Date.now(), tools: new Map((entry.tools ?? []).map((t) => [t.name, metaOf(t)] as const)), authStatus: 'connected' as const };
    this.#tools.set(server, out);
    return out;
  }

  /** Whether `server` is a page's connector of this computer, a lent one, or neither (`server_not_found`). */
  #checkServer(server: string): void {
    if (hostServerName(server)) return;
    if (!this.connectors.names().includes(server)) {
      throw fail('server_not_found', `No connector named "${server}" is set up on this computer (${this.connectors.file}). Names are case-sensitive.`);
    }
  }

  async #toolMeta(artifact: McpArtifact, server: string, tool: string): Promise<ToolMeta> {
    const lent = hostServerName(server);
    const tools = lent ? new Map((await this.#hostOf(artifact, lent)).server.tools.map((t) => [t.name, metaOf(t)] as const)) : (await this.#connectorTools(server)).tools;
    const meta = tools.get(tool);
    if (!meta) throw fail('bad_request', `${server} has no tool ${tool} (the page declares it, but the connector does not list it).`);
    return meta;
  }

  // ---- the page's calls ----------------------------------------------------------------------------------------------

  #declared(artifact: McpArtifact): McpDeclaredServer[] {
    return declaredMcpServers(artifact.capabilities ?? null);
  }

  #grant(artifactId: string, server: string): McpServerGrant | null {
    return this.#o.grants.read().artifacts?.[artifactId]?.mcp?.[server] ?? null;
  }

  /**
   * The permission for a server as it holds now: for a lent server, only while the app that lends it is the one the
   * person allowed (`lender`); another app lending the same name is asked about again.
   */
  #grantNow(artifactId: string, server: string, host?: McpHostAdapter | null): McpServerGrant | null {
    const grant = this.#grant(artifactId, server);
    if (!grant || !hostServerName(server) || !host) return grant;
    return grant.lender === host.harness ? grant : null;
  }

  /** `mcp.page.state`: each declared connector's permission, as `permissions.state("mcp:<server>")` reads it. */
  state(artifact: McpArtifact, view: string): FrameMcpState {
    const servers: FrameMcpState['servers'] = {};
    for (const { server } of this.#declared(artifact)) {
      void view;
      servers[server] = this.#grant(artifact.id, server) ? 'granted' : this.#declined.has(`${artifact.id}\n${server}`) ? 'denied' : 'prompt';
    }
    return { servers };
  }

  /** `mcp.page.tools`: the declared connectors; their declared tools' details only once the person allowed them. */
  async tools(artifact: McpArtifact, server?: string): Promise<PageMcpListResult> {
    const declared = this.#declared(artifact).filter((s) => server === undefined || s.server === server);
    if (server !== undefined && !declared.length) throw fail('not_in_manifest', `The page does not declare the connector ${server}.`);
    const servers = await Promise.all(
      declared.map(async ({ server: name, tools }): Promise<PageMcpServerInfo> => {
        const kind = hostServerName(name) ? 'host' : 'connector';
        const names = (): PageMcpServerInfo => ({ server: name, kind, authStatus: 'unknown', tools: tools.map((t) => ({ name: t })) });
        if (!this.#grant(artifact.id, name)) return names();
        try {
          const lent = hostServerName(name);
          let listed: Map<string, ToolMeta>;
          let authStatus: 'connected' | 'needs_reauth' = 'connected';
          if (lent) {
            const found = await this.#hostOf(artifact, lent);
            if (!this.#grantNow(artifact.id, name, found.host)) return names();
            listed = new Map(found.server.tools.map((t) => [t.name, metaOf(t)] as const));
            if (found.server.authStatus === 'needs_reauth') authStatus = 'needs_reauth';
          } else {
            this.#checkServer(name);
            listed = (await this.#connectorTools(name)).tools;
          }
          return {
            server: name,
            kind,
            authStatus,
            tools: tools.flatMap((t) => {
              const meta = listed.get(t);
              return meta ? [{ name: t, ...(meta.description ? { description: meta.description } : {}), ...(meta.annotations ? { annotations: meta.annotations } : {}) }] : [];
            }),
          };
        } catch (error) {
          if (error instanceof PageMcpFailure && error.code === 'needs_reauth') return { ...names(), authStatus: 'needs_reauth' };
          return names();
        }
      }),
    );
    return { servers };
  }

  /** A declared tool, once the person allowed its connector. */
  async #allowedTool(artifact: McpArtifact, server: string, tool: string): Promise<ToolMeta> {
    if (!mcpToolDeclared(this.#declared(artifact), server, tool)) throw fail('not_in_manifest', `The page does not declare ${tool} of ${server}.`);
    this.#checkServer(server);
    const lentName = hostServerName(server);
    const lender = lentName ? (await this.#hostOf(artifact, lentName).catch((error) => { throw hostFailure(error, server); })).host : null;
    if (!this.#grantNow(artifact.id, server, lender)) throw fail('consent_required', `The person has not allowed this page to use ${server} yet; a callTool asks them.`);
    return this.#toolMeta(artifact, server, tool).catch((error) => {
      throw lentName ? hostFailure(error, server) : connectorFailure(error, server);
    });
  }

  /** `mcp.page.describe`: a declared tool's schemas, once the person allowed its connector. */
  async describe(artifact: McpArtifact, server: string, tool: string): Promise<PageMcpToolDescription> {
    const meta = await this.#allowedTool(artifact, server, tool);
    return {
      name: meta.name,
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.annotations ? { annotations: meta.annotations } : {}),
      inputSchema: meta.inputSchema ?? { type: 'object' },
      ...(meta.outputSchema ? { outputSchema: meta.outputSchema } : {}),
    };
  }

  /**
   * `mcp.page.app`: the page a declared tool shows its answers in, or another resource (`uri`) that page asks for,
   * once the person allowed the connector. Only what a connector offers as an app's (`ui://`): its other resources are
   * nothing the page declared. An agent app lends its tools without their apps.
   */
  async app(artifact: McpArtifact, server: string, tool: string, uri?: string): Promise<PageMcpAppResource> {
    if (hostServerName(server)) throw fail('bad_request', `${server} is lent by an agent app, which lends its tools without their apps.`);
    const { app } = await this.#allowedTool(artifact, server, tool);
    if (!app) throw fail('bad_request', `${tool} of ${server} has no app.`);
    const address = uri ?? app;
    if (!address.startsWith('ui://')) throw fail('bad_request', `${address.slice(0, 200)} is not a resource of an app (ui://).`);
    this.#perHour(artifact.id, server);
    try {
      const contents = await this.connectors.readResource(server, address, { timeoutMs: MCP_APP_READ_TIMEOUT_MS });
      if (Buffer.byteLength(JSON.stringify(contents)) > MCP_APP_RESOURCE_MAX_BYTES) throw fail('upstream_error', `${address} of ${server} is larger than ${MCP_APP_RESOURCE_MAX_BYTES} bytes.`);
      const { tools } = await this.#connectorTools(server);
      const declared = this.#declared(artifact).find((s) => s.server === server)?.tools ?? [];
      return { contents, notForApps: declared.filter((name) => tools.get(name)?.forApps === false) };
    } catch (error) {
      throw connectorFailure(error, server);
    }
  }

  /**
   * `mcp.page.call`, as NDJSON on `res`: every outcome is a line (`done` or `error`), never an HTTP status. The
   * request closing (the page cancelled or left) aborts it.
   */
  async stream(artifact: McpArtifact, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const abort = new AbortController();
    let ended = false;
    const write = (event: McpStreamEvent): void => {
      if (ended || res.writableEnded || res.destroyed) return;
      res.write(`${JSON.stringify(event)}\n`);
    };
    res.writeHead(200, { 'Content-Type': SAMPLE_STREAM_CONTENT_TYPE, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.on('close', () => {
      if (!ended) abort.abort();
    });
    const server = typeof body.server === 'string' ? body.server : '';
    const tool = typeof body.tool === 'string' ? body.tool : '';
    try {
      const out = await this.call(artifact, body, abort.signal, write);
      write({ t: 'done', ...out, payload: mcpPayloadOf(out.result) });
    } catch (error) {
      const e = abort.signal.aborted ? pageMcpErrorOf(fail('cancelled', 'The call was cancelled.'), server, tool) : pageMcpErrorOf(error, server, tool);
      write({ t: 'error', ...e });
    }
    ended = true;
    if (!res.writableEnded) res.end();
  }

  /** One page call through every check (see the module comment); `write` takes its `wait` and `ask` lines. */
  async call(artifact: McpArtifact, body: Record<string, unknown>, signal: AbortSignal, write: (event: McpStreamEvent) => void = () => undefined): Promise<{ result: PageMcpToolResult; readOnly: boolean }> {
    const view = typeof body.view === 'string' && body.view ? body.view.slice(0, 200) : '';
    if (!view) throw fail('bad_request', 'view: the id of the view that calls.');
    const server = typeof body.server === 'string' ? body.server : '';
    const tool = typeof body.tool === 'string' ? body.tool : '';
    if (!server || !tool) throw fail('bad_request', 'callTool(server, tool, input): server and tool are strings.');
    const input = body.input === undefined || body.input === null ? {} : body.input;
    if (typeof input !== 'object' || Array.isArray(input)) throw fail('bad_request', 'callTool: input is an object of the tool\'s arguments.');
    if (Buffer.byteLength(JSON.stringify(input)) > MCP_INPUT_MAX_BYTES) throw fail('bad_request', `callTool: input is larger than ${MCP_INPUT_MAX_BYTES} bytes.`);
    const watch = body.watch === true;
    const declared = this.#declared(artifact);
    if (!mcpToolDeclared(declared, server, tool)) throw fail('not_in_manifest', `The page does not declare ${tool} of ${server}: add it to capabilities.mcp.servers.`);
    this.#checkServer(server);
    // At most MCP_PAGE_MAX_RUNNING calls of an artifact run and MCP_PAGE_MAX_WAITING more wait; the rest are refused.
    const inFlight = this.#inFlight.get(artifact.id) ?? 0;
    if (inFlight >= MCP_PAGE_MAX_RUNNING + MCP_PAGE_MAX_WAITING) {
      throw fail('rate_limited', `This page has ${inFlight} connector calls under way: at most ${MCP_PAGE_MAX_RUNNING} run and ${MCP_PAGE_MAX_WAITING} wait.`, { retryable: true, retryAfterMs: 1000 });
    }
    this.#inFlight.set(artifact.id, inFlight + 1);
    try {
      return await this.#call(artifact, { view, server, tool, input: input as Record<string, unknown>, watch, declared }, signal, write);
    } finally {
      const left = (this.#inFlight.get(artifact.id) ?? 1) - 1;
      if (left > 0) this.#inFlight.set(artifact.id, left);
      else this.#inFlight.delete(artifact.id);
    }
  }

  async #call(
    artifact: McpArtifact,
    c: { view: string; server: string; tool: string; input: Record<string, unknown>; watch: boolean; declared: McpDeclaredServer[] },
    signal: AbortSignal,
    write: (event: McpStreamEvent) => void,
  ): Promise<{ result: PageMcpToolResult; readOnly: boolean }> {
    const { view, server, tool, input, watch, declared } = c;
    const lent = hostServerName(server);
    // A lent server no app lends now is said before the person is asked about it.
    const lender = lent ? (await this.#hostOf(artifact, lent)).host : null;
    // The connector, then (after reading whether the tool only reads) this call.
    if (this.#declined.has(`${artifact.id}\n${server}`)) throw fail('not_granted', `The person did not allow this page to use ${server}.`);
    if (!this.#grantNow(artifact.id, server, lender)) {
      if (watch) throw fail('consent_required', `The person has not allowed this page to use ${server} yet: a callTool asks them, a watch does not.`);
      await this.#ask(artifact, view, server, declared, null, signal, write, lender);
    }
    const meta = await this.#toolMeta(artifact, server, tool).catch((error) => {
      throw lent ? hostFailure(error, server) : connectorFailure(error, server);
    });
    const readOnly = meta.annotations?.readOnlyHint === true;
    if (!readOnly && this.#grantNow(artifact.id, server, lender)?.tools[tool] !== 'always') {
      if (watch) throw fail('approval_required', `${tool} of ${server} is not read-only: each call needs the person's confirmation, which a watch cannot ask.`);
      const shown = Buffer.byteLength(mcpConfirmArgumentsText(input));
      if (shown > MCP_CONFIRM_INPUT_MAX_BYTES) {
        throw fail('bad_request', `callTool: ${tool} needs the person's confirmation, which shows the whole arguments: they are ${shown} bytes as indented JSON, more than ${MCP_CONFIRM_INPUT_MAX_BYTES}.`);
      }
      await this.#confirm(artifact, view, server, tool, declared, { tool, input, ...(meta.annotations?.destructiveHint === true ? { destructive: true } : {}) }, signal, write, lender);
    }
    if (signal.aborted) throw fail('cancelled', 'The call was cancelled.');
    this.#perHour(artifact.id, server);
    await this.#slot(artifact.id, signal);
    let result: PageMcpToolResult;
    try {
      if (lent) {
        const { host } = await this.#hostOf(artifact, lent);
        const id = `mcpc_${randomBytes(9).toString('base64url')}`;
        result = resultOf(await host.callTool({ id, server: lent, tool, arguments: input as Record<string, unknown>, artifactId: artifact.id }, signal));
      } else {
        result = resultOf(await this.connectors.callTool(server, tool, input as Record<string, unknown>, { signal, timeoutMs: MCP_CALL_TIMEOUT_MS }));
      }
    } catch (error) {
      this.#count(artifact.id, server, tool, false);
      if (signal.aborted) throw fail('cancelled', 'The call was cancelled.');
      throw lent ? hostFailure(error, server) : connectorFailure(error, server);
    } finally {
      this.#release(artifact.id);
    }
    this.#count(artifact.id, server, tool, result.isError !== true);
    return { result, readOnly };
  }

  /** One of the artifact's calls of this hour, or `rate_limited` past {@link MCP_PAGE_PER_ARTIFACT_PER_HOUR}. */
  #perHour(artifactId: string, server: string): void {
    const cap = this.#o.perArtifactPerHour ?? MCP_PAGE_PER_ARTIFACT_PER_HOUR;
    const now = this.#now();
    const times = (this.#hour.get(artifactId) ?? []).filter((at) => at > now - 3_600_000);
    if (times.length >= cap) {
      this.#hour.set(artifactId, times);
      throw fail('rate_limited', `This page called its connectors ${times.length} times in the last hour (at most ${cap}); ${server} was not called.`, {
        retryable: true,
        retryAfterMs: Math.max(1000, times[0]! + 3_600_000 - now),
      });
    }
    times.push(now);
    this.#hour.set(artifactId, times);
  }

  /** Waits for one of the artifact's {@link MCP_PAGE_MAX_RUNNING} running places. */
  #slot(artifactId: string, signal: AbortSignal): Promise<void> {
    const running = this.#running.get(artifactId) ?? 0;
    if (running < MCP_PAGE_MAX_RUNNING) {
      this.#running.set(artifactId, running + 1);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const queue = this.#runQueue.get(artifactId) ?? [];
      this.#runQueue.set(artifactId, queue);
      const go = (): void => {
        signal.removeEventListener('abort', onAbort);
        this.#running.set(artifactId, (this.#running.get(artifactId) ?? 0) + 1);
        resolve();
      };
      const onAbort = (): void => {
        const at = queue.indexOf(go);
        if (at >= 0) queue.splice(at, 1);
        reject(fail('cancelled', 'The call was cancelled.'));
      };
      queue.push(go);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  #release(artifactId: string): void {
    const left = (this.#running.get(artifactId) ?? 1) - 1;
    if (left > 0) this.#running.set(artifactId, left);
    else this.#running.delete(artifactId);
    const next = this.#runQueue.get(artifactId)?.shift();
    if (!this.#runQueue.get(artifactId)?.length) this.#runQueue.delete(artifactId);
    next?.();
  }

  /**
   * A confirmation of one call: refused at once while a "Don't allow" of that tool cools down; shown when no other
   * confirmation of the artifact is open, else after it (the person answers one at a time).
   */
  async #confirm(
    artifact: McpArtifact,
    view: string,
    server: string,
    tool: string,
    declared: McpDeclaredServer[],
    confirm: NonNullable<McpAskEvent['confirm']>,
    signal: AbortSignal,
    write: (event: McpStreamEvent) => void,
    lender: McpHostAdapter | null,
  ): Promise<void> {
    const cooling = (): void => {
      const until = this.#confirmCooldown.get(`${artifact.id}\n${server}\n${tool}`) ?? 0;
      const left = until - this.#now();
      if (left > 0) throw fail('not_granted', `The person did not allow ${tool} of ${server} a moment ago; the page is not asked again for ${Math.ceil(left / 1000)} s.`, { retryAfterMs: left });
    };
    cooling();
    while (this.#confirmOpen.has(artifact.id)) {
      write({ t: 'wait' });
      await new Promise<void>((resolve, reject) => {
        const queue = this.#confirmQueue.get(artifact.id) ?? [];
        this.#confirmQueue.set(artifact.id, queue);
        const go = (): void => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = (): void => {
          const at = queue.indexOf(go);
          if (at >= 0) queue.splice(at, 1);
          reject(fail('cancelled', 'The call was cancelled.'));
        };
        if (signal.aborted) return onAbort();
        queue.push(go);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      // What the answer to the one before said may settle this one; one settled so, with no dialog of its own to close,
      // lets the next waiting one go.
      let settled = true;
      try {
        cooling();
        if (this.#grantNow(artifact.id, server, lender)?.tools[tool] === 'always') return;
        if (!this.#grantNow(artifact.id, server, lender)) throw fail('not_granted', `The page's permission for ${server} was taken back.`);
        settled = false;
      } finally {
        if (settled) this.#nextConfirm(artifact.id);
      }
    }
    await this.#ask(artifact, view, server, declared, confirm, signal, write, lender);
  }

  // ---- the person's questions --------------------------------------------------------------------------------------

  #ask(
    artifact: McpArtifact,
    view: string,
    server: string,
    declared: McpDeclaredServer[],
    confirm: McpAskEvent['confirm'] | null,
    signal: AbortSignal,
    write: (event: McpStreamEvent) => void,
    lender: McpHostAdapter | null = null,
  ): Promise<{ remember: McpRemember }> {
    const key = `${artifact.id}\n${server}`;
    let askId = confirm ? undefined : this.#connectAsk.get(key);
    let ask = askId ? this.#asks.get(askId) : undefined;
    if (!ask) {
      askId = `${MCP_ASK_PREFIX}${randomBytes(9).toString('base64url')}`;
      const lentBy = lender ? { harness: lender.harness, title: lender.title || lender.harness } : undefined;
      const event: McpAskEvent = {
        type: 'mcp/ask',
        ask: askId,
        artifactId: artifact.id,
        cap: 'mcp',
        title: artifact.title,
        ...(artifact.typeNotice ? { typeNotice: artifact.typeNotice } : {}),
        server,
        host: !!hostServerName(server),
        tools: declared.find((s) => s.server === server)?.tools ?? [],
        ...(lentBy ? { lender: lentBy.title } : {}),
        ...(confirm ? { confirm } : {}),
      };
      ask = { event, waiters: new Set(), ...(lentBy ? { lender: lentBy } : {}) };
      this.#asks.set(askId, ask);
      if (!confirm) this.#connectAsk.set(key, askId);
      else this.#confirmOpen.set(artifact.id, askId);
      this.#o.emit(event);
    }
    const pending = ask;
    const id = askId!;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        pending.waiters.delete(waiter);
        if (!pending.waiters.size && this.#asks.get(id) === pending) this.#close(id, false);
        reject(fail('cancelled', 'The call was cancelled.'));
      };
      const waiter: Waiter = {
        view,
        resolve: (answer) => {
          signal.removeEventListener('abort', onAbort);
          resolve(answer);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      if (signal.aborted) return reject(fail('cancelled', 'The call was cancelled.'));
      pending.waiters.add(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
      write({ t: 'wait' });
      if (!this.#o.shellShowing(artifact.id)) write({ t: 'ask', url: this.#o.shellUrl(artifact.id) });
    });
  }

  /** Whether an ask id is one of this service's (answered through `grants.answer`). */
  owns(ask: unknown): boolean {
    return typeof ask === 'string' && ask.startsWith(MCP_ASK_PREFIX);
  }

  /** The open questions (of one artifact): a Shell that connects late opens them. */
  pending(artifactId?: string): McpAskEvent[] {
    return [...this.#asks.values()].map((a) => a.event).filter((e) => !artifactId || e.artifactId === artifactId);
  }

  /**
   * `grants.answer` for an `mcp/ask`: allowing records the connector (and, for a confirmation, what `remember` says)
   * and lets the waiting calls go on; anything else refuses them. A connector "Don't allow" holds for those views.
   */
  answer(request: { ask?: unknown; allow?: unknown; remember?: unknown; dismissed?: unknown }): { allowed: boolean; artifactId: string; server: string; what: string } {
    const id = typeof request.ask === 'string' ? request.ask : '';
    const ask = this.#asks.get(id);
    if (!ask) {
      if (this.#closed.includes(id)) throw new OpenArtifactsError('not_found', 'That question was answered already, or no call waits on it any more.');
      throw new OpenArtifactsError('not_found', `No question ${id || '(no ask id)'}.`);
    }
    if (typeof request.allow !== 'boolean') throw new OpenArtifactsError('invalid_argument', 'allow: true or false.');
    const { artifactId, server, confirm, tools } = ask.event;
    if (request.allow) {
      const remember: McpRemember = request.remember === 'tool' || request.remember === 'server' ? request.remember : 'once';
      if (request.remember !== undefined && !['once', 'tool', 'server'].includes(String(request.remember))) throw new OpenArtifactsError('invalid_argument', 'remember: once, tool or server.');
      const now = new Date().toISOString();
      const stored = this.#grant(artifactId, server);
      // A connect question about a lent server records who lends it; a different lender's permission starts afresh.
      const lender = !confirm && ask.lender ? ask.lender : stored?.lender ? { harness: stored.lender, title: stored.lenderTitle ?? stored.lender } : undefined;
      const had = !confirm && ask.lender && stored?.lender !== ask.lender.harness ? null : stored;
      const toolGrants = { ...had?.tools };
      if (confirm && remember === 'tool') toolGrants[confirm.tool] = 'always';
      if (confirm && remember === 'server') for (const t of tools) toolGrants[t] = 'always';
      this.#o.grants.setMcp(artifactId, server, { tools: toolGrants, at: had?.at ?? now, ...(lender ? { lender: lender.harness, lenderTitle: lender.title } : {}) });
      this.#close(id, true);
      // Allowed now: a "Don't allow" said earlier for the artifact no longer holds.
      this.#declined.delete(`${artifactId}\n${server}`);
      for (const waiter of ask.waiters) waiter.resolve({ remember });
      const what = confirm
        ? `allowed ${artifactId} to call ${confirm.tool} of ${server}${remember === 'tool' ? ' (remembered for that tool)' : remember === 'server' ? ' (remembered for every tool it declares there)' : ' (once)'}`
        : `allowed ${artifactId} to use the connector ${server}`;
      return { allowed: true, artifactId, server, what };
    }
    this.#close(id, false);
    // A "Don't allow" on the connector holds for the artifact; on a confirmation, that tool is refused for a cooldown.
    if (!confirm && request.dismissed !== true) this.#declined.add(`${artifactId}\n${server}`);
    if (confirm && request.dismissed !== true) {
      this.#confirmCooldown.set(`${artifactId}\n${server}\n${confirm.tool}`, this.#now() + (this.#o.confirmCooldownMs ?? SAMPLE_CONSENT_COOLDOWN_MS));
    }
    const why = request.dismissed === true ? 'The person closed the question without allowing it.' : confirm ? `The person did not allow this call of ${confirm.tool}.` : `The person did not allow this page to use ${server}.`;
    for (const waiter of ask.waiters) waiter.reject(fail('not_granted', why));
    const what = `${request.dismissed === true ? 'closed the connector question of' : 'did not allow'} ${artifactId}${confirm ? ` to call ${confirm.tool} of ${server}` : ` to use ${server}`}`;
    return { allowed: false, artifactId, server, what };
  }

  /** Lets the first confirmation waiting behind the artifact's open one go, when none is open any more. */
  #nextConfirm(artifactId: string): void {
    if (this.#confirmOpen.has(artifactId)) return;
    const queue = this.#confirmQueue.get(artifactId);
    const next = queue?.shift();
    if (!queue?.length) this.#confirmQueue.delete(artifactId);
    next?.();
  }

  #close(id: string, allowed: boolean): void {
    const ask = this.#asks.get(id);
    if (!ask) return;
    this.#asks.delete(id);
    const key = `${ask.event.artifactId}\n${ask.event.server}`;
    if (this.#connectAsk.get(key) === id) this.#connectAsk.delete(key);
    if (this.#confirmOpen.get(ask.event.artifactId) === id) {
      // The next confirmation of the artifact may show now.
      this.#confirmOpen.delete(ask.event.artifactId);
      this.#nextConfirm(ask.event.artifactId);
    }
    this.#closed.push(id);
    if (this.#closed.length > CLOSED_KEPT) this.#closed.shift();
    this.#o.emit({ type: 'mcp/answered', ask: id, artifactId: ask.event.artifactId, allowed });
  }

  /**
   * `grants.revoke` with `server`: takes back an artifact's permission for that connector (with `tool`, only that
   * tool's remembered confirmation). The page is asked again on its next call; "Don't allow" in open views is forgotten.
   */
  revoke(request: { scope?: unknown; artifactId?: unknown; server?: unknown; tool?: unknown }): boolean {
    if (request.scope !== 'artifact') throw new OpenArtifactsError('invalid_argument', 'scope: artifact (a connector is allowed per artifact only).');
    const artifactId = typeof request.artifactId === 'string' ? request.artifactId : '';
    const server = typeof request.server === 'string' ? request.server : '';
    if (!artifactId || !server) throw new OpenArtifactsError('invalid_argument', 'artifactId and server: the artifact and the connector whose permission to take back.');
    this.#declined.delete(`${artifactId}\n${server}`);
    for (const key of [...this.#confirmCooldown.keys()]) if (key.startsWith(`${artifactId}\n${server}\n`)) this.#confirmCooldown.delete(key);
    if (typeof request.tool === 'string' && request.tool) {
      const had = this.#grant(artifactId, server);
      if (!had || !(request.tool in had.tools)) return false;
      const tools = { ...had.tools };
      delete tools[request.tool];
      return this.#o.grants.setMcp(artifactId, server, { ...had, tools });
    }
    return this.#o.grants.setMcp(artifactId, server, null);
  }

  // ---- counts ------------------------------------------------------------------------------------------------------

  /** The counts as kept in memory (read from the file once). */
  #counts(): UsageFile {
    if (!this.#usage) {
      const file = readJson<UsageFile>(this.#usageFile, {});
      this.#usage = { artifacts: file.artifacts && typeof file.artifacts === 'object' ? file.artifacts : {} };
    }
    return this.#usage;
  }

  /** Writes the counts a moment later, once for every call counted meanwhile. */
  #flushSoon(): void {
    if (this.#usageTimer) return;
    this.#usageTimer = setTimeout(() => this.flushUsage(), this.#o.usageFlushMs ?? 1000);
    this.#usageTimer.unref?.();
  }

  /** Writes the counts now (also as the daemon stops). */
  flushUsage(): void {
    if (this.#usageTimer) clearTimeout(this.#usageTimer);
    this.#usageTimer = null;
    if (!this.#usage) return;
    try {
      writeJson(this.#usageFile, this.#usage, 0o600);
    } catch (error) {
      this.#o.log(`mcp: could not write the call counts: ${(error as Error)?.message ?? error}`);
    }
  }

  #count(artifactId: string, server: string, tool: string, ok: boolean): void {
    try {
      const artifacts = this.#counts().artifacts!;
      const servers = (artifacts[artifactId] ??= {});
      const tools = (servers[server] ??= {});
      const row = (tools[tool] ??= { calls: 0, errors: 0, last: '' });
      row.calls += 1;
      if (!ok) row.errors += 1;
      row.last = new Date(this.#now()).toISOString();
      this.#flushSoon();
    } catch (error) {
      this.#o.log(`mcp: could not count a call: ${(error as Error)?.message ?? error}`);
    }
    this.#o.emit({ type: 'mcp/used', artifactId, server, tool, ok });
  }

  /** The counts (of one artifact), newest call first. */
  usage(artifactId?: string): McpUsageCount[] {
    const file = this.#counts();
    const out: McpUsageCount[] = [];
    for (const [id, servers] of Object.entries(file.artifacts ?? {})) {
      if (artifactId && id !== artifactId) continue;
      for (const [server, tools] of Object.entries(servers ?? {})) {
        for (const [tool, row] of Object.entries(tools ?? {})) out.push({ artifactId: id, server, tool, calls: Number(row?.calls) || 0, errors: Number(row?.errors) || 0, last: String(row?.last ?? '') });
      }
    }
    return out.sort((a, b) => b.last.localeCompare(a.last));
  }

  /** Closes an artifact's open questions (it was deleted, or changed under them): their calls are refused, saying `why`. */
  dropAsks(artifactId: string, why: string): void {
    for (const [id, ask] of [...this.#asks]) {
      if (ask.event.artifactId !== artifactId) continue;
      this.#close(id, false);
      for (const waiter of ask.waiters) waiter.reject(fail('not_granted', why));
    }
  }

  /** A deleted artifact: its questions are dropped and its counts removed (its permissions go with `grants.forget`). */
  forget(artifactId: string): void {
    this.dropAsks(artifactId, 'The artifact was deleted.');
    for (const key of [...this.#declined]) if (key.startsWith(`${artifactId}\n`)) this.#declined.delete(key);
    for (const key of [...this.#confirmCooldown.keys()]) if (key.startsWith(`${artifactId}\n`)) this.#confirmCooldown.delete(key);
    this.#hour.delete(artifactId);
    for (const cached of [...this.#hostLists.keys()]) if (cached.endsWith(`\n${artifactId}`)) this.#hostLists.delete(cached);
    try {
      const file = this.#counts();
      if (file.artifacts?.[artifactId]) {
        delete file.artifacts[artifactId];
        this.flushUsage();
      }
    } catch {
      // nothing counted
    }
  }

  /** An adapter went away: its cached listings (one per artifact) go too. */
  hostGone(key: string): void {
    for (const cached of [...this.#hostLists.keys()]) if (cached.startsWith(`${key}\n`)) this.#hostLists.delete(cached);
  }

  /**
   * The adapters changed (the hub's `changed`): the cached listing of each one that no longer lends its servers goes
   * at once, so a page's `host:` call answers `server_not_connected` without waiting for the cache to age.
   */
  hostsChanged(): void {
    const live = new Set(this.#o.hosts().map((h) => h.key));
    for (const cached of [...this.#hostLists.keys()]) {
      const key = cached.slice(0, cached.lastIndexOf('\n'));
      if (!live.has(key)) this.hostGone(key);
    }
  }

  // ---- a media source's bound tool (media/tool-source.ts) ------------------------------------------------------------

  /**
   * Why a server a media source binds cannot answer now, told without starting anything: a connector `connectors.json`
   * does not set up, cannot read or turns off, or a `host:` server that no connected agent app lends.
   * Null: it may answer (whether it does is known when it is called).
   */
  boundProblem(server: string, mode?: 'status'): string | null {
    const lent = hostServerName(server);
    if (lent) {
      // Settings keeps the last known status. The next request can refresh an expired general listing.
      const possible = this.#o.hosts().some((host) => {
        const list = this.#cachedHostList(host, '', mode);
        return !list || list.servers.some((entry) => entry.server === lent);
      });
      return possible ? null : `No connected agent app lends the MCP server ${lent} (${server}). Open the app that has it, with Open Artifacts' plugin.`;
    }
    let text: string;
    try {
      text = readFileSync(this.connectors.file, 'utf8');
    } catch {
      return `No connector named "${server}" is set up in ${this.connectors.file}.`;
    }
    try {
      const entry = parseConnectors(text).get(server);
      if (!entry) return `No connector named "${server}" is set up in ${this.connectors.file}.`;
      if (entry.error !== undefined) return `${server}: ${entry.error}`;
      if (entry.config.disabled) return `${server} is turned off in ${this.connectors.file}.`;
      return null;
    } catch (error) {
      return `${this.connectors.file} could not be read: ${(error as Error)?.message ?? error}`;
    }
  }

  /** The bound artifact as a lookup of a lent server takes it (its owner's app asked first). */
  #boundArtifact(artifact: { id: string; ownerHarness?: string | null } | undefined): McpArtifact {
    return { id: artifact?.id ?? '', title: '', ownerHarness: artifact?.ownerHarness ?? null };
  }

  /** The tools of a server a media source binds, and the app that lends it (a `host:` server). Throws a {@link PageMcpFailure}. */
  async boundTools(server: string, artifact?: { id: string; ownerHarness?: string | null }): Promise<{ tools: Array<{ name: string; description?: string }>; lender?: string }> {
    const lent = hostServerName(server);
    if (lent) {
      const { host, server: found } = await this.#hostOf(this.#boundArtifact(artifact), lent);
      return { tools: found.tools.map((t) => ({ name: t.name, ...(typeof t.description === 'string' ? { description: t.description } : {}) })), lender: host.title ?? host.harness };
    }
    const problem = this.boundProblem(server);
    if (problem) throw fail('server_unavailable', problem);
    const [entry] = await this.connectors.listTools(server);
    if (!entry) throw fail('server_not_found', `No connector named "${server}" is set up in ${this.connectors.file}.`);
    if (entry.authStatus === 'needs_auth') throw fail('needs_reauth', entry.error ?? `${server} refused its credentials.`);
    if (entry.authStatus !== 'connected') throw fail('server_unavailable', entry.error ?? `${server} is turned off in ${this.connectors.file}.`, { retryable: entry.authStatus === 'error' });
    return { tools: (entry.tools ?? []).map((t) => ({ name: t.name, ...(typeof t.description === 'string' ? { description: t.description } : {}) })) };
  }

  /**
   * One call of a tool a media source binds: no connect question and no confirmation (binding it was the person's
   * consent to media calls using it), counted for the artifact as a connector's calls are (never its arguments).
   * Throws a {@link PageMcpFailure}.
   */
  async boundCall(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    options: { artifact?: { id: string; ownerHarness?: string | null }; signal: AbortSignal; timeoutMs: number },
  ): Promise<PageMcpToolResult> {
    const lent = hostServerName(server);
    const artifactId = options.artifact?.id;
    let result: PageMcpToolResult;
    try {
      if (lent) {
        const { host } = await this.#hostOf(this.#boundArtifact(options.artifact), lent);
        const id = `mcpc_${randomBytes(9).toString('base64url')}`;
        // No artifact: a media source's test or its voices list, from Settings (the field is then empty).
        result = resultOf(await host.callTool({ id, server: lent, tool, arguments: args, artifactId: artifactId ?? '' }, options.signal));
      } else {
        const problem = this.boundProblem(server);
        if (problem) throw fail('server_unavailable', problem);
        result = resultOf(await this.connectors.callTool(server, tool, args, { signal: options.signal, timeoutMs: Math.min(options.timeoutMs, 600_000) }));
      }
    } catch (error) {
      if (artifactId) this.#count(artifactId, server, tool, false);
      if (options.signal.aborted) throw fail('cancelled', 'The call was cancelled.');
      throw lent ? hostFailure(error, server) : connectorFailure(error, server);
    }
    if (artifactId) this.#count(artifactId, server, tool, result.isError !== true);
    return result;
  }

  /** Every server a media source can bind (the connectors, then those lent now), with their tools: the add-a-source steps. */
  async boundServers(only?: string): Promise<Array<{ server: string; kind: 'connector' | 'host'; available: boolean; reason?: string; lender?: string; tools: Array<{ name: string; description?: string }> }>> {
    const out: Array<{ server: string; kind: 'connector' | 'host'; available: boolean; reason?: string; lender?: string; tools: Array<{ name: string; description?: string }> }> = [];
    const names = this.connectors.names().filter((name) => only === undefined || name === only);
    const lent = new Map<string, string>();
    for (const host of this.#o.hosts()) {
      try {
        for (const s of (await this.#hostList(host, '')).servers) if (!lent.has(s.server)) lent.set(s.server, host.title ?? host.harness);
      } catch (error) {
        this.#o.log(`mcp: ${host.harness} could not list its servers: ${(error as Error)?.message ?? error}`);
      }
    }
    const wanted = [...names, ...[...lent.keys()].map((n) => `${MCP_HOST_PREFIX}${n}`).filter((n) => only === undefined || n === only)];
    if (only !== undefined && hostServerName(only) && !wanted.includes(only)) wanted.push(only);
    for (const server of wanted) {
      const kind = hostServerName(server) ? 'host' : 'connector';
      try {
        const { tools, lender } = await this.boundTools(server);
        out.push({ server, kind, available: true, ...(lender ? { lender } : {}), tools });
      } catch (error) {
        out.push({ server, kind, available: false, reason: (error as Error)?.message ?? String(error), tools: [] });
      }
    }
    return out;
  }

  async close(): Promise<void> {
    this.flushUsage();
    for (const [id, ask] of [...this.#asks]) {
      this.#close(id, false);
      for (const waiter of ask.waiters) waiter.reject(fail('cancelled', 'Open Artifacts is stopping.'));
    }
    await this.connectors.close();
  }
}

/** HTTP status of a raw connector failure (`type.mcp.call`), as the type server's own route answered it. */
export const RAW_MCP_STATUS: Readonly<Record<string, number>> = Object.freeze({ server_not_connected: 404, needs_reauth: 401, not_granted: 403, rate_limited: 429, upstream_error: 502 });

/** HTTP status of a page call's failure on the non-streamed routes. */
const PAGE_STATUS: Readonly<Partial<Record<PageMcpErrorCode, number>>> = Object.freeze({
  bad_request: 400,
  not_in_manifest: 403,
  not_granted: 403,
  consent_required: 403,
  approval_required: 403,
  capability_disabled: 403,
  capability_removed: 403,
  server_not_found: 404,
  server_not_connected: 404,
  needs_reauth: 401,
  rate_limited: 429,
  server_unavailable: 503,
  upstream_error: 502,
  cancelled: 499,
});

/** What {@link routePageMcp} needs of the Type API request. */
export interface PageMcpRouteContext {
  get: boolean;
  body: Record<string, unknown>;
  query: URLSearchParams;
  /** The artifact a request names (`id`), when it is one of the calling type's; throws otherwise. */
  artifact(raw: unknown): McpArtifact;
  res: ServerResponse;
  send(status: number, body: unknown): void;
}

/**
 * The Type API's `mcp.*` routes: `mcp.tools` and `mcp.call` (a type's own editor, the raw connectors), and
 * `mcp.page.*` (a page's calls, every check applied). Failures answer the page's error body with an HTTP status;
 * `mcp.page.call` answers every outcome as a line of its stream.
 */
export async function routePageMcp(service: PageMcpService, name: string, ctx: PageMcpRouteContext): Promise<void> {
  const { body, query, get } = ctx;
  const method = (want: 'GET' | 'POST'): void => {
    if (get !== (want === 'GET')) throw new OpenArtifactsError('invalid_argument', `type.${name} is a ${want}.`, { status: 405 });
  };
  try {
    switch (name) {
      case 'mcp.tools': {
        method('GET');
        const server = query.get('server');
        return ctx.send(200, await service.rawTools(server ?? undefined));
      }
      case 'mcp.call': {
        method('POST');
        const abort = new AbortController();
        ctx.res.on('close', () => {
          if (!ctx.res.writableEnded) abort.abort();
        });
        try {
          return ctx.send(200, await service.rawCall(body, abort.signal));
        } catch (error) {
          if (error instanceof McpError) return ctx.send(RAW_MCP_STATUS[error.code] ?? 502, { code: error.code, message: error.message, ...(error.retryable ? { retryable: true } : {}) });
          throw error;
        }
      }
      case 'mcp.page.call':
        method('POST');
        return await service.stream(ctx.artifact(body.id), body, ctx.res);
      case 'mcp.page.tools':
        method('POST');
        return ctx.send(200, await service.tools(ctx.artifact(body.id), typeof body.server === 'string' ? body.server : undefined));
      case 'mcp.page.describe':
        method('POST');
        return ctx.send(200, await service.describe(ctx.artifact(body.id), String(body.server ?? ''), String(body.tool ?? '')));
      case 'mcp.page.app':
        method('POST');
        return ctx.send(200, await service.app(ctx.artifact(body.id), String(body.server ?? ''), String(body.tool ?? ''), typeof body.uri === 'string' ? body.uri : undefined));
      case 'mcp.page.state':
        method('GET');
        return ctx.send(200, service.state(ctx.artifact(query.get('id')), query.get('view') ?? ''));
      default:
        throw new OpenArtifactsError('not_found', `No Type API call ${name}.`);
    }
  } catch (error) {
    if (!(error instanceof PageMcpFailure)) throw error;
    if (ctx.res.headersSent) return;
    const server = typeof body.server === 'string' ? body.server : query.get('server') ?? undefined;
    const tool = typeof body.tool === 'string' ? body.tool : undefined;
    return ctx.send(PAGE_STATUS[error.code] ?? 400, pageMcpErrorOf(error, server, tool));
  }
}
