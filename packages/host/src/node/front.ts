/**
 * The host's listener, which can open before the host behind it.
 *
 * With the catalog in Postgres a new host waits until the old one has let the site go (`postgres.ts`). A platform that
 * replaces containers (Azure Container Apps, Kubernetes) stops the old one only once the new one answers its health
 * check, so the new one has to answer while it waits: it is healthy and says `standby`, and a request that already comes
 * in is held until the host opens, up to {@link HOLD_MS}. One that stands by for longer than {@link STANDBY_MS} is no
 * hand-over (two copies run at once): it reports itself unhealthy, so no request is sent to it, until its turn comes.
 *
 * The host with a SQLite catalog listens once it is ready; its front is open from the first request on.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { adoptLegacyPath, withLegacyMarker, type DaemonHealth } from '@openartifactsai/protocol';

/** The health check (no session, on any host name): what the daemon's answers, once the catalog answers a query. */
export const HEALTH_PATH = '/__open-artifacts/health';

/** How long an idle connection is kept open behind a trusted proxy, ms (longer than the proxies' own idle timeouts). */
export const PROXY_KEEP_ALIVE_MS = 130_000;

/** How long a request waits for the host to open, ms, and how many may wait at a time. */
const HOLD_MS = 60_000;
const HOLD_MAX = 1_000;
/** How long a waiting host counts as healthy, ms. */
const STANDBY_MS = 2 * 60_000;
/** What a client that is turned away is told to wait, seconds. */
const RETRY_AFTER = '5';

export interface FrontHandlers {
  request(req: IncomingMessage, res: ServerResponse): void;
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Throws when the catalog does not answer. */
  check(): Promise<unknown>;
}

export interface Front {
  readonly server: Server;
  /** Listens; answers the port. */
  listen(port: number, bind: string): Promise<number>;
  /** The database answered, and another host is still active. */
  standby(): void;
  /** Hands over what waited and everything from now on. */
  open(handlers: FrontHandlers): void;
  /** Answers nothing any more (503): this host is stopping, or no longer the active one. */
  shut(why: string): void;
}

export interface FrontOptions {
  version: string;
  trustProxy?: boolean;
  holdMs?: number;
  standbyMs?: number;
}

export function createFront(options: FrontOptions): Front {
  const { version, holdMs = HOLD_MS, standbyMs = STANDBY_MS } = options;
  let handlers: FrontHandlers | null = null;
  let why = 'The host is starting: its database has not answered yet.';
  let standbySince: number | null = null;
  let shut = false;
  const held = new Set<{ go(): void; refuse(): void }>();

  const refuse = (res: ServerResponse): void => {
    if (res.headersSent || res.destroyed) return;
    const text = JSON.stringify({ code: 'unavailable', message: why });
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store', 'retry-after': RETRY_AFTER });
    res.end(res.req.method === 'HEAD' ? undefined : text);
  };

  const hold = (req: IncomingMessage, res: ServerResponse): void => {
    if (held.size >= HOLD_MAX) return refuse(res);
    const settle = (work: () => void): void => {
      clearTimeout(timer);
      held.delete(entry);
      res.off('close', entry.forget);
      work();
    };
    const entry = {
      go: () => settle(() => handlers!.request(req, res)),
      refuse: () => settle(() => refuse(res)),
      forget: () => settle(() => undefined),
    };
    const timer = setTimeout(entry.refuse, holdMs);
    timer.unref();
    held.add(entry);
    res.on('close', entry.forget);
  };

  const health = async (res: ServerResponse): Promise<void> => {
    let status = 200;
    let body: DaemonHealth & { standby?: true; code?: string; message?: string } = { openArtifacts: 1, version };
    const unavailable = (message: string): void => {
      status = 503;
      body = { openArtifacts: 1, version, code: 'unavailable', message };
    };
    if (handlers) {
      try {
        await handlers.check();
      } catch (error) {
        unavailable(`The catalog does not answer: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (!shut && standbySince !== null && Date.now() - standbySince < standbyMs) body = { openArtifacts: 1, version, standby: true };
    else unavailable(why);
    // Both markers: a daemon from before the rename checks `openArtifact === 1`.
    const text = JSON.stringify(withLegacyMarker(body));
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
    res.end(res.req.method === 'HEAD' ? undefined : text);
  };

  const server = createServer({ requestTimeout: 0 }, (req, res) => {
    // A daemon or page from before the rename asks `/api/open-artifact.*`, `/__open-artifact/*`, `/_open-artifact/*`.
    adoptLegacyPath(req);
    // The health check answers on any name: a load balancer probes by address.
    if (req.url === HEALTH_PATH && (req.method === 'GET' || req.method === 'HEAD')) return void health(res);
    if (handlers) handlers.request(req, res);
    else if (shut) refuse(res);
    else hold(req, res);
  });
  // Behind a proxy that keeps upstream connections open (Caddy: 2 min, ALB: 60 s), close idle ones later than it does,
  // so it never sends a request on a connection this side has just closed (a spurious 502).
  if (options.trustProxy) {
    server.keepAliveTimeout = PROXY_KEEP_ALIVE_MS;
    server.headersTimeout = PROXY_KEEP_ALIVE_MS + 5_000;
  }
  server.on('upgrade', (req, socket, head) => {
    adoptLegacyPath(req);
    // A page opens its socket again by itself, so it is not held.
    if (handlers) handlers.upgrade(req, socket, head);
    else socket.end(`HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: ${RETRY_AFTER}\r\nContent-Length: 0\r\n\r\n`);
  });

  return {
    server,
    listen: (port, bind) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bind, () => {
          server.off('error', reject);
          resolve((server.address() as AddressInfo).port);
        });
      }),
    standby() {
      if (standbySince !== null) return;
      standbySince = Date.now();
      why = 'Another host is active for this site: this one waits for it to stop.';
    },
    open(given) {
      if (shut) return;
      handlers = given;
      for (const waiting of [...held]) waiting.go();
    },
    shut(reason) {
      shut = true;
      handlers = null;
      why = reason;
      for (const waiting of [...held]) waiting.refuse();
    },
  };
}
