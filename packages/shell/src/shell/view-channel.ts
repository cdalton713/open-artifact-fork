/**
 * The host channel of a Shell opened as a top-level view (`host.open`'s `embed_url`: the Shell's address with
 * `?oa_view=<ticket>`, no parent frame). The Shell claims the one-time ticket over a WebSocket to
 * `/api/open-artifacts.view` (its first message, `view`, carries a key only this Shell knows), then sends what it would
 * have posted to a parent frame with `POST /api/open-artifacts.view` and that key; the adapter's commands come down the
 * socket. A browser opens at most six HTTP/1.1 connections to one host and a WebSocket is not one of them, so a host
 * with many views open (an app's tabs) still loads the next one; where no socket opens, the same claim goes over an
 * event stream (`GET`) instead.
 * The ticket leaves the address once claimed; the key stays in this tab's session storage, so a reload comes back to
 * the same view (within the daemon's grace). A channel that drops is claimed again with the key: while no daemon
 * answers the Shell keeps asking, and once one does, for as long as the host's adapter may take to connect to it and
 * take the view back (`view.resume`).
 */

import { LIBRARY_ROUTES, VIEW_TICKET_PARAM, type ShellToHost } from '@openartifactsai/protocol';

const ROUTE = `/api/open-artifacts.${LIBRARY_ROUTES.view}`;
/** The longest wait between two tries to come back to a view, ms. */
const RETRY_MS = 5_000;
/** How long a daemon may say it has no such view before the Shell gives it up, ms: its host connects again too. */
const REFUSED_MS = 90_000;

/** Longest wait for the daemon to take one message before the next is sent anyway, ms. */
const SEND_TIMEOUT_MS = 10_000;

interface Claimed {
  view: string;
  key: string;
}

let current: Claimed | null = null;

const storageKey = (id: string): string => `open-artifacts.view.${id}`;

function stored(id: string): Claimed | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(storageKey(id)) ?? 'null') as Partial<Claimed> | null;
    return raw && typeof raw.view === 'string' && typeof raw.key === 'string' ? { view: raw.view, key: raw.key } : null;
  } catch {
    return null;
  }
}

function store(id: string, claimed: Claimed | null): void {
  try {
    if (claimed) sessionStorage.setItem(storageKey(id), JSON.stringify(claimed));
    else sessionStorage.removeItem(storageKey(id));
  } catch {
    // No session storage: a reload starts without the view.
  }
}

/**
 * Whether this Shell is a view an adapter opened: a ticket on its address, or the key of one it claimed before a
 * reload. Asked before {@link startViewChannel} takes the ticket off the address.
 */
export function holdsView(id: string): boolean {
  return new URL(location.href).searchParams.get(VIEW_TICKET_PARAM) !== null || stored(id) !== null;
}

/** The ticket on this address, removed from it (it is used once; a reload uses the key). */
export function takeTicket(): string | null {
  const url = new URL(location.href);
  const ticket = url.searchParams.get(VIEW_TICKET_PARAM);
  if (ticket === null) return null;
  url.searchParams.delete(VIEW_TICKET_PARAM);
  history.replaceState(history.state, '', url);
  return ticket || null;
}

/** What comes down the channel, and its end (`opened`: whether it was ever open). */
interface StreamHandlers {
  view: (data: { view?: unknown; key?: unknown }) => void;
  command: (message: unknown) => void;
  lost: (opened: boolean) => void;
}
interface Stream {
  close(): void;
}

/** Whether to try a WebSocket first (until one fails to open in this page). */
let useSocket = typeof WebSocket !== 'undefined';

/** The channel over a WebSocket: JSON text messages, `{type: 'view', …}` then `{type: 'command', command}`. */
function openSocket(path: string, on: StreamHandlers): Stream {
  const url = new URL(path, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  let opened = false;
  let done = false;
  socket.addEventListener('open', () => (opened = true));
  socket.addEventListener('message', (event) => {
    try {
      const data = JSON.parse(String((event as MessageEvent).data)) as { type?: unknown; command?: unknown };
      if (data.type === 'view') on.view(data as { view?: unknown; key?: unknown });
      else if (data.type === 'command') on.command(data.command);
    } catch {
      // Not JSON: dropped.
    }
  });
  socket.addEventListener('close', () => {
    if (done) return;
    done = true;
    on.lost(opened);
  });
  return {
    close: () => {
      done = true;
      socket.close();
    },
  };
}

/** The channel over an event stream: events `view` and `command`. */
function openEvents(path: string, on: StreamHandlers): Stream {
  const source = new EventSource(path);
  let done = false;
  source.addEventListener('view', (event) => {
    try {
      on.view(JSON.parse((event as MessageEvent<string>).data) as { view?: unknown; key?: unknown });
    } catch {
      // Not a view event.
    }
  });
  source.addEventListener('command', (event) => {
    try {
      on.command(JSON.parse((event as MessageEvent<string>).data));
    } catch {
      // Not JSON: dropped.
    }
  });
  source.addEventListener('error', () => {
    source.close();
    if (done) return;
    done = true;
    on.lost(true);
  });
  return {
    close: () => {
      done = true;
      source.close();
    },
  };
}

/** What the daemon says of a view this Shell held: still (or again) its own, not there, or no daemon answers. */
async function askView(claimed: Claimed): Promise<'held' | 'refused' | 'away'> {
  try {
    // No event: `invalid_argument` (400) for the view's own key, `not_found` (404) for any other.
    const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claimed), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    return response.status === 404 ? 'refused' : response.status === 400 ? 'held' : 'away';
  } catch {
    return 'away';
  }
}

/**
 * Starts the view channel of artifact `id` when this Shell was opened as a top-level view; `null` when it was not.
 * `onOpen` runs each time the view is claimed, also when the Shell came back to it (it says `shell_hello`, and the page's
 * place and save state once the host answers), `onCommand` for each host message.
 */
export function startViewChannel(id: string, handlers: { onCommand: (message: unknown) => void; onOpen: () => void }): (() => void) | null {
  const ticket = takeTicket();
  const kept = ticket ? null : stored(id);
  if (!ticket && !kept) return null;
  let stopped = false;
  let source: Stream | null = null;
  /** Tries to come back since the view was last claimed, and since when a daemon says it has none such. */
  let tries = 0;
  let refusedAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = (view: string, key: string | null, socket = useSocket): void => {
    const query = new URLSearchParams({ view, id, ...(key ? { key } : {}) });
    source = (socket ? openSocket : openEvents)(`${ROUTE}?${query}`, {
      view: (data) => {
        if (typeof data.view !== 'string' || typeof data.key !== 'string') return;
        // No socket opens here (a proxy that does not pass them on) and an event stream does: that from now on.
        if (!socket) useSocket = false;
        current = { view: data.view, key: data.key };
        store(id, current);
        tries = 0;
        refusedAt = null;
        handlers.onOpen();
      },
      command: handlers.onCommand,
      lost: (opened) => {
        source = null;
        if (stopped) return;
        // No socket opened: the same claim over an event stream, which says whether it was the claim or the socket.
        if (socket && !opened) open(view, key, false);
        // A ticket that was refused is of no more use.
        else if (!current) store(id, null);
        else comeBack(current);
      },
    });
  };
  const comeBack = (claimed: Claimed): void => {
    tries += 1;
    timer = setTimeout(async () => {
      const answer = await askView(claimed);
      if (stopped) return;
      if (answer === 'held') return open(claimed.view, claimed.key);
      refusedAt = answer === 'refused' ? (refusedAt ?? Date.now()) : null;
      if (refusedAt === null || Date.now() - refusedAt < REFUSED_MS) return comeBack(claimed);
      store(id, null);
      current = null;
    }, Math.min(1000 * tries, RETRY_MS));
  };
  if (ticket) open(ticket, null);
  else if (kept) {
    current = kept;
    open(kept.view, kept.key);
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
    source?.close();
    current = null;
  };
}

/** The last message on its way: the next one is sent once it was taken. */
let sending: Promise<void> = Promise.resolve();

/**
 * Sends a host message through the view channel; nothing before the view is claimed. Messages go one at a time, in
 * the order said: each is its own POST, and two in flight at once may be taken in either order (a `saving` taken
 * after the `saved` that followed it would leave the host showing `saving` for good).
 */
export function viewSend(message: ShellToHost | (ShellToHost & { artifact: string })): void {
  const claimed = current;
  if (!claimed) return;
  const body = JSON.stringify({ view: claimed.view, key: claimed.key, event: message });
  sending = sending.then(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    return fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: controller.signal })
      .then(() => undefined, () => undefined)
      .finally(() => clearTimeout(timer));
  });
}
