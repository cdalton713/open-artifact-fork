/**
 * A room's hibernatable sockets (`sockets.ts`) on their own: what a `peers` broadcast writes into each socket's
 * attachment, and how big an attachment may get.
 *
 * - On a page artifact two viewers may use the same client id (the frame core keys its clients by viewer and client):
 *   a broadcast's state is kept only for the socket of the viewer it names, and none is kept when the core names no
 *   viewer and the client id is not one page's alone.
 * - An attachment stays under the platform's 16 KiB: presence is dropped when the whole would not fit; a handshake URL
 *   over {@link MAX_URL_BYTES} is refused before any socket is accepted.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ATTACHMENT_VERSION, MAX_ATTACHMENT_BYTES, MAX_URL_BYTES, RoomSockets, attachmentBytes, urlFits, type SocketAttachment } from '../src/sockets.ts';

class Ws {
  attachment: unknown;
  sent: string[] = [];
  serializeAttachment(value: unknown): void {
    if (Buffer.byteLength(JSON.stringify(value)) > 16_384) throw new Error('attachment over 16 KiB');
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
  send(text: string): void {
    this.sent.push(text);
  }
  close(): void {}
  accept(): void {}
  addEventListener(): void {}
}

const roomSockets = () => {
  const list: Ws[] = [];
  return new RoomSockets({ acceptWebSocket: (ws) => void list.push(ws as Ws), getWebSockets: () => list });
};
const frameAttachment = (client: string, viewer: string, extra: Partial<SocketAttachment> = {}): SocketAttachment => ({
  v: ATTACHMENT_VERSION,
  engine: 'frame',
  url: 'https://x.example/page/t/api/frame/events?c=' + client,
  headers: {},
  client,
  ref: { kind: 'user', id: viewer },
  role: 'editor',
  at: 0,
  viewer,
  ...extra,
});
const presenceOf = (ws: Ws) => (ws.attachment as SocketAttachment).presence;

describe('presence kept in attachments', () => {
  it('page artifacts: another viewer with the same client id cannot write its presence into my socket', () => {
    const sockets = roomSockets();
    const ada = new Ws();
    const mallory = new Ws();
    const a = sockets.accept(ada as never, frameAttachment('c-shared', 'ada'));
    sockets.accept(mallory as never, frameAttachment('c-shared', 'mallory'));
    a.hosted.sendText(JSON.stringify({ t: 'peers', peers: [
      { peer: 'c-shared', by: 'ada', presence: { cursor: 'ada-real' } },
      { peer: 'c-shared', by: 'mallory', presence: { cursor: 'forged', label: 'Ada is reading page 9' } },
    ] }));
    assert.deepEqual(presenceOf(ada), { cursor: 'ada-real' });
    assert.deepEqual(presenceOf(mallory), { cursor: 'forged', label: 'Ada is reading page 9' });
  });

  it('page artifacts: with no viewer named, a client id that two pages use keeps nothing; one page\'s alone keeps its state', () => {
    const sockets = roomSockets();
    const ada = new Ws();
    const mallory = new Ws();
    const bob = new Ws();
    const a = sockets.accept(ada as never, frameAttachment('c-shared', 'ada'));
    sockets.accept(mallory as never, frameAttachment('c-shared', 'mallory'));
    sockets.accept(bob as never, frameAttachment('c-bob', 'bob'));
    a.hosted.sendText(JSON.stringify({ t: 'peers', peers: [
      { peer: 'c-shared', by: null, presence: { cursor: 1 } },
      { peer: 'c-shared', by: null, presence: { cursor: 2 } },
      { peer: 'c-bob', by: null, presence: { cursor: 3 } },
    ] }));
    assert.equal(presenceOf(ada), undefined);
    assert.equal(presenceOf(mallory), undefined);
    assert.deepEqual(presenceOf(bob), { cursor: 3 });
  });

  it('presence that would take an attachment past the platform\'s limit is dropped; the rest is kept', () => {
    const sockets = roomSockets();
    const ws = new Ws();
    // A long (allowed) URL, long headers and a long client id: 7.9 KiB of presence (under its own 8 KiB cap) fits
    // alone, not with them.
    const client = 'c'.repeat(2500);
    const url = `https://x.example/page/${'t'.repeat(MAX_URL_BYTES - 60)}/api/frame/events?c=1`;
    assert.ok(urlFits(url));
    const headers = { host: 'h'.repeat(500), origin: 'o'.repeat(500), 'sec-fetch-site': 's'.repeat(500), 'user-agent': 'u'.repeat(500) };
    const socket = sockets.accept(ws as never, frameAttachment(client, 'ada', { url, headers }));
    const big = { note: 'n'.repeat(7900) };
    const small = { note: 'here' };
    socket.hosted.sendText(JSON.stringify({ t: 'peers', peers: [{ peer: client, by: 'ada', presence: small }] }));
    assert.deepEqual(presenceOf(ws), small);
    socket.hosted.sendText(JSON.stringify({ t: 'peers', peers: [{ peer: client, by: 'ada', presence: big }] }));
    const kept = ws.attachment as SocketAttachment;
    assert.equal(kept.presence, undefined, 'presence that does not fit is dropped, not left stale');
    assert.equal(kept.url, url);
    assert.ok(attachmentBytes(kept) <= MAX_ATTACHMENT_BYTES);
  });

  it('a handshake URL over 4 KiB does not fit an attachment', () => {
    assert.equal(MAX_URL_BYTES, 4096);
    assert.equal(urlFits(`https://x.example/${'a'.repeat(4000)}`), true);
    assert.equal(urlFits(`https://x.example/${'a'.repeat(4100)}`), false);
  });
});
