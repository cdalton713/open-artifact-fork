/**
 * MCP sampling: the daemon asks an MCP client's model with `sampling/createMessage`, for a client that declared
 * `sampling` in `initialize`.
 *
 * The daemon's MCP endpoint answers POSTs with JSON, so a request from the daemon to the client needs the client's
 * own stream: a client that declared `sampling` is given its own `Mcp-Session-Id` in the `initialize` answer, opens
 * `GET /mcp` with it (`Accept: text/event-stream`), and the daemon writes its requests there as SSE `message` events.
 * The client POSTs its answers (JSON-RPC responses) with the same session id. `open-artifacts mcp` does this for the
 * stdio client it bridges; a client that speaks HTTP MCP itself does it as the Streamable HTTP transport says.
 *
 * A client is asked only while its stream is open. A stream that closes fails the rounds it had pending
 * (`disconnected`); the session is kept a while for the client to open it again, then forgotten.
 */

import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { readSse, type McpMessage, type McpReply } from '@openartifactsai/protocol';
import { mcpIdentity, type McpSampler } from './harness-sources.ts';

/** How long a session without a stream is kept for its client to open one again, ms. */
export const MCP_SESSION_KEEP_MS = 120_000;
/** How often an idle stream gets a comment line, so proxies and the client keep it open, ms. */
const SSE_KEEPALIVE_MS = 15_000;

interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

interface Session {
  id: string;
  harness: string;
  clientName?: string;
  /** Its `clientInfo.name`, as it said it. */
  clientId?: string;
  tools: boolean;
  stream: ServerResponse | null;
  keepalive: ReturnType<typeof setInterval> | null;
  pending: Map<string, Pending>;
  closedAt: number;
  next: number;
}

/** A client's error answer, with its JSON-RPC code. */
export class McpClientError extends Error {
  readonly code: number | string;
  constructor(code: number | string, message: string) {
    super(message);
    this.code = code;
  }
}

/** What a client declared in `initialize`: whether it samples, and with tools. */
export function samplingOf(capabilities: unknown): { sampling: boolean; tools: boolean } {
  const sampling = (capabilities as { sampling?: unknown } | null | undefined)?.sampling;
  if (!sampling || typeof sampling !== 'object') return { sampling: false, tools: false };
  return { sampling: true, tools: !!(sampling as { tools?: unknown }).tools };
}

function clientNameOf(params: McpMessage['params']): string | undefined {
  const info = (params as { clientInfo?: { title?: unknown; name?: unknown } } | undefined)?.clientInfo;
  const name = info?.title ?? info?.name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : undefined;
}

function clientIdOf(params: McpMessage['params']): string | undefined {
  const name = (params as { clientInfo?: { name?: unknown } } | undefined)?.clientInfo?.name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : undefined;
}

/** The harness the daemon gives a client that names no profile (`mcp`): one per client name, so two apps never share one. */
export const GENERIC_MCP_HARNESS = 'mcp';

/**
 * The source key of a client: its profile, or for a plain client (`mcp`) `mcp-<its clientInfo.name>`, so a permission
 * given to one plain client is never used by another.
 */
export function samplerHarness(harness: string, clientId: string | undefined): string {
  if (harness !== GENERIC_MCP_HARNESS) return harness;
  const slug = (clientId ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${GENERIC_MCP_HARNESS}-${slug || 'unnamed'}`;
}

export class McpSampling {
  readonly #sessions = new Map<string, Session>();

  /**
   * An `initialize` from a client: the session id its answer carries, its own for a client that declared `sampling`
   * (null: the shared one).
   */
  initialize(message: McpMessage, harness: string): string | null {
    if (message?.method !== 'initialize') return null;
    const declared = samplingOf(message.params?.capabilities);
    if (!declared.sampling) return null;
    this.#sweep();
    const id = `oa-${randomBytes(12).toString('base64url')}`;
    const clientName = clientNameOf(message.params);
    const clientId = clientIdOf(message.params);
    this.#sessions.set(id, { id, harness, ...(clientName ? { clientName } : {}), ...(clientId ? { clientId } : {}), tools: declared.tools, stream: null, keepalive: null, pending: new Map(), closedAt: Date.now(), next: 1 });
    return id;
  }

  /** Whether `id` is a sampling session the daemon handed out. */
  knows(id: string | undefined): boolean {
    return !!id && this.#sessions.has(id);
  }

  /** Whether any client's stream is open (the daemon is in use). */
  busy(): boolean {
    for (const session of this.#sessions.values()) if (session.stream) return true;
    return false;
  }

  /** The client's stream (`GET /mcp`): the daemon's requests go down it. A second stream replaces the first. */
  open(id: string, res: ServerResponse): boolean {
    const session = this.#sessions.get(id);
    if (!session) return false;
    if (session.stream) this.#close(session, 'replaced');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Mcp-Session-Id': id });
    res.write(': open\n\n');
    session.stream = res;
    session.keepalive = setInterval(() => res.write(': keepalive\n\n'), SSE_KEEPALIVE_MS);
    session.keepalive.unref?.();
    const onClose = (): void => {
      if (session.stream === res) this.#close(session, 'closed');
    };
    res.on('close', onClose);
    res.on('error', onClose);
    return true;
  }

  /** A message the client POSTed that answers one of the daemon's requests; false when it answers none. */
  answer(id: string | undefined, message: McpMessage | McpReply): boolean {
    const session = id ? this.#sessions.get(id) : undefined;
    if (!session || (message as McpMessage).method !== undefined || message.id === undefined || message.id === null) return false;
    const pending = session.pending.get(String(message.id));
    if (!pending) return false;
    session.pending.delete(String(message.id));
    const reply = message as McpReply;
    if (reply.error) pending.reject(new McpClientError(reply.error.code, reply.error.message || 'The client refused the request.'));
    else pending.resolve(reply.result);
    return true;
  }

  /** The client ended its session (`DELETE /mcp`). */
  forget(id: string | undefined): void {
    const session = id ? this.#sessions.get(id) : undefined;
    if (!session) return;
    this.#close(session, 'ended');
    this.#sessions.delete(session.id);
  }

  /** Every client that samples, as a model source. */
  samplers(): McpSampler[] {
    this.#sweep();
    return [...this.#sessions.values()].map((session) => ({
      harness: samplerHarness(session.harness, session.clientId),
      ...(session.clientName ? { clientName: session.clientName } : {}),
      identity: mcpIdentity(session.harness, session.clientId),
      connected: !!session.stream,
      tools: session.tools,
      request: (params, signal) => this.request(session.id, 'sampling/createMessage', params, signal),
    }));
  }

  /** Sends a request down the client's stream; aborting sends `notifications/cancelled`. */
  request(id: string, method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const session = this.#sessions.get(id);
    if (!session?.stream) return Promise.reject(new McpClientError('disconnected', 'The client is not connected.'));
    const requestId = `oa-${session.next++}`;
    return new Promise<unknown>((resolve, reject) => {
      const done = (): void => {
        signal.removeEventListener('abort', onAbort);
        session.pending.delete(requestId);
      };
      const onAbort = (): void => {
        done();
        this.#send(session, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason: 'The page stopped the call.' } });
        reject(new McpClientError('cancelled', 'Cancelled.'));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      session.pending.set(requestId, {
        resolve: (result) => {
          done();
          resolve(result);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      this.#send(session, { jsonrpc: '2.0', id: requestId, method, params });
    });
  }

  /** Closes every stream (the daemon is closing). */
  close(): void {
    for (const session of this.#sessions.values()) this.#close(session, 'ended');
    this.#sessions.clear();
  }

  #send(session: Session, message: Record<string, unknown>): void {
    session.stream?.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
  }

  #close(session: Session, _why: string): void {
    if (session.keepalive) clearInterval(session.keepalive);
    session.keepalive = null;
    const stream = session.stream;
    session.stream = null;
    session.closedAt = Date.now();
    if (stream && !stream.writableEnded) stream.end();
    const pending = [...session.pending.values()];
    session.pending.clear();
    for (const p of pending) p.reject(new McpClientError('disconnected', 'The client disconnected.'));
  }

  #sweep(): void {
    const now = Date.now();
    for (const session of this.#sessions.values()) {
      if (!session.stream && now - session.closedAt > MCP_SESSION_KEEP_MS) this.#sessions.delete(session.id);
    }
  }
}

// ---- the bridge's side -------------------------------------------------------------------------------------------

/** What {@link relaySamplingStream} needs from `open-artifacts mcp`. */
export interface SamplingRelay {
  /** The daemon's address and headers now (token, harness, session id), or null while no daemon runs. */
  target(): Promise<{ url: string; headers: Record<string, string> } | null>;
  /** Asks the daemon for a session again (re-sends the client's `initialize`); false when it cannot. */
  reconnect(): Promise<boolean>;
  /** Writes one message to the client. */
  write(line: string): void;
  /** How long to wait before looking again, ms (default 3000). */
  retryMs?: number;
  signal?: AbortSignal;
}

/**
 * Keeps the client's sampling stream open (`GET /mcp`) and writes what comes down it to the client, until `signal`
 * aborts. A stream that ends is opened again once a daemon runs (this does not start one: a daemon that went idle
 * stays stopped until the client calls); a session the daemon no longer knows is asked for again.
 */
export async function relaySamplingStream(relay: SamplingRelay): Promise<void> {
  const wait = (): Promise<void> => new Promise((done) => setTimeout(done, relay.retryMs ?? 3000).unref?.());
  while (!relay.signal?.aborted) {
    const target = await relay.target().catch(() => null);
    if (!target) {
      await wait();
      continue;
    }
    let response: Response;
    try {
      response = await fetch(`${target.url}/mcp`, { method: 'GET', headers: { ...target.headers, Accept: 'text/event-stream' }, ...(relay.signal ? { signal: relay.signal } : {}) });
    } catch {
      await wait();
      continue;
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      // A daemon that restarted knows no session: ask for one again.
      if (!(await relay.reconnect().catch(() => false))) await wait();
      continue;
    }
    try {
      for await (const { data } of readSse(response.body)) if (data) relay.write(data.replace(/\n/g, ' '));
    } catch {
      // the stream broke: open it again
    }
    if (!relay.signal?.aborted) await wait();
  }
}
