/**
 * The Library events over a WebSocket (`socket-source.ts`): connected again when it drops, pinged so a dead way is
 * found, and replaced by the stream where no socket gets through.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { siteTakesEventSocket } from '../src/lib/cloud.ts';
import { createSharedStream, type SourceLike } from '../src/lib/shared-events.ts';
import { createSocketSource, socketUrlOf, streamUrlOf, type SocketLike } from '../src/lib/socket-source.ts';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(text: string): void {
    this.sent.push(text);
  }
  close(): void {
    this.closed = true;
  }
}

function world() {
  const sockets: FakeSocket[] = [];
  const streams: (SourceLike & { url: string; closed: boolean; readyState: number })[] = [];
  const got: string[] = [];
  let clock = 0;
  const source = createSocketSource('/api/open-artifacts.events', {
    base: 'https://site.example/a/art_1',
    now: () => clock,
    random: () => 1,
    openSocket: (url) => (sockets.push(new FakeSocket(url)), sockets.at(-1)!),
    openStream: (url) => {
      const stream = { url, closed: false, readyState: 0, onmessage: null, close: () => void (stream.closed = true) };
      streams.push(stream);
      return stream;
    },
  });
  source.onopen = () => got.push('<open>');
  source.onmessage = (event) => got.push(event.data);
  return {
    source,
    sockets,
    streams,
    got,
    /** `ms` pass. */
    pass(ms: number) {
      clock += ms;
      mock.timers.tick(ms);
    },
    /** `ms` pass in which no timer ran. */
    sleep: (ms: number) => void (clock += ms),
  };
}

describe('a site\'s events over a WebSocket', () => {
  const test = (name: string, run: () => void) =>
    it(name, () => {
      mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      try {
        run();
      } finally {
        mock.timers.reset();
      }
    });

  test('passes the messages on, without the pongs', () => {
    const w = world();
    assert.equal(w.sockets[0]!.url, 'wss://site.example/api/open-artifacts.events');
    w.sockets[0]!.onopen!();
    w.sockets[0]!.onmessage!({ data: '{"type":"folders/changed"}' });
    w.pass(25_000);
    assert.deepEqual(w.sockets[0]!.sent, ['ping']);
    w.sockets[0]!.onmessage!({ data: 'pong' });
    assert.deepEqual(w.got, ['<open>', '{"type":"folders/changed"}']);
    assert.equal(w.source.readyState, 1);
  });

  test('connects again after a drop, and says it opened so the page reads what it missed', () => {
    const w = world();
    w.sockets[0]!.onopen!();
    w.sockets[0]!.onclose!();
    assert.equal(w.source.readyState, 0);
    w.pass(1000);
    w.sockets[1]!.onopen!();
    assert.deepEqual(w.got, ['<open>', '<open>']);
    assert.equal(w.streams.length, 0);
  });

  test('two pings without an answer start a new one; so does waking up', () => {
    const w = world();
    w.sockets[0]!.onopen!();
    w.pass(75_000);
    assert.equal(w.sockets[0]!.closed, true);
    w.pass(1000);
    w.sockets[1]!.onopen!();
    w.sleep(3_600_000);
    w.pass(25_000);
    assert.equal(w.sockets[1]!.closed, true);
    assert.deepEqual(w.sockets[1]!.sent, []);
  });

  test('a hidden tab, whose timers run once a minute, keeps its socket', () => {
    const w = world();
    w.sockets[0]!.onopen!();
    for (let i = 0; i < 5; i++) {
      w.sleep(35_000);
      w.pass(25_000);
      w.sockets[0]!.onmessage!({ data: 'pong' });
    }
    assert.equal(w.sockets[0]!.closed, false);
    assert.equal(w.sockets.length, 1);
  });

  test('where no socket gets through, the stream is used after two handshakes', () => {
    const w = world();
    w.sockets[0]!.onerror!();
    w.pass(1000);
    w.pass(15_000); // the second one never answers
    assert.equal(w.sockets[1]!.closed, true);
    w.pass(2000);
    assert.deepEqual(w.streams.map((s) => s.url), ['/api/open-artifacts.events']);
    w.streams[0]!.onopen!();
    w.streams[0]!.onmessage!({ data: 'one' } as MessageEvent<string>);
    assert.deepEqual(w.got, ['<open>', 'one']);
    w.pass(600_000);
    assert.equal(w.sockets.length, 2, 'it does not keep trying while the stream works');
  });

  test('a site out of reach is tried again and again, the socket first once it is back', () => {
    const w = world();
    w.sockets[0]!.onopen!();
    w.sockets[0]!.onclose!();
    for (let i = 0; i < 40; i++) {
      w.pass(30_000);
      for (const s of w.sockets) if (!s.closed) s.onerror?.();
      for (const s of w.streams) if (!s.closed) s.onerror?.();
    }
    assert.ok(w.sockets.length > 20, `${w.sockets.length} sockets`);
    assert.ok(w.streams.length > 10, `${w.streams.length} streams`);
    while (w.sockets.at(-1)!.closed) {
      w.pass(30_000);
      if (w.sockets.at(-1)!.closed) w.streams.at(-1)!.onerror?.();
    }
    w.sockets.at(-1)!.onopen!();
    assert.equal(w.source.readyState, 1);
  });

  test('refused from the start, it gives up as an EventSource does', () => {
    const w = world();
    let errors = 0;
    w.source.onerror = () => void errors++;
    w.sockets[0]!.onerror!();
    w.pass(1000);
    w.sockets[1]!.onerror!();
    w.pass(2000);
    w.streams[0]!.readyState = 2;
    w.streams[0]!.onerror!();
    assert.equal(w.source.readyState, 2);
    assert.equal(errors, 3);
    w.pass(600_000);
    assert.equal(w.sockets.length, 2);
  });

  test('closed, it lets go of everything', () => {
    const w = world();
    w.sockets[0]!.onopen!();
    w.source.close();
    assert.equal(w.sockets[0]!.closed, true);
    const waiting = world();
    waiting.sockets[0]!.onclose!();
    waiting.source.close();
    waiting.pass(600_000);
    assert.equal(waiting.sockets.length, 1);
  });
});

describe('which pages ask for a socket', () => {
  it('those of a site whose boot says it takes one', () => {
    assert.equal(siteTakesEventSocket({}), false);
    assert.equal(siteTakesEventSocket({ __OPEN_ARTIFACTS_BOOT__: { id: 'art_1' } }), false, 'the local daemon');
    assert.equal(siteTakesEventSocket({ __OPEN_ARTIFACTS_BOOT__: { cloud: {} } }), false, 'an older site, or the Node host');
    assert.equal(siteTakesEventSocket({ __OPEN_ARTIFACTS_BOOT__: { cloud: { eventSocket: true } } }), true);
    assert.equal(siteTakesEventSocket({ __OPEN_ARTIFACTS_HOME__: { cloud: { eventSocket: true } } }), true);
  });

  it('the address says it, so pages of an older build share a stream of their own', () => {
    const url = socketUrlOf('/api/open-artifacts.events');
    assert.equal(url, '/api/open-artifacts.events?socket=1');
    assert.equal(streamUrlOf(url), '/api/open-artifacts.events');
    assert.equal(streamUrlOf('/api/open-artifacts.events'), null);
    assert.equal(streamUrlOf(socketUrlOf('/x?a=1')), '/x?a=1');
    const asked: string[] = [];
    const locks = { request: async (name: string) => void asked.push(name) };
    const env = { locks, openChannel: () => ({ onmessage: null, postMessage() {}, close() {} }), openSource: () => ({ onmessage: null, close() {} }) };
    createSharedStream(url, env).listen(() => {});
    createSharedStream('/api/open-artifacts.events', env).listen(() => {});
    assert.notEqual(asked[0], asked[1]);
  });
});
