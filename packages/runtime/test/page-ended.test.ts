/**
 * A site signs a page's address for some hours. Once it ended the event stream is refused for good, though the session
 * still answers for the same viewer: the provider says so once and stops, instead of asking the site forever.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { API } from '../src/http-api.ts';
import { createLocalProvider, type AccessChange } from '../src/local-provider.ts';

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  close(): void {
    this.onclose?.();
  }
}

const real = { fetch: globalThis.fetch, socket: (globalThis as { WebSocket?: unknown }).WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, 'location') };
let ended = false;
let asked = 0;

before(() => {
  Object.defineProperty(globalThis, 'location', { value: { href: 'https://art-x.site.example/docs/token/' }, configurable: true });
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  globalThis.fetch = async (input: string | URL | Request) => {
    assert.ok(String(input).endsWith(API.session), String(input));
    asked += 1;
    return new Response(JSON.stringify({ artifact: { id: 'x', title: 'X' }, viewer: { id: 'u1', name: 'Ada', role: 'editor' }, ...(ended ? { ended: true } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});
beforeEach(() => {
  FakeSocket.all = [];
  ended = false;
  asked = 0;
});
after(() => {
  globalThis.fetch = real.fetch;
  (globalThis as { WebSocket?: unknown }).WebSocket = real.socket;
  if (real.location) Object.defineProperty(globalThis, 'location', real.location);
  else delete (globalThis as { location?: unknown }).location;
});

const turns = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('a stream cut after the address ended is said once and not asked for again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const changes: AccessChange[] = [];
    const artifact = await createLocalProvider({ onAccessChange: (change) => changes.push(change) }).get('artifact');
    artifact!.onChange(() => undefined);
    FakeSocket.all[0]!.onopen?.();

    // Cut while the address holds: it connects again, as before.
    FakeSocket.all[0]!.close();
    await turns();
    mock.timers.tick(2000);
    assert.equal(FakeSocket.all.length, 2);
    FakeSocket.all[1]!.onopen?.();
    assert.deepEqual(changes, []);

    ended = true;
    FakeSocket.all[1]!.close();
    await turns();
    assert.deepEqual(changes, ['ended']);
    const requests = asked;
    for (let i = 0; i < 20; i++) {
      mock.timers.tick(2000);
      await turns();
    }
    assert.equal(FakeSocket.all.length, 2, 'no more connections');
    assert.equal(asked, requests, 'no more requests');
    // Another listener does not open one either.
    artifact!.onChange(() => undefined);
    assert.equal(FakeSocket.all.length, 2);
    assert.deepEqual(changes, ['ended']);
  } finally {
    mock.timers.reset();
  }
});
