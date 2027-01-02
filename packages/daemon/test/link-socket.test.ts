/**
 * A site's `link.events` over a WebSocket (`link-socket.ts`, `LinkClient.events`): used where the site says it takes
 * one, with the token in the handshake; the stream where it does not, or where the handshake does not get through. A
 * socket that stopped answering, or a computer that slept, ends it so the daemon connects again.
 */
import './helpers.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { LinkClient, RemotesFile, linkDevice, parseLinkEvent, pollDeviceToken, tokenFields, type SseMessage } from '../src/remote.ts';
import { openLinkSocket, type HeaderWebSocket } from '../src/link-socket.ts';
import { FakeHost } from './fake-host.ts';

const remotes = new RemotesFile();
let host: FakeHost;

before(async () => {
  host = await new FakeHost().start();
});
after(() => host.close());

async function signIn(name: string): Promise<LinkClient> {
  const start = await linkDevice(host.url, { client: { name: 'test' } });
  host.devices.get(start.device_code)!.state = 'approved';
  const token = await pollDeviceToken(host.url, start, { sleep: async () => undefined });
  remotes.set(name, { host: host.url, lastEventId: null, addedAt: new Date().toISOString(), ...tokenFields(token) });
  return new LinkClient({ name, remotes });
}

async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Not within ${ms} ms: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** The ids of the events of a connection, as they come. */
function follow(events: AsyncIterable<SseMessage>): { ids: string[]; ended: Promise<void> } {
  const ids: string[] = [];
  const ended = (async () => {
    for await (const message of events) ids.push(parseLinkEvent(message)!.id);
  })();
  return { ids, ended };
}

test('a site that takes a socket sends the events over it, after the last one handled', async () => {
  host.eventSocket = true;
  const client = await signIn('socket');
  const one = host.emit({ type: 'artifact', artifact: 'art-a', title: 'One' });
  const two = host.emit({ type: 'artifact', artifact: 'art-a', title: 'Two — ✓' });
  const abort = new AbortController();
  const got = follow(await client.events(one.id, abort.signal));
  await until(() => got.ids.length === 1, 'what was waiting');
  const three = host.emit({ type: 'artifact', artifact: 'art-a', title: 'Three' });
  await until(() => got.ids.length === 2, 'what came since');
  assert.deepEqual(got.ids, [two.id, three.id]);
  assert.equal(host.streamCount, 0);
  assert.equal(host.socketCount, 1);
  abort.abort();
  await got.ended;
  await until(() => host.socketCount === 0, 'the host to hear it left');
});

test('the host ending the socket ends the events', async () => {
  host.eventSocket = true;
  const client = await signIn('dropped');
  const got = follow(await client.events(null, new AbortController().signal));
  host.dropStreams();
  await got.ended;
});

test('a handshake that does not get through is tried once more, then the stream is used', async () => {
  host.eventSocket = true;
  const client = await signIn('proxied');
  host.failSockets = 2;
  const before = host.handshakes;
  const abort = new AbortController();
  const got = follow(await client.events(null, abort.signal));
  await until(() => host.streamCount === 1, 'the stream');
  assert.equal(host.handshakes - before, 2);
  assert.equal(host.socketCount, 0);
  abort.abort();
  await got.ended.catch(() => undefined);
});

test('a site that does not say so is never asked for a socket', async () => {
  host.eventSocket = false;
  const client = await signIn('older');
  const before = host.handshakes;
  const abort = new AbortController();
  const got = follow(await client.events(null, abort.signal));
  await until(() => host.streamCount === 1, 'the stream');
  assert.equal(host.handshakes, before);
  abort.abort();
  await got.ended.catch(() => undefined);
});

test('a site that redirects the handshake does not take the token elsewhere', async () => {
  const seen: Array<string | undefined> = [];
  const elsewhere = createServer((_req, res) => void res.end()).on('upgrade', (req, socket) => {
    seen.push(req.headers.authorization);
    socket.destroy();
  });
  await new Promise<void>((done) => elsewhere.listen(0, '127.0.0.1', done));
  const target = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/`;
  const mover = createServer((_req, res) => void res.end()).on('upgrade', (_req, socket) => {
    socket.end(`HTTP/1.1 307 Temporary Redirect\r\nLocation: ${target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  });
  await new Promise<void>((done) => mover.listen(0, '127.0.0.1', done));
  const url = new URL(`http://127.0.0.1:${(mover.address() as AddressInfo).port}/api/open-artifacts.link.events`);
  assert.equal(await openLinkSocket(url, 'secret', { signal: new AbortController().signal, WebSocket: WebSocket as unknown as HeaderWebSocket }), null);
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(seen, []);
  mover.close();
  elsewhere.close();
});

/** A socket the test plays the other side of. */
class PlayedSocket {
  static last: PlayedSocket;
  readonly url: string;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(url: string) {
    this.url = url;
    PlayedSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(text: string): void {
    this.sent.push(text);
  }
  close(): void {
    this.closed = true;
  }
}

test('it pings; two that go unanswered end it without waiting for the network to say so', async () => {
  const messages = await openLinkSocket(new URL('https://site.example/x?after=3'), 't', { signal: new AbortController().signal, WebSocket: PlayedSocket as unknown as HeaderWebSocket, pingMs: 40 });
  const socket = PlayedSocket.last;
  assert.equal(socket.url, 'wss://site.example/x?after=3');
  const got: string[] = [];
  const ended = (async () => {
    for await (const text of messages!) got.push(text);
  })();
  await until(() => socket.sent.length === 1, 'a ping');
  socket.onmessage!({ data: 'pong' });
  socket.onmessage!({ data: '{"id":"1"}' });
  await until(() => got.length === 1, 'the event, without the pong');
  assert.equal(socket.closed, false);
  await ended;
  assert.equal(socket.closed, true);
  assert.ok(socket.sent.length >= 3 && socket.sent.every((text) => text === 'ping'));
});

test('a computer that slept drops the socket at once and connects again', async () => {
  let ahead = 0;
  const messages = await openLinkSocket(new URL('http://site.example/x'), 't', { signal: new AbortController().signal, WebSocket: PlayedSocket as unknown as HeaderWebSocket, pingMs: 40, now: () => Date.now() + ahead });
  const socket = PlayedSocket.last;
  ahead = 3_600_000;
  for await (const _ of messages!) assert.fail('nothing was sent');
  assert.equal(socket.closed, true);
  assert.deepEqual(socket.sent, [], 'no ping into a connection that is long gone');
});
