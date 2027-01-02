/**
 * A site's `link.events` over a WebSocket (`features.eventSocket`): each message is one event as JSON, the same as a
 * stream's `data:`. The site can let go of its memory between events with one, which a stream never lets it.
 *
 * The socket is asked whether it still stands: a `ping` every {@link EVENT_SOCKET_PING_MS}, and one that went
 * unanswered twice, or a timer that fired much too late (this computer slept), ends it, so the caller connects again.
 */

import { EVENT_SOCKET_PING, EVENT_SOCKET_PING_MS, EVENT_SOCKET_PONG } from '@openartifactsai/protocol';

/** The longest a handshake may take, ms. */
const HANDSHAKE_MS = 15_000;

/** Node's `WebSocket`, which takes the handshake's headers (a browser's does not). It follows no redirect. */
export type HeaderWebSocket = new (url: string, options: { headers: Record<string, string> }) => WebSocket;

export interface LinkSocketOptions {
  signal: AbortSignal;
  WebSocket: HeaderWebSocket;
  pingMs?: number;
  now?: () => number;
}

/** Opens the socket; its messages, ending when it does. Null when the handshake did not work (refused, not passed on the way, aborted). */
export function openLinkSocket(url: URL, token: string, options: LinkSocketOptions): Promise<AsyncIterable<string> | null> {
  const { signal } = options;
  const pingMs = options.pingMs ?? EVENT_SOCKET_PING_MS;
  const now = options.now ?? Date.now;
  if (signal.aborted) return Promise.resolve(null);
  const address = new URL(url);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((opened) => {
    let socket: WebSocket;
    try {
      socket = new options.WebSocket(address.href, { headers: { Authorization: `Bearer ${token}` } });
    } catch {
      return opened(null);
    }
    const waiting: string[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    let pinging: ReturnType<typeof setInterval> | undefined;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearTimeout(late);
      clearInterval(pinging);
      signal.removeEventListener('abort', end);
      try {
        socket.close();
      } catch {
        // never opened
      }
      opened(null);
      wake?.();
    };
    const late = setTimeout(end, HANDSHAKE_MS);
    signal.addEventListener('abort', end, { once: true });
    socket.onerror = end;
    socket.onclose = end;
    let unanswered = 0;
    socket.onmessage = (event) => {
      unanswered = 0;
      if (ended || typeof event.data !== 'string' || event.data === EVENT_SOCKET_PONG) return;
      waiting.push(event.data);
      wake?.();
    };
    socket.onopen = () => {
      if (ended) return;
      clearTimeout(late);
      let last = now();
      pinging = setInterval(() => {
        const at = now();
        if (unanswered >= 2 || at - last > pingMs * 2) return end();
        last = at;
        unanswered++;
        try {
          socket.send(EVENT_SOCKET_PING);
        } catch {
          end();
        }
      }, pingMs);
      pinging.unref?.();
      opened(messages());
    };
    async function* messages(): AsyncGenerator<string> {
      try {
        for (;;) {
          const next = waiting.shift();
          if (next !== undefined) yield next;
          else if (ended) return;
          else await new Promise<void>((done) => (wake = done));
        }
      } finally {
        end();
      }
    }
  });
}
