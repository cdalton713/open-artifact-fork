/**
 * The ChatGPT connector (`open-artifacts chatgpt`): the daemon's MCP tools over Streamable HTTP for ChatGPT on the
 * web, which reaches MCP servers only over HTTPS. ChatGPT desktop runs local plugins (the Codex plugin) and needs none
 * of this.
 *
 * It is its own small server, so the daemon's `/mcp` stays what it is (loopback, the daemon token, no Origin): this
 * one listens on loopback too, answers only at `/mcp/<secret>` (the secret kept in `$OPEN_ARTIFACTS_HOME/chatgpt.json`),
 * refuses browser Origins other than ChatGPT's, and calls the daemon as harness `chatgpt` for one workspace. The
 * person puts it behind an HTTPS tunnel (OpenAI's Secure MCP Tunnel or any other) and adds the tunnel's URL, with the
 * secret path, as a custom MCP server in ChatGPT, with no authentication: the secret path is the key.
 *
 * On top of the daemon's tools it adds:
 * - `ShowArtifact {url}`: the preview card (`mcp-preview.ts`, at `ui://open-artifacts/card.html`) in the conversation:
 *   pictures of the artifact's pages, "Open in browser" and "Send comments", which puts a message in the conversation
 *   for ChatGPT to read the comments; ChatGPT cannot be woken from outside a turn, so that button is how "Send to agent"
 *   reaches it. The card's pictures come from `ArtifactPreview`, which only the card calls;
 * - a note in the instructions: ChatGPT has no file tools here, so files go through `Artifact` publish and read.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { CARD_LISTING, CARD_URI, currentMcpUiUri, type DaemonState } from '@openartifactsai/protocol';
import { MCP_APP_EXTENSION } from './mcp-app.ts';
import { MCP_HEADERS, loadingHeader } from './mcp.ts';
import { PREVIEW_SHOW, PREVIEW_TOOL, previewContents } from './mcp-preview.ts';
import { openArtifactsHome, writeJson } from './paths.ts';

/** The largest request accepted (a publish carries whole files), bytes. */
const MAX_BODY = 32 * 1024 * 1024;
/** Browser Origins let in; ChatGPT's own servers send none. */
const ORIGINS = new Set(['https://chatgpt.com', 'https://chat.openai.com']);

/** What ChatGPT is told on top of the daemon's instructions. */
export const CHATGPT_NOTE = [
  'In ChatGPT:',
  '- You have no file tools on the computer the artifacts live on. Write an artifact\'s files with Artifact {action: "publish", url, files: {"<path in root>": "<text>"}} and read them with Artifact {action: "read", url, path}; where the instructions say to write files into root, do that.',
  '- Artifact {action: "open"} cannot show the page in ChatGPT. Once the artifact is filled and checked, call ShowArtifact {url}: it shows a card with a preview and an "Open in browser" button. Also give the view_url link.',
  '- The person comments on the page. Their comments reach you in the messages of your next Open Artifacts call, or as a message when they press "Send comments" on the card: then read them with ArtifactComments {action: "read", url}, handle them and reply.',
].join('\n');

/** What ChatGPT needs beside the MCP Apps keys: which card draws a result, and that the card may call the tool. */
const openaiMeta = { 'openai/outputTemplate': CARD_URI, 'openai/widgetAccessible': true };

/** The daemon's card and its helper, as ChatGPT takes them. */
const CARD_TOOLS = [
  {
    ...PREVIEW_SHOW,
    description:
      'Show an Open Artifacts as a card in the conversation: a preview of it, page by page, with an Open button for its page and a button that sends the comments people left on it back to you. Call it once an artifact is filled and checked. Include view_url in your reply too.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The artifact: open-artifacts://artifact/<id>.' } },
      required: ['url'],
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: CARD_URI },
      ...openaiMeta,
      'openai/toolInvocation/invoking': 'Showing the artifact…',
      'openai/toolInvocation/invoked': 'Artifact shown',
    },
  },
  { ...PREVIEW_TOOL, _meta: { ...PREVIEW_TOOL._meta, 'openai/widgetAccessible': true, 'openai/visibility': 'private' } },
];
const CARD_CALLS = new Set(CARD_TOOLS.map((tool) => tool.name));

/** The secret path segment, made on first use and kept. */
export function chatgptSecret(rotate = false): string {
  const file = join(openArtifactsHome(), 'chatgpt.json');
  if (!rotate && existsSync(file)) {
    try {
      const secret = (JSON.parse(readFileSync(file, 'utf8')) as { secret?: string }).secret;
      if (secret && /^[A-Za-z0-9_-]{24,}$/.test(secret)) return secret;
    } catch {
      // made again below
    }
  }
  const secret = randomBytes(24).toString('base64url');
  writeJson(file, { secret });
  return secret;
}

export interface ChatGptOptions {
  port: number;
  /** The folder new artifacts go under (`<workspace>/artifacts/<title>`), and whose artifacts are this connector's. */
  workspace: string;
  secret: string;
  /** The running daemon (started when none runs). */
  daemon(): Promise<DaemonState>;
  log(line: string): void;
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/** The message without the client's own word that it shows MCP Apps: the daemon would then describe its cards, not ours. */
function withoutApps(message: Rpc): Rpc {
  const capabilities = message.params?.capabilities as { extensions?: Record<string, unknown> } | undefined;
  if (message.method !== 'initialize' || !capabilities?.extensions?.[MCP_APP_EXTENSION]) return message;
  const { [MCP_APP_EXTENSION]: _apps, ...extensions } = capabilities.extensions;
  return { ...message, params: { ...message.params, capabilities: { ...capabilities, extensions } } };
}

/** Starts the connector; resolves once it listens. */
export async function serveChatGpt(options: ChatGptOptions): Promise<Server> {
  const path = `/mcp/${options.secret}`;
  let state = await options.daemon();

  const daemonCall = async (message: Rpc, card = false): Promise<{ status: number; body: string }> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${state.url}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${state.token}`,
            'X-Open-Artifacts-Harness': 'chatgpt',
            ...loadingHeader(),
            'X-Open-Artifacts-Workspace': encodeURIComponent(options.workspace),
            ...(card ? { [MCP_HEADERS.ui]: '1', [MCP_HEADERS.preview]: '1' } : {}),
          },
          body: JSON.stringify(message),
        });
        return { status: response.status, body: await response.text() };
      } catch (error) {
        if (attempt) throw error;
        state = await options.daemon();
      }
    }
  };

  /** One message → its answer, or null for a notification. */
  const one = async (message: Rpc): Promise<unknown> => {
    const { id, method, params } = message;
    const reply = (result: unknown): unknown => (id === undefined ? null : { jsonrpc: '2.0', id, result });
    switch (method) {
      case 'resources/list':
        return reply({ resources: [CARD_LISTING] });
      case 'resources/templates/list':
        return reply({ resourceTemplates: [] });
      case 'resources/read': {
        // A conversation from before the rename asks for `ui://open-artifact/card.html`: the same card.
        if (typeof params?.uri !== 'string' || currentMcpUiUri(params.uri) !== CARD_URI) return id === undefined ? null : { jsonrpc: '2.0', id, error: { code: -32002, message: `No resource ${String(params?.uri)}` } };
        const { mimeType, text, _meta } = previewContents(state.version, { agent: 'ChatGPT' });
        return reply({
          contents: [
            {
              // Under the address it was asked for, which the client matches its answer by.
              uri: params.uri,
              mimeType,
              text,
              _meta: {
                ...(_meta as object),
                'openai/widgetPrefersBorder': false,
                'openai/widgetDescription': 'An Open Artifacts artifact: a preview of its pages, an Open button for the live page, and a button that sends its comments to ChatGPT.',
                'openai/widgetCSP': { connect_domains: [], resource_domains: [] },
              },
            },
          ],
        });
      }
    }
    // Everything else is the daemon's; initialize and tools/list gain the connector's parts.
    const { status, body } = await daemonCall(withoutApps(message), method === 'tools/call' && CARD_CALLS.has(String(params?.name)));
    if (status === 202 || !body) return null;
    const answer = JSON.parse(body) as { result?: Record<string, unknown> };
    if (answer.result && method === 'initialize') {
      answer.result.capabilities = { ...((answer.result.capabilities as object) ?? {}), resources: {} };
      answer.result.instructions = `${String(answer.result.instructions ?? '')}\n\n${CHATGPT_NOTE}`.trim();
    }
    if (answer.result && method === 'tools/list') {
      answer.result.tools = [...((answer.result.tools as unknown[]) ?? []), ...CARD_TOOLS];
    }
    return answer;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, value?: unknown, headers: Record<string, string> = {}): void => {
      if (value === undefined) {
        res.writeHead(status, headers).end();
        return;
      }
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(value));
    };
    const url = new URL(req.url ?? '/', 'http://local');
    const given = Buffer.from(url.pathname);
    const wanted = Buffer.from(path);
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      req.resume();
      return send(404, { error: 'not found' });
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !ORIGINS.has(origin)) {
      req.resume();
      return send(403, { error: 'origin not allowed' });
    }
    if (req.method === 'DELETE') {
      req.resume();
      return send(200);
    }
    if (req.method !== 'POST') {
      req.resume();
      return send(405, undefined, { Allow: 'POST, DELETE' });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return send(413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large.' } });
      chunks.push(chunk as Buffer);
    }
    let body: Rpc | Rpc[];
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Rpc | Rpc[];
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const answers = (await Promise.all((Array.isArray(body) ? body : [body]).map(one))).filter((a) => a !== null);
    if (!answers.length) return send(202);
    return send(200, Array.isArray(body) ? answers : answers[0], { 'Mcp-Session-Id': 'open-artifacts-chatgpt' });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      options.log(`chatgpt: ${(error as Error)?.stack ?? error}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => resolve());
  });
  return server;
}
