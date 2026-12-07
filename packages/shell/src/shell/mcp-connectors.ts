/**
 * A page's connectors (`use("mcp")`) in the Shell: the questions the daemon asks the person (`mcp/ask`), the answers
 * (`grants.answer` with `remember`), and what the Connectors section of the AI models panel shows (the connectors the
 * artifact may use, and its call counts). Its words are the `mcp…` entries of the message table (`lib/i18n.ts`).
 */

import { MCP_CONFIRM_INPUT_MAX_BYTES, mcpConfirmArgumentsText, type GrantsFile, type McpAskEvent, type McpRemember, type McpServerGrant, type McpUsageCount } from '@openartifactsai/protocol';
import { ApiError, api, errorText, subscribeLibraryEvents } from '../lib/api.ts';
import { locale, translate, type Locale, type MessageKey } from '../lib/i18n.ts';
import { daemonServed, siteModels } from '../lib/models-backend.ts';

const KEYS = {
  connectTitle: 'mcpConnectTitle',
  connectBody: 'mcpConnectBody',
  connectHost: 'mcpConnectHost',
  confirmTitle: 'mcpConfirmTitle',
  confirmBody: 'mcpConfirmBody',
  confirmDestructive: 'mcpConfirmDestructive',
  deny: 'mcpDeny',
  allow: 'mcpAllow',
  once: 'mcpOnce',
  tool: 'mcpTool',
  server: 'mcpServer',
  couldNotAnswer: 'mcpCouldNotAnswer',
  section: 'mcpSection',
  allowed: 'mcpAllowed',
  notAllowed: 'mcpNotAllowed',
  call: 'mcpCall',
  calls: 'mcpCalls',
  errors: 'mcpErrors',
  always: 'mcpAlways',
  revoke: 'mcpRevoke',
  revoked: 'mcpRevoked',
  couldNotRevoke: 'mcpCouldNotRevoke',
  connectHostBy: 'mcpConnectHostBy',
  argumentsSize: 'mcpArgumentsSize',
  argumentsSizeOne: 'mcpArgumentsSizeOne',
} as const satisfies Record<string, MessageKey>;

type Key = keyof typeof KEYS;

/** One of this module's messages, in the Shell's language. */
export function mt(key: Key, vars?: Record<string, string | number>, lang: Locale = locale): string {
  return translate(lang, KEYS[key], vars);
}

/**
 * Whether this Shell has connectors to ask about: only against the daemon on this computer. A hosted site serves no
 * connectors (a page's `use("mcp")` answers `server_not_connected` there), and a type server's own Shell has no daemon
 * behind it, so the Shell neither asks its server about them nor draws their dialog or section.
 */
export function connectorsServed(boot: { cloud?: unknown; typeServer?: unknown } | null | undefined, site: unknown = siteModels()): boolean {
  return daemonServed(boot, site);
}

/** The confirmation choices, in the order the dialog draws them (the first is the main button). */
export const REMEMBER_LABELS: ReadonlyArray<[McpRemember, Key]> = [
  ['once', 'once'],
  ['tool', 'tool'],
  ['server', 'server'],
];

/** The asks of one artifact, oldest first, after one event (a new ask is added once; an answered one leaves). */
export function nextAsks(asks: McpAskEvent[], event: { type: string; ask?: string; artifactId?: string }, artifactId: string): McpAskEvent[] {
  if (event.artifactId !== artifactId) return asks;
  if (event.type === 'mcp/ask') return asks.some((a) => a.ask === event.ask) ? asks : [...asks, event as McpAskEvent];
  if (event.type === 'mcp/answered') return asks.some((a) => a.ask === event.ask) ? asks.filter((a) => a.ask !== event.ask) : asks;
  return asks;
}

/**
 * The words of the models panel and its menu entry: "AI models and connectors" once the artifact has connectors (its
 * page declares one or it has a connector permission, as the boot says, or a connector question came for it since);
 * else "AI models".
 */
export function panelWords(connectors: boolean): { menu: 'aiModelsConnectorsMenu' | 'aiModelsMenu'; title: 'aiModelsConnectorsTitle' | 'aiModelsTitle' } {
  return connectors ? { menu: 'aiModelsConnectorsMenu', title: 'aiModelsConnectorsTitle' } : { menu: 'aiModelsMenu', title: 'aiModelsTitle' };
}

/** Whether a connector event says the artifact has connectors now (a question for it, or a call it made). */
export function connectorsSeen(event: { type: string; artifactId?: string }, artifactId: string): boolean {
  return event.artifactId === artifactId && (event.type === 'mcp/ask' || event.type === 'mcp/used');
}

/**
 * The arguments as the dialog shows them: whole, as indented JSON with control and format characters written as
 * `\uXXXX` ({@link mcpConfirmArgumentsText}). The daemon never asks about arguments larger than
 * {@link MCP_CONFIRM_INPUT_MAX_BYTES} this way, so the dialog never cuts them short.
 */
export function argumentsText(input: unknown): string {
  return mcpConfirmArgumentsText(input);
}

/** The line above the arguments: their size as shown (bytes) and how many keys they have at the top. */
export function argumentsSummary(input: unknown, lang: Locale = locale): string {
  const bytes = new TextEncoder().encode(argumentsText(input)).length;
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  const keys = input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input).length : 0;
  return keys === 1 ? mt('argumentsSizeOne', { size }, lang) : mt('argumentsSize', { size, keys }, lang);
}

/** What the person chose: allowed (with what to remember), refused, or closed without an answer. */
export type McpAnswer = { allow: true; remember?: McpRemember } | { allow: false; dismissed?: boolean };

/** Sends an answer. Resolves an error to show, or `null` (also when the daemon no longer has the ask). */
export async function answerMcp(ask: McpAskEvent, answer: McpAnswer): Promise<string | null> {
  try {
    await api.grantsAnswer({ ask: ask.ask, ...answer });
    return null;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'not_found') return null;
    return mt('couldNotAnswer', { error: errorText(error) });
  }
}

/** The questions already open for an artifact when the Shell loads (the shared stream does not replay them). */
export async function pendingMcpAsks(artifactId: string): Promise<McpAskEvent[]> {
  try {
    const { mcpPending } = await api.grantsList(artifactId);
    return (mcpPending ?? []).filter((a) => a.artifactId === artifactId);
  } catch {
    return [];
  }
}

/** Follows the connector events of the event stream. */
export function onMcpEvents(listener: (event: { type: string; ask?: string; artifactId?: string; server?: string }) => void): () => void {
  return subscribeLibraryEvents((event) => {
    if (event.type === 'mcp/ask' || event.type === 'mcp/answered' || event.type === 'mcp/used') listener(event);
  });
}

/** One row of the Connectors section. */
export interface ConnectorRow {
  server: string;
  grant: McpServerGrant | null;
  calls: number;
  errors: number;
  /** The tools remembered as always allowed. */
  always: string[];
}

/** The rows for an artifact: every connector it has a permission for or has called, by name. */
export function connectorRows(grants: GrantsFile | undefined, counts: McpUsageCount[] | undefined, artifactId: string): ConnectorRow[] {
  const rows = new Map<string, ConnectorRow>();
  const row = (server: string): ConnectorRow => {
    let r = rows.get(server);
    if (!r) rows.set(server, (r = { server, grant: null, calls: 0, errors: 0, always: [] }));
    return r;
  };
  for (const [server, grant] of Object.entries(grants?.artifacts?.[artifactId]?.mcp ?? {})) {
    const r = row(server);
    r.grant = grant;
    r.always = Object.entries(grant.tools ?? {}).filter(([, how]) => how === 'always').map(([tool]) => tool).sort();
  }
  for (const count of counts ?? []) {
    if (count.artifactId !== artifactId) continue;
    const r = row(count.server);
    r.calls += count.calls;
    r.errors += count.errors;
  }
  return [...rows.values()].sort((a, b) => a.server.localeCompare(b.server));
}

/** Reads the rows again. Resolves `null` when there is no daemon to ask (a hosted site). */
export async function loadConnectorRows(artifactId: string): Promise<ConnectorRow[] | null> {
  const [grants, usage] = await Promise.allSettled([api.grantsList(artifactId), api.usageSummary(artifactId)]);
  if (grants.status === 'rejected' && usage.status === 'rejected') return null;
  return connectorRows(grants.status === 'fulfilled' ? grants.value.grants : undefined, usage.status === 'fulfilled' ? usage.value.connectors : undefined, artifactId);
}

/** Takes back the artifact's permission for a connector. Resolves an error to show, or `null`. */
export async function revokeConnector(artifactId: string, server: string): Promise<string | null> {
  try {
    await api.grantsRevoke({ scope: 'artifact', artifactId, server });
    return null;
  } catch (error) {
    return mt('couldNotRevoke', { error: errorText(error) });
  }
}
