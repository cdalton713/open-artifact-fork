/** Most messages an embed may send per second before it is stopped. */
export const EMBED_FLOOD_LIMIT = 2000;

/** Counts an embed's messages; `hit()` returns `true` once it sent too many within a second. */
export function createFloodGuard(limit = EMBED_FLOOD_LIMIT, windowMs = 1000): { hit(now?: number): boolean } {
  let start = -Infinity;
  let count = 0;
  return {
    hit(now = Date.now()) {
      if (now - start >= windowMs) {
        start = now;
        count = 0;
      }
      count += 1;
      return count > limit;
    },
  };
}


const CAPACITY = { save: 5, show: 1, change: 1 } as const;
type Lane = keyof typeof CAPACITY;
type Packet = Record<string, unknown>;

function laneOf(packet: Packet): Lane | undefined {
  if (packet.boardEmbed === 'save') return 'save';
  if (packet.kind === 'show' || packet.kind === 'change') return packet.kind;
}

/** The frame serializes its state and edits to strings. Only a requested screenshot carries binary data. */
export function fitsEmbedInbox(packet: Packet): boolean {
  let left = 32_768 - 33;
  for (const key in packet) {
    if (!Object.hasOwn(packet, key)) continue;
    const value = packet[key];
    if (value !== null && typeof value === 'object' &&
        !(key === 'pixels' && packet.kind === 'shot' && value instanceof ArrayBuffer)) return false;
    left -= key.length + 1 + (typeof value === 'string' ? value.length : 0);
    if (left < 0) return false;
  }
  return true;
}

/** Coalesce requests only while an earlier one is still being handled by the board. */
export function createInboxQueue(send: (packet: Packet) => void, fail: () => void) {
  const outstanding = { save: 0, change: 0, show: 0 };
  const pending = new Map<Lane, Packet>();
  const traffic = createFloodGuard();
  let ended = false;
  function forward(packet: Packet, lane?: Lane): void {
    if (lane) {
      if (outstanding[lane] >= CAPACITY[lane]) {
        pending.set(lane, packet);
        return;
      }
      outstanding[lane]++;
    }
    send(packet);
  }
  function receive(packet: Packet, now = performance.now()): void {
    if (ended) return;
    if (traffic.hit(now) || !fitsEmbedInbox(packet)) {
      ended = true;
      pending.clear();
      fail();
      return;
    }
    forward(packet, laneOf(packet));
  }
  function handled(lane: Lane): void {
    if (ended || !outstanding[lane]) return;
    outstanding[lane]--;
    const next = pending.get(lane);
    if (next) {
      pending.delete(lane);
      forward(next, lane);
    }
  }
  return { receive, handled };
}

function isPacket(data: unknown): data is Packet {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}

export function joinInbox(frame: MessagePort, board: MessagePort): () => void {
  const close = () => {
    frame.close();
    board.close();
  };
  const halt = () => {
    board.postMessage(null);
    close();
  };
  const queue = createInboxQueue(packet => {
    const pixels = packet.pixels;
    board.postMessage(packet, pixels instanceof ArrayBuffer ? [pixels] : []);
  }, halt);
  frame.onmessage = (event: MessageEvent<unknown>) => {
    if (isPacket(event.data)) queue.receive(event.data);
  };
  board.onmessage = (event: MessageEvent<unknown>) => {
    if (!isPacket(event.data)) return;
    const lane = event.data.handled;
    if (lane === 'save' || lane === 'change' || lane === 'show') queue.handled(lane);
    else frame.postMessage(event.data);
  };
  frame.onmessageerror = board.onmessageerror = halt;
  return close;
}

export type EmbedInbox = Pick<MessagePort, 'postMessage' | 'close'>;

/** Wait for startup before transferring the only frame port. A blocked worker can then fall back to the same queue. */
export function connectInbox(
  frame: MessagePort, spawn: () => Worker, receive: (event: MessageEvent) => void, fail: () => void,
): EmbedInbox {
  const { port1: board, port2: peer } = new MessageChannel();
  let worker: Worker | undefined;
  let stopLocal: (() => void) | undefined;
  let ready = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    board.close();
    worker?.terminate();
    stopLocal?.();
    if (!ready) {
      frame.close();
      peer.close();
    }
  };
  const stop = () => {
    if (closed) return;
    close();
    fail();
  };
  function fallback(): void {
    if (closed || ready) return;
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    stopLocal = joinInbox(frame, peer);
    ready = true;
  }
  board.onmessage = (event: MessageEvent<unknown>) => {
    if (closed) return;
    if (!isPacket(event.data)) return stop();
    const handled = laneOf(event.data);
    receive(event);
    if (handled && !closed) board.postMessage({ handled });
  };
  board.onmessageerror = stop;
  try {
    const started = spawn();
    worker = started;
    timer = setTimeout(fallback, 1200);
    started.onmessage = (event: MessageEvent<unknown>) => {
      if (closed || ready || started !== worker || event.data !== 'ready') return;
      clearTimeout(timer);
      try {
        started.postMessage('connect', [frame, peer]);
        ready = true;
      } catch {
        fallback();
      }
    };
    started.onerror = event => {
      event.preventDefault();
      if (started !== worker) return;
      if (ready) stop();
      else fallback();
    };
  } catch {
    fallback();
  }
  return { postMessage: message => board.postMessage(message), close };
}
