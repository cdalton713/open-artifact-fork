/**
 * The `mcp` option of `createHarness`: the app lends its own MCP servers to pages (feature `mcp.proxy`). A page calls
 * one as `host:<server>`; the daemon keeps the declaration check, the person's permission, confirmations and counts,
 * and asks the adapter only for the list of tools and for calls the person allowed.
 */

import {
  OpenArtifactsError,
  type HarnessMcpCallToolParams,
  type HarnessMcpListToolsParams,
  type HarnessMcpListToolsResult,
  type PageMcpToolResult,
} from '@openartifactsai/protocol';
import { NO_REPLY } from './client.ts';

/** The second argument of {@link McpOptions.callTool}. */
export interface McpCallContext {
  /** Aborts when the daemon cancels the call (`mcp.cancel`: the page stopped waiting) or the connection drops. */
  signal: AbortSignal;
}

/** The `mcp` option of `createHarness`. */
export interface McpOptions {
  /**
   * The servers the app lends and their tools (`mcp.listTools`); with `params.server`, only that one. Names are
   * without the `host:` prefix. A server whose sign-in lapsed says `authStatus: 'needs_reauth'`.
   */
  listTools(params: HarnessMcpListToolsParams): HarnessMcpListToolsResult | Promise<HarnessMcpListToolsResult>;
  /**
   * Runs one call the person allowed (`mcp.callTool`). A tool that ran and failed resolves a result with
   * `isError: true`. Throw an error whose `code` is one of {@link MCP_REFUSAL_CODES} to refuse for that reason
   * (`rate_limited` may carry `retryAfterMs`); any other throw answers `server_unavailable`.
   */
  callTool(params: HarnessMcpCallToolParams, context: McpCallContext): PageMcpToolResult | Promise<PageMcpToolResult>;
}

/** The codes an `mcp.callTool` refusal may carry. */
export const MCP_REFUSAL_CODES = Object.freeze(['rate_limited', 'needs_reauth', 'server_unavailable', 'timeout'] as const);

/** A refusal that also says when to try again. */
class McpRefusal extends OpenArtifactsError {
  readonly retryAfterMs: number | undefined;
  constructor(code: string, message: string, retryAfterMs?: number) {
    super(code, message);
    this.retryAfterMs = retryAfterMs;
  }
  override toJSON(): ReturnType<OpenArtifactsError['toJSON']> & { retryAfterMs?: number } {
    return { ...super.toJSON(), ...(this.retryAfterMs !== undefined ? { retryAfterMs: this.retryAfterMs } : {}) };
  }
}

/** The calls running now, their handlers, and how to stop them. */
export function mcpLender(options: McpOptions, log: (line: string) => void) {
  const calls = new Map<string, AbortController>();

  const cancel = (id: string, why: string): void => {
    const controller = calls.get(id);
    if (!controller || controller.signal.aborted) return;
    log(`open-artifacts mcp ${id}: ${why}`);
    controller.abort();
  };

  const listTools = async (params: HarnessMcpListToolsParams): Promise<HarnessMcpListToolsResult> => {
    const result = await options.listTools(params ?? {});
    const servers = Array.isArray(result?.servers) ? result.servers : [];
    return {
      servers: servers
        .filter((s) => s && typeof s.server === 'string' && s.server)
        .map((s) => ({ ...s, tools: Array.isArray(s.tools) ? s.tools.filter((t) => t && typeof t.name === 'string' && t.name) : [] })),
    };
  };

  const callTool = async (params: HarnessMcpCallToolParams): Promise<PageMcpToolResult | typeof NO_REPLY> => {
    const id = params?.id;
    if (typeof id !== 'string' || !id) throw new OpenArtifactsError('invalid_argument', 'mcp.callTool: id is required.');
    if (typeof params.server !== 'string' || typeof params.tool !== 'string') throw new OpenArtifactsError('invalid_argument', 'mcp.callTool: server and tool are required.');
    if (calls.has(id)) throw new OpenArtifactsError('invalid_argument', `mcp.callTool: call ${id} is already running.`);
    const controller = new AbortController();
    calls.set(id, controller);
    try {
      const result = await options.callTool({ ...params, arguments: params.arguments ?? {} }, { signal: controller.signal });
      if (controller.signal.aborted) return NO_REPLY;
      if (!result || typeof result !== 'object') throw new OpenArtifactsError('server_unavailable', 'mcp.callTool: callTool resolved without a result.');
      return { ...result, content: Array.isArray(result.content) ? result.content : [] };
    } catch (error) {
      if (controller.signal.aborted) return NO_REPLY;
      const e = error as { code?: unknown; message?: unknown; retryAfterMs?: unknown } | null;
      const message = typeof e?.message === 'string' && e.message ? e.message : String(error);
      log(`open-artifacts mcp ${id}: ${message}`);
      const code = typeof e?.code === 'string' && (MCP_REFUSAL_CODES as readonly string[]).includes(e.code) ? e.code : 'server_unavailable';
      throw new McpRefusal(code, message, code === 'rate_limited' && typeof e?.retryAfterMs === 'number' ? e.retryAfterMs : undefined);
    } finally {
      calls.delete(id);
    }
  };

  return {
    handlers: { 'mcp.listTools': listTools, 'mcp.callTool': callTool },
    /** `mcp.cancel` from the daemon. */
    onCancel: (params: unknown): void => {
      const id = (params as { id?: unknown } | null)?.id;
      if (typeof id === 'string') cancel(id, 'The daemon cancelled the call.');
    },
    /** The connection dropped: no answer could reach the daemon. */
    cancelAll: (why: string): void => {
      for (const id of [...calls.keys()]) cancel(id, why);
    },
  };
}
