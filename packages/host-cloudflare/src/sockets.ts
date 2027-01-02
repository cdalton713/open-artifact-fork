/**
 * A room's page sockets on the WebSocket Hibernation API: the object accepts each page's event socket with
 * `ctx.acceptWebSocket` (not `accept()`), so an object whose pages are all quiet can be evicted from memory while the
 * sockets stay connected, and is made again (its constructor runs) when one of them, a page's request or the Worker's
 * call comes.
 *
 * What survives an eviction is only what the platform keeps: the sockets (`ctx.getWebSockets()`), each with its
 * attachment ({@link SocketAttachment}, at most 16 KiB serialized), and the object's storage. Everything an engine kept
 * of a connection in memory (the type server's or the frame core's client list, the peers' presence, a Sheet's stream,
 * the document listeners) is gone. So a socket the new instance did not accept itself (an orphan) is resumed before the
 * object does anything else ({@link ArtifactRoom.resume} in `room.ts`): its holder is placed again from the
 * attachment's address and token against the CURRENT grants (the token's expiry read at the time it was first
 * accepted, so a connection is not cut later than it would have been without hibernation), the engine takes it as a
 * new connection of the same page (the messages a page gets when its stream starts: a frame core's `hello`, the type
 * server's `agent`, `peers`, …), and the presence it last had is handed back to the engine.
 *
 * Presence: an engine broadcasts its peers (`peers`) to every page each time anyone's changes. Watching those messages
 * as they are sent, each socket's attachment keeps its own client's last state, so presence is restored after a wake
 * without a write to storage per cursor move. A state over {@link MAX_PRESENCE_BYTES} is not kept (it is not restored).
 *
 * The platform's handlers (`webSocketMessage`, `webSocketClose`, `webSocketError`) reach the room through
 * {@link RoomSockets.message} and {@link RoomSockets.closed}. Where the object state has no `acceptWebSocket` (the Node
 * tests' fakes before this, or a host without the API), a socket is `accept()`ed and its events are listened to, as
 * before: it simply never hibernates.
 *
 * A close from the page: with the compatibility date this deployment uses (later than 2026-04-07,
 * `web_socket_auto_reply_to_close`) the runtime answers the Close frame itself; the room only lets the engine know.
 */

import { Buffer } from 'node:buffer';
import type { PrincipalRef } from '@openartifactsai/host';
import type { HostedSocket, WorkersWebSocket } from './bridge/ws.ts';

/** The most of one connection's presence an attachment keeps, bytes of JSON. */
export const MAX_PRESENCE_BYTES = 8 * 1024;
/** The longest handshake URL a socket's attachment keeps; a longer one is refused at the handshake (414). */
export const MAX_URL_BYTES = 4 * 1024;
/** What the platform keeps per attachment, serialized (Cloudflare's limit is 16 KiB; a margin for its encoding). */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 - 512;

/** Whether a handshake's URL fits an attachment (else the handshake is refused with 414). */
export function urlFits(url: string): boolean {
  return Buffer.byteLength(url) <= MAX_URL_BYTES;
}
/** The attachment's own version: an attachment of another shape is not resumed (its socket is closed, the page reconnects). */
export const ATTACHMENT_VERSION = 1;
/** The close code of a socket that cannot be resumed (the page reconnects at once, as after a restart). */
export const RESUME_FAILED_CODE = 1012;

/** Which engine a socket's page talks to. */
export type SocketEngine = 'type' | 'frame';

/** What a socket carries across an eviction (structured-clone values only; at most 16 KiB serialized). */
export interface SocketAttachment {
  v: typeof ATTACHMENT_VERSION;
  engine: SocketEngine;
  /** The handshake's URL (path and query: the page token, the client id). */
  url: string;
  /** The handshake's headers an engine reads again (host, origin, sec-fetch-site). */
  headers: Record<string, string>;
  /** The page's client id. */
  client: string;
  /** Whom the connection was let in for, and with which role (a resumed one must still be that). */
  ref: PrincipalRef | null;
  role: string;
  /** When it was let in, ms (the token's expiry is read at this time on a resume). */
  at: number;
  /**
   * A page artifact's viewer id as the frame core names it in `peers` (`by`): two viewers may use the same client id
   * there (the core keys its clients by viewer and client), so a broadcast's state is kept only for its own viewer.
   */
  viewer?: string;
  /** Its client's last presence state as the engine broadcast it (absent: none, or too large to keep). */
  presence?: Record<string, unknown>;
}

/** An attachment's size as the platform serializes it (JSON is close enough, and larger for most values). */
export function attachmentBytes(attachment: SocketAttachment): number {
  return Buffer.byteLength(JSON.stringify(attachment));
}

/** The headers kept in an attachment. */
const KEPT_HEADERS = ['host', 'origin', 'sec-fetch-site', 'user-agent'];

/** The headers of a handshake an engine needs again on a resume. */
export function keptHeaders(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of KEPT_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) out[name] = value.slice(0, 512);
  }
  return out;
}

/** A platform WebSocket as the hibernation API hands it back (the server end the object accepted). */
export interface HibernatableWebSocket extends WorkersWebSocket {
  serializeAttachment?(value: unknown): void;
  deserializeAttachment?(): unknown;
  readonly readyState?: number;
}

/** The part of a Durable Object's state the hibernation API is (absent: sockets are accepted the old way). */
export interface HibernationState {
  acceptWebSocket?(ws: unknown, tags?: string[]): void;
  getWebSockets?(tag?: string): unknown[];
}

/** One socket of the room, live in this instance. */
export interface RoomSocket {
  readonly ws: HibernatableWebSocket;
  readonly attachment: SocketAttachment;
  /** As an engine takes it. */
  readonly hosted: HostedSocket;
  /** Whether it ended (either side). */
  readonly ended: boolean;
}

class Entry implements RoomSocket {
  readonly ws: HibernatableWebSocket;
  attachment: SocketAttachment;
  ended = false;
  readonly #closeListeners: (() => void)[] = [];
  readonly #messageListeners: ((text: string) => void)[] = [];
  readonly #owner: RoomSockets;
  readonly hosted: HostedSocket;

  constructor(owner: RoomSockets, ws: HibernatableWebSocket, attachment: SocketAttachment) {
    this.#owner = owner;
    this.ws = ws;
    this.attachment = attachment;
    this.hosted = {
      sendText: (text) => {
        if (this.ended) return;
        if (this.#owner.muted(text)) return;
        try {
          ws.send(text);
        } catch {
          this.finish();
          return;
        }
        this.#owner.sent(text);
      },
      close: (code = 1000, reason = '') => {
        if (this.ended) return;
        try {
          ws.close(code, reason);
        } catch {
          // already closing
        } finally {
          this.finish();
        }
      },
      onMessage: (listener) => {
        this.#messageListeners.push(listener);
      },
      onClose: (listener) => {
        if (this.ended) listener();
        else this.#closeListeners.push(listener);
      },
    };
  }

  /** Let go of without closing (see {@link RoomSockets.detach}): its close listeners run, nothing reaches the socket. */
  detach(): void {
    if (this.ended) return;
    this.ended = true;
    for (const listener of this.#closeListeners.splice(0)) {
      try {
        listener();
      } catch {
        // one listener's failure stops none
      }
    }
  }

  message(text: string): void {
    if (this.ended) return;
    for (const listener of this.#messageListeners) listener(text);
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.#owner.forget(this);
    for (const listener of this.#closeListeners.splice(0)) {
      try {
        listener();
      } catch {
        // one listener's failure stops none
      }
    }
  }

  /**
   * Keeps a new attachment (in memory, and on the socket where the platform keeps it). One that would not fit is
   * kept without its presence (the page says it again on its next change).
   */
  keep(attachment: SocketAttachment): void {
    if (attachment.presence !== undefined && attachmentBytes(attachment) > MAX_ATTACHMENT_BYTES) {
      const { presence: _dropped, ...rest } = attachment;
      attachment = rest;
    }
    this.attachment = attachment;
    try {
      this.ws.serializeAttachment?.(attachment);
    } catch {
      // too large: the previous one stays on the socket
    }
  }
}

/** A peer of a `peers` broadcast: its client id, its viewer (a frame core's `by`; null: not said), its state. */
interface BroadcastPeer {
  id: string;
  by: string | null;
  state: Record<string, unknown>;
}

/** The peers of a `peers` broadcast, in either engine's shape, or null when it is not one. */
function peersOf(text: string): BroadcastPeer[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  // The type server: `{ event: 'peers', data: [{ id, kind, name, state }] }` (a client id has one holder there).
  const typePeers = (parsed as { event?: unknown; data?: unknown }).event === 'peers' ? (parsed as { data?: unknown }).data : undefined;
  // A frame core: `{ t: 'peers', peers: [{ peer, by, name, presence }] }` (`by` null unless the page declares `user`).
  const framePeers = (parsed as { t?: unknown; peers?: unknown }).t === 'peers' ? (parsed as { peers?: unknown }).peers : undefined;
  const list = Array.isArray(typePeers) ? typePeers : Array.isArray(framePeers) ? framePeers : null;
  if (!list) return null;
  const out: BroadcastPeer[] = [];
  for (const peer of list) {
    if (!peer || typeof peer !== 'object') continue;
    const id = (peer as { id?: unknown; peer?: unknown }).id ?? (peer as { peer?: unknown }).peer;
    const by = (peer as { by?: unknown }).by;
    const state = (peer as { state?: unknown }).state ?? (peer as { presence?: unknown }).presence;
    if (typeof id === 'string' && state && typeof state === 'object' && !Array.isArray(state)) out.push({ id, by: typeof by === 'string' ? by : null, state: state as Record<string, unknown> });
  }
  return out;
}

/**
 * The state a broadcast gives `attachment`'s own page, or undefined: none, or not surely its own. On the type server a
 * client id has one holder; on a frame core two viewers may share one, so the peer must name this socket's viewer, or
 * be the only one with that client id when the core names no viewer.
 */
function stateFor(attachment: SocketAttachment, peers: BroadcastPeer[]): Record<string, unknown> | undefined {
  const same = peers.filter((p) => p.id === attachment.client);
  if (attachment.engine === 'type') return same.length === 1 ? same[0]!.state : undefined;
  if (same.some((p) => p.by !== null)) {
    const own = same.filter((p) => attachment.viewer !== undefined && p.by === attachment.viewer);
    return own.length === 1 ? own[0]!.state : undefined;
  }
  return same.length === 1 ? same[0]!.state : undefined;
}

/** The room's sockets: accepted for hibernation, their attachments, and the platform's events handed to them. */
export class RoomSockets {
  readonly #state: HibernationState;
  readonly #live = new Map<unknown, Entry>();
  /** Sockets that ended (the platform may still list one while its close is handled): never resumed. */
  readonly #gone = new WeakSet<object>();
  #lastPeers = '';
  #mutePeers = false;

  /**
   * While a wake gives presence back page by page, each restore would send everyone a `peers` list (N restores × N
   * pages): those lists are held back until {@link unmutePeers}, before the last restore, whose list has them all.
   */
  mutePeers(): void {
    this.#mutePeers = true;
  }

  unmutePeers(): void {
    this.#mutePeers = false;
  }

  /** @internal Whether a message is one held back now. */
  muted(text: string): boolean {
    return this.#mutePeers && (text.startsWith('{"event":"peers"') || text.startsWith('{"t":"peers"'));
  }

  constructor(state: HibernationState) {
    this.#state = state;
  }

  /** Whether sockets are accepted for hibernation here. */
  get hibernates(): boolean {
    return typeof this.#state.acceptWebSocket === 'function' && typeof this.#state.getWebSockets === 'function';
  }

  /** The sockets this instance holds. */
  get size(): number {
    return this.#live.size;
  }

  /** Accepts a pair's server end with what it must carry across an eviction. */
  accept(ws: HibernatableWebSocket, attachment: SocketAttachment): RoomSocket {
    const entry = new Entry(this, ws, attachment);
    if (this.hibernates) {
      this.#state.acceptWebSocket!(ws, [`c:${attachment.client.slice(0, 200)}`]);
      entry.keep(attachment);
    } else {
      ws.accept();
      ws.addEventListener('message', (event) => entry.message(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')));
      ws.addEventListener('close', () => entry.finish());
      ws.addEventListener('error', () => entry.finish());
    }
    this.#live.set(ws, entry);
    return entry;
  }

  /**
   * The sockets the platform kept that this instance did not accept (it was evicted and made again), with their
   * attachments (null: none, or of another shape). Each is taken into this instance as it is listed.
   */
  orphans(): Array<{ socket: RoomSocket; attachment: SocketAttachment | null }> {
    if (!this.hibernates) return [];
    const out: Array<{ socket: RoomSocket; attachment: SocketAttachment | null }> = [];
    for (const ws of this.#state.getWebSockets!() as HibernatableWebSocket[]) {
      if (this.#live.has(ws) || this.#gone.has(ws)) continue;
      const attachment = attachmentOf(ws);
      const entry = new Entry(this, ws, attachment ?? { v: ATTACHMENT_VERSION, engine: 'type', url: '', headers: {}, client: '', ref: null, role: 'viewer', at: 0 });
      this.#live.set(ws, entry);
      out.push({ socket: entry, attachment });
    }
    return out;
  }

  /** How many sockets the platform holds for the object that this instance has not taken yet. */
  orphanCount(): number {
    if (!this.hibernates) return 0;
    let n = 0;
    for (const ws of this.#state.getWebSockets!() as object[]) if (!this.#live.has(ws) && !this.#gone.has(ws)) n++;
    return n;
  }

  /** A socket this instance did not hold ended: it is not to be resumed. */
  setAside(ws: unknown): void {
    if (ws && typeof ws === 'object') this.#gone.add(ws);
  }

  /** Whether `ws` is one this instance holds. */
  holds(ws: unknown): boolean {
    return this.#live.has(ws);
  }

  /** `webSocketMessage`: a page's message, to its engine's listener. */
  message(ws: unknown, data: string | ArrayBuffer): void {
    this.#live.get(ws)?.message(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
  }

  /** `webSocketClose` / `webSocketError`: the socket ended. */
  closed(ws: unknown): void {
    this.#live.get(ws)?.finish();
  }

  /**
   * Lets go of every socket without closing it: a later instance of the object took over (the platform's sockets are
   * its now). What this instance's engines still send or close goes nowhere.
   */
  detach(): void {
    // Without the hibernation API the sockets ended with the instance: its engines close them as they stop, as before.
    if (!this.hibernates) return;
    for (const entry of [...this.#live.values()]) entry.detach();
    this.#live.clear();
  }

  /** Ends every socket this instance holds (the room is destroyed). */
  closeAll(code = 1000, reason = ''): void {
    for (const entry of [...this.#live.values()]) entry.hosted.close(code, reason);
  }

  /** @internal An entry ended. */
  forget(entry: Entry): void {
    this.#gone.add(entry.ws);
    if (this.#live.get(entry.ws) === entry) this.#live.delete(entry.ws);
  }

  /**
   * @internal A message went out to a page: a `peers` broadcast's states go into their clients' attachments (each
   * broadcast is sent to every page, so it is read once).
   */
  sent(text: string): void {
    if (!this.hibernates) return;
    if (!text.startsWith('{"event":"peers"') && !text.startsWith('{"t":"peers"')) return;
    if (text === this.#lastPeers) return;
    this.#lastPeers = text;
    const peers = peersOf(text);
    if (!peers) return;
    for (const entry of this.#live.values()) {
      const state = stateFor(entry.attachment, peers);
      if (!state) continue;
      const json = JSON.stringify(state);
      if (JSON.stringify(entry.attachment.presence ?? null) === json) continue;
      if (Buffer.byteLength(json) > MAX_PRESENCE_BYTES) {
        if (entry.attachment.presence !== undefined) {
          const { presence: _dropped, ...rest } = entry.attachment;
          entry.keep(rest);
        }
        continue;
      }
      entry.keep({ ...entry.attachment, presence: JSON.parse(json) as Record<string, unknown> });
    }
  }
}

/** A socket's attachment, when it is one this version wrote. */
function attachmentOf(ws: HibernatableWebSocket): SocketAttachment | null {
  let value: unknown;
  try {
    value = ws.deserializeAttachment?.();
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const a = value as Partial<SocketAttachment>;
  if (a.v !== ATTACHMENT_VERSION || (a.engine !== 'type' && a.engine !== 'frame') || typeof a.url !== 'string' || typeof a.client !== 'string' || typeof a.role !== 'string' || typeof a.at !== 'number') return null;
  return { ...a, headers: a.headers && typeof a.headers === 'object' ? a.headers : {}, ref: a.ref ?? null } as SocketAttachment;
}
