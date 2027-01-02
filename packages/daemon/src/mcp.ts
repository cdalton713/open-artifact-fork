/**
 * MCP over HTTP (`POST /mcp`, JSON answers) and the caller's identity.
 * `open-artifacts mcp` bridges a stdio MCP client to it, adding the `X-Open-Artifacts-*` headers.
 * A request of revision 2026-07-28 is answered by that revision, with the Events extension (`mcp-events.ts`).
 */

import type { IncomingMessage } from 'node:http';
import {
  MCP_EVENTS_EXTENSION,
  MCP_META,
  clientCapabilitiesOf,
  declaresExtension,
  metaOf,
  serveMcp,
  type McpMessage,
  type McpMeta,
  type McpReply,
  type SessionRef,
  type ToolCallResult,
  type ToolDefinition,
} from '@openartifactsai/protocol';
import { MCP_APP_NOTE, SHOW_TOOL, VIEW_URI, clientAppMode, viewContents, viewListing, type McpAppMode } from './mcp-app.ts';
import { LEGACY_COPILOT_URI, FIRST_PREVIEW_META, FIRST_PREVIEW_MS, PREVIEW_NOTE, PREVIEW_SHOW, PREVIEW_VIEW, PREVIEW_TOOL, previewContents, previewRequest, type PreviewRequest } from './mcp-preview.ts';
import type { McpEventsHub } from './mcp-events.ts';
import { samePath } from './paths.ts';

export { MCP_PROTOCOL, type McpMessage, type McpMeta, type McpReply } from '@openartifactsai/protocol';

/** Headers the `open-artifacts mcp` bridge sets. */
export const MCP_HEADERS = {
  harness: 'x-open-artifacts-harness',
  session: 'x-open-artifacts-session',
  workspace: 'x-open-artifacts-workspace',
  /** Comma-separated ancestor process ids, to find a session a hook registered. */
  ppid: 'x-open-artifacts-ppid',
  /** `1`: the client shows MCP Apps (it declared the extension in `initialize`). */
  ui: 'x-open-artifacts-ui',
  preview: 'x-open-artifacts-preview',
  /** `always`: the whole tools and instructions, which every session then carries. Else the short ones. */
  loading: 'x-open-artifacts-loading',
  /** `1`: the client decides on each of a card's calls as on the agent's own (`preview-checked`). */
  callsChecked: 'x-open-artifacts-calls-checked',
  legacyCopilotApp: 'x-open-artifacts-copilot-app',
} as const;

/** Finds a session from process ids or recent hooks, and a session's folder (the Harness hub). */
export interface PidLookup {
  byPid(pids: number[], harness?: string): SessionRef | null;
  recentSession?(harness: string, workspace?: string | null): SessionRef | null;
  workspaceOf?(ref: SessionRef): string | null;
}

const header = (request: IncomingMessage, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** Match a session-less bridge the same way for its tool calls and its wake notifications. */
export function bridgeSession(lookup: PidLookup, pids: number[], harness: string | undefined, workspace: string | null): SessionRef | null {
  const ref = pids.length ? lookup.byPid(pids, harness) : null;
  if (ref) {
    const folder = ref.workspace || lookup.workspaceOf?.(ref);
    if (!workspace || !folder || samePath(folder, workspace)) {
      return { harness: ref.harness, session: ref.session, workspace: folder || workspace };
    }
  }
  const recent = harness ? lookup.recentSession?.(harness, workspace) : null;
  if (!recent) return null;
  return { ...recent, workspace: recent.workspace || lookup.workspaceOf?.(recent) || workspace };
}

function namedSession(meta: McpMeta): string | null {
  return [meta.sessionId, meta.threadId, meta.conversationId, meta.chatSessionId].find((id) => typeof id === 'string' && id.length > 0) ?? null;
}

function bridgeWorkspace(request: IncomingMessage): string | null {
  const value = header(request, MCP_HEADERS.workspace);
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A shared bridge has one environment for many calls. Prefer the identity the client supplies for this call. */
export function callerFromRequest(request: IncomingMessage, pids: PidLookup, meta: McpMeta = {}, confined = false): SessionRef {
  const harness = String(header(request, MCP_HEADERS.harness) ?? meta.harness ?? 'mcp');
  const bridge = { harness, session: header(request, MCP_HEADERS.session) || null, workspace: bridgeWorkspace(request) };
  return resolveCaller(bridge, meta, pids, confined, (workspace) => {
    const ancestors = (header(request, MCP_HEADERS.ppid) ?? '').split(',').map(Number).filter((n) => n > 1);
    return bridgeSession(pids, ancestors, harness, workspace);
  });
}

function resolveCaller(
  bridge: SessionRef,
  meta: McpMeta,
  lookup: Pick<PidLookup, 'workspaceOf'>,
  confined = false,
  fallback?: (workspace: string | null) => SessionRef | null,
): SessionRef {
  const { harness, session: sessionHeader, workspace: folder } = bridge;
  const hint = typeof meta.workspace === 'string' && meta.workspace ? meta.workspace : null;
  const named = namedSession(meta);
  const session = named || sessionHeader;
  // A dedicated bridge already supplies both values. Avoid reading a thread record on every call.
  const known = session && (named || hint || !folder || confined)
    ? lookup.workspaceOf?.({ harness, session, workspace: null })
    : null;
  // A confined bridge must not create files in one workspace for a conversation in another.
  if (confined && folder && ((hint && !samePath(folder, hint)) || (known && !samePath(folder, known)))) {
    return { harness, session: null, workspace: null };
  }
  if (named) {
    const sameSession = !sessionHeader || sessionHeader === named;
    return { harness, session: named, workspace: hint || known || (sameSession ? folder : null) };
  }
  const workspace = hint || folder;
  // A per-call workspace can rule out a fixed session header on a shared bridge.
  const registered = known || folder;
  if (sessionHeader && (!hint || !registered || samePath(registered, hint))) {
    return { harness, session: sessionHeader, workspace: workspace || known || null };
  }
  return fallback?.(workspace) ?? { harness, session: null, workspace };
}

/** What {@link handleMcp} needs from the tools. */
export interface McpTools {
  definitions(workspace?: string | null, options?: { harness?: string | null; short?: boolean }): ToolDefinition[];
  instructions(workspace?: string | null, harness?: string | null, options?: { short?: boolean }): string;
  /** `options.feedback: false`: feedback from pages stays out of the result (the client takes it as events). */
  call(name: string, args: Record<string, unknown>, caller: SessionRef, options?: { feedback?: boolean }): Promise<ToolCallResult>;
}

/** Remember the UI negotiated on stdio for subsequent requests to the stateless endpoint. */
export function uiHeaders(info: unknown, capabilities: unknown): Record<string, string> {
  const mode = clientAppMode(info, capabilities);
  if (!mode) return {};
  return {
    [MCP_HEADERS.ui]: '1',
    [MCP_HEADERS.preview]: mode === 'live' ? '0' : '1',
    ...(mode === 'preview-checked' ? { [MCP_HEADERS.callsChecked]: '1' } : {}),
    // An already running daemon may know only the original Copilot card.
    ...((info as { name?: unknown } | null)?.name === 'github/autopilot' ? { [MCP_HEADERS.legacyCopilotApp]: '1' } : {}),
  };
}

/** What a bridge sends of `OPEN_ARTIFACTS_LOADING`, from the environment its app was started in. The daemon has another. */
export function loadingHeader(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const asked = env.OPEN_ARTIFACTS_LOADING?.trim().toLowerCase();
  return asked === 'always' ? { [MCP_HEADERS.loading]: asked } : {};
}

/** Whether the client asked for the whole tools and instructions. */
export function wholeFromRequest(request: IncomingMessage): boolean {
  return header(request, MCP_HEADERS.loading)?.trim().toLowerCase() === 'always';
}

/** The view selected by the stdio bridge, including bridges from earlier plugin versions. */
export function uiFromRequest(request: IncomingMessage): McpAppMode {
  if (header(request, MCP_HEADERS.ui) !== '1') return false;
  const preview = header(request, MCP_HEADERS.preview);
  if (preview !== undefined) return preview !== '1' ? 'live' : header(request, MCP_HEADERS.callsChecked) === '1' ? 'preview-checked' : 'preview';
  // Older bridges identify Copilot desktop explicitly and Codex through its plugin's harness header.
  return header(request, MCP_HEADERS.legacyCopilotApp) === '1' || header(request, MCP_HEADERS.harness) === 'codex' ? 'preview' : 'live';
}

/**
 * A native plugin already supplies the authoring tools. On its companion stdio connection, serve just the card
 * and forward only its two calls to the daemon. This also keeps older running daemons from listing duplicate tools.
 */
export async function previewBridgeReply(message: McpMessage, headers: Record<string, string>, version: string): Promise<McpReply | null | undefined> {
  const enabled = headers[MCP_HEADERS.preview] === '1';
  const name = message.params?.name;
  if (enabled && message.method === 'tools/call' && (name === PREVIEW_SHOW.name || name === PREVIEW_TOOL.name)) return undefined;
  return serveMcp(message, {
    version,
    apps: () => enabled,
    instructions: () => enabled ? PREVIEW_NOTE : '',
    tools: () => enabled ? [PREVIEW_SHOW, PREVIEW_TOOL] : [],
    call: async () => ({ error: { code: 'unknown_tool', message: 'This connection only serves preview cards.' } }),
    resources: enabled ? {
      list: () => [PREVIEW_VIEW],
      read: (uri) => uri === PREVIEW_VIEW.uri ? previewContents(version) : null,
    } : undefined,
  });
}

/** A preview for a `ShowArtifact` result, or `null` when it fails or takes too long: the card then asks, and says why. */
async function firstPreview(preview: Promise<ToolCallResult>): Promise<ToolCallResult | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FIRST_PREVIEW_MS); });
  try {
    const result = await Promise.race([preview, late]);
    return result && !result.error ? result : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One JSON-RPC message → its answer (`null` for a notification). */
export async function handleMcp(
  message: McpMessage,
  context: {
    tools: McpTools;
    version: string;
    /** The client shows MCP Apps ({@link MCP_HEADERS}`.ui`); `initialize` also reads it from the client's capabilities. */
    ui?: McpAppMode;
    /** The client asked for the whole texts ({@link MCP_HEADERS}`.loading`): not the short ones (`short-tools.ts`). */
    whole?: boolean;
    preview?: (request: PreviewRequest, caller: SessionRef) => Promise<ToolCallResult>;
    /** The daemon's origin, which the MCP App's view frames. */
    origin?: string;
    /** The event hub: revision 2026-07-28 is served, with the Events extension. */
    events?: McpEventsHub;
  } & ({ caller: SessionRef; workspaceOf?: PidLookup['workspaceOf'] } | { resolvedCaller: SessionRef }),
): Promise<McpReply | null> {
  const { tools, version, origin, events } = context;
  // HTTP already reconciled the request with the bridge, including any workspace restriction.
  const caller = 'resolvedCaller' in context ? context.resolvedCaller : resolveCaller(context.caller, message?.params?._meta ?? {}, context);
  // Stdio remembers the mode between requests. A modern request negotiates for itself.
  const mode = message?.method === 'initialize'
    ? clientAppMode(message.params?.clientInfo, message.params?.capabilities)
    : events ? clientAppMode(metaOf(message)?.[MCP_META.clientInfo], clientCapabilitiesOf(message)) : context.ui;
  const short = !context.whole;
  const cards = !!origin && !!mode;
  const checked = mode === 'preview-checked';
  const preview = cards && (checked || mode === 'preview');
  return serveMcp(message, {
    version,
    apps: () => cards,
    instructions: (apps) => {
      const instructions = tools.instructions(caller.workspace, caller.harness, { short });
      return apps ? `${instructions}\n\n${preview ? PREVIEW_NOTE : MCP_APP_NOTE}`.trim() : instructions;
    },
    tools: (apps) => {
      const definitions = tools.definitions(caller.workspace, { harness: caller.harness, short });
      if (!apps) return definitions;
      // The live view shows a preview too, when its host keeps the page out.
      return [...definitions, preview ? PREVIEW_SHOW : SHOW_TOOL, PREVIEW_TOOL];
    },
    call: async (name, args, meta) => {
      // A card refresh must not mark the artifact as touched or consume the agent's pending messages.
      if (cards && name === PREVIEW_TOOL.name && context.preview) {
        const request = previewRequest(args);
        if (!request) return { error: { code: 'invalid_argument', message: 'Expected an artifact URL, an optional positive page number, the stamp of the preview shown, and whether to count comments or where to open it instead.' } };
        return context.preview(request, caller);
      }
      // A client that takes the Events extension gets feedback as events: its tool results leave it out.
      const asEvents = !!events && declaresExtension((meta as Record<string, unknown>)[MCP_META.clientCapabilities], MCP_EVENTS_EXTENSION);
      const result = await (asEvents ? tools.call(name, args, caller, { feedback: false }) : tools.call(name, args, caller));
      if (preview && name === SHOW_TOOL.name && !result.error) {
        const shown = { ...result, note: 'The card is read-only. Include view_url in your reply for full editing in the browser.' };
        const first = checked && typeof result.url === 'string' && context.preview ? await firstPreview(context.preview({ url: result.url, page: 1 }, caller)) : null;
        return first ? { ...shown, _meta: { ...(result._meta as object | undefined), [FIRST_PREVIEW_META]: first } } : shown;
      }
      return result;
    },
    // The view reads what to show from structuredContent.
    structured: (name) => cards && name === PREVIEW_TOOL.name ? (checked ? 'app-content' : 'app') : name === SHOW_TOOL.name,
    resources: {
      list: () => (origin ? [preview ? PREVIEW_VIEW : viewListing(origin)] : []),
      read: (uri) => {
        if (preview) {
          // A desktop may have cached the former tool descriptor when the daemon was upgraded.
          return uri === PREVIEW_VIEW.uri || uri === LEGACY_COPILOT_URI || uri === VIEW_URI ? previewContents(version, { callsChecked: checked }) : null;
        }
        return origin && uri === VIEW_URI ? viewContents(origin, version) : null;
      },
    },
    ...(events ? { modern: true, events: { list: () => events.types(), poll: (request) => events.poll(caller, request) } } : {}),
  });
}
