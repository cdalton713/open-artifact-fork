/**
 * The Library events of a site that also takes them over a WebSocket (`cloud.eventSocket`), behind the parts of
 * `EventSource` the pages use (shared-events.ts). With a socket the site's hub can let go of its memory while nothing
 * happens; an open stream never lets it.
 *
 * The address says which: one with `socket=1` is a socket's. So the pages that share a stream by its address agree on
 * it, and a page of an older build, which asks for the plain address, goes on with a stream.
 *
 * An `EventSource` connects again by itself and a `WebSocket` does not, so that is done here. A `ping` every
 * {@link EVENT_SOCKET_PING_MS} keeps the way open and finds a connection that died quietly; two that went unanswered,
 * or a timer that fired much too late (the computer slept), start a new one. When two handshakes in a row fail, the
 * stream is tried: if it opens, the network or the site does not pass a socket now, and the stream is used until it
 * breaks; if it does not, the site is out of reach, and both are tried again, less and less often.
 */

import { EVENT_SOCKET_PING, EVENT_SOCKET_PING_MS, EVENT_SOCKET_PONG } from '@openartifactsai/protocol';
import type { SourceLike } from './shared-events.ts';

const SOCKET_PARAM = 'socket';
/** The longest a handshake may take, ms. */
const HANDSHAKE_MS = 15_000;
/** The longest wait before connecting again, ms. */
const MAX_WAIT_MS = 30_000;
/**
 * A timer this late means the computer slept, ms. A browser runs a hidden tab's timers as rarely as once a minute,
 * which is not that.
 */
const SLEPT_MS = 150_000;

/** The address of `url`'s events over a socket. */
export function socketUrlOf(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}${SOCKET_PARAM}=1`;
}

/** `url` without the mark of {@link socketUrlOf}, or null when it has none. */
export function streamUrlOf(url: string): string | null {
  const [path, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  if (params.get(SOCKET_PARAM) !== '1') return null;
  params.delete(SOCKET_PARAM);
  return params.size ? `${path}?${params}` : path!;
}

/** The parts of `WebSocket` used here. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(text: string): void;
  close(): void;
}

/** What {@link createSocketSource} runs on; tests pass fakes. */
export interface SocketSourceEnv {
  openSocket: (url: string) => SocketLike;
  openStream: (url: string) => SourceLike;
  /** Where the page (or worker) is: a relative address starts there. */
  base: string;
  now?: () => number;
  random?: () => number;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

/** The events of `streamUrl` over a WebSocket, or over its stream where no socket gets through. */
export function createSocketSource(streamUrl: string, env: SocketSourceEnv): SourceLike {
  const now = env.now ?? Date.now;
  const random = env.random ?? Math.random;
  const address = new URL(streamUrl, env.base);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';

  let state = CONNECTING;
  /** Whether anything opened, ever. */
  let opened = false;
  /** Attempts that failed since something was open. */
  let failures = 0;
  /** Lets go of the connection there is, saying nothing. */
  let release: (() => void) | null = null;
  let waiting: ReturnType<typeof setTimeout> | undefined;

  const source: SourceLike = {
    onopen: null,
    onmessage: null,
    onerror: null,
    get readyState() {
      return state;
    },
    close() {
      state = CLOSED;
      clearTimeout(waiting);
      release?.();
      release = null;
    },
  };

  const isOpen = (): void => {
    state = OPEN;
    opened = true;
    failures = 0;
    source.onopen?.();
  };
  /** The connection ended, or did not come about: the next one, after a while. */
  const again = (): void => {
    release = null;
    if (state === CLOSED) return;
    if (state === CONNECTING) failures++;
    state = CONNECTING;
    const wait = Math.min(MAX_WAIT_MS, 1000 * 2 ** Math.max(0, failures - 1)) * (0.5 + random() / 2);
    // Two handshakes in a row did not work: the stream's turn, then theirs again.
    waiting = setTimeout(failures % 3 === 2 ? stream : socket, wait);
    source.onerror?.();
  };

  const socket = (): void => {
    let ws: SocketLike;
    try {
      ws = env.openSocket(address.href);
    } catch {
      return again();
    }
    let pinging: ReturnType<typeof setInterval> | undefined;
    let unanswered = 0;
    const letGo = (): void => {
      clearTimeout(late);
      clearInterval(pinging);
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        // never opened
      }
    };
    const ended = (): void => {
      letGo();
      again();
    };
    const late = setTimeout(ended, HANDSHAKE_MS);
    release = letGo;
    ws.onclose = ended;
    ws.onerror = ended;
    ws.onmessage = (event) => {
      unanswered = 0;
      if (typeof event.data === 'string' && event.data !== EVENT_SOCKET_PONG) source.onmessage?.({ data: event.data } as MessageEvent<string>);
    };
    ws.onopen = () => {
      clearTimeout(late);
      let last = now();
      pinging = setInterval(() => {
        const at = now();
        if (unanswered >= 2 || at - last > SLEPT_MS) return ended();
        last = at;
        unanswered++;
        try {
          ws.send(EVENT_SOCKET_PING);
        } catch {
          ended();
        }
      }, EVENT_SOCKET_PING_MS);
      isOpen();
    };
  };

  const stream = (): void => {
    let events: SourceLike;
    try {
      events = env.openStream(streamUrl);
    } catch {
      return again();
    }
    const letGo = (): void => {
      events.onopen = events.onmessage = events.onerror = null;
      events.close();
    };
    release = letGo;
    events.onopen = isOpen;
    events.onmessage = (event) => source.onmessage?.(event);
    events.onerror = () => {
      // Refused, and nothing ever opened: as an `EventSource`, it gives up.
      const refused = events.readyState === CLOSED && !opened;
      letGo();
      if (!refused) return again();
      release = null;
      state = CLOSED;
      source.onerror?.();
    };
  };

  socket();
  return source;
}

/** Opens the events of `url` as its address says ({@link socketUrlOf}), or null where there is no `EventSource`. */
export function openEvents(url: string): SourceLike | null {
  if (typeof EventSource === 'undefined') return null;
  const openStream = (address: string): SourceLike => new EventSource(address) as unknown as SourceLike;
  const streamUrl = streamUrlOf(url);
  if (streamUrl === null) return openStream(url);
  if (typeof WebSocket === 'undefined') return openStream(streamUrl);
  return createSocketSource(streamUrl, { openSocket: (address) => new WebSocket(address) as unknown as SocketLike, openStream, base: location.href });
}
