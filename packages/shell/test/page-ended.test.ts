/**
 * The page's address ended (a site's, open for hours): the broker tells the Shell, which shows a line with Reload,
 * instead of loading the page again under what the person is doing. Losing access still loads it again at once.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import type { CapToPage } from '@openartifactsai/protocol';
import { resetBroker, setPageEndedListener, want } from '../src/shell/broker.ts';

const PAGE = 'https://art-x.site.example';
const real = { fetch: globalThis.fetch, socket: (globalThis as { WebSocket?: unknown }).WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, 'location') };
let sockets: FakeSocket[] = [];
let answer: () => Response;
let reloads = 0;
let told = 0;

class FakeSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    sockets.push(this);
  }
  close(): void {
    this.onclose?.();
  }
}

const session = (more: Record<string, unknown> = {}): Response =>
  new Response(JSON.stringify({ artifact: { id: 'x', title: 'X' }, viewer: { id: 'u1', name: 'Ada', role: 'editor' }, ...more }), { status: 200, headers: { 'content-type': 'application/json' } });
const turns = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

before(() => {
  Object.defineProperty(globalThis, 'location', { value: { href: 'https://site.example/a/x', protocol: 'https:', hostname: 'site.example', port: '', reload: () => void (reloads += 1) }, configurable: true });
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  globalThis.fetch = async () => answer();
});
beforeEach(() => {
  resetBroker();
  sockets = [];
  reloads = 0;
  told = 0;
  answer = () => session();
});
afterEach(() => setPageEndedListener(null));
after(() => {
  resetBroker();
  globalThis.fetch = real.fetch;
  (globalThis as { WebSocket?: unknown }).WebSocket = real.socket;
  if (real.location) Object.defineProperty(globalThis, 'location', real.location);
  else delete (globalThis as { location?: unknown }).location;
});

/** The page asks for its artifact, its stream opens, and is cut once the site answers `then`. */
async function cut(then: () => Response): Promise<void> {
  const grants: CapToPage[] = [];
  await want({ openArtifacts: 'cap_want', cap: 'artifact', protocol: 1, base: `${PAGE}/docs/token/` }, PAGE, (message) => void grants.push(message));
  assert.equal((grants.at(-1) as { ok?: boolean }).ok, true, JSON.stringify(grants));
  assert.equal(sockets.length, 1);
  sockets[0]!.onopen?.();
  answer = then;
  sockets[0]!.close();
  await turns();
}

test('the end of the address is told, and nothing is loaded again by itself', async () => {
  setPageEndedListener(() => void (told += 1));
  await cut(() => session({ ended: true }));
  assert.deepEqual([told, reloads, sockets.length], [1, 0, 1]);
});

test('lost access still loads the page again at once', async () => {
  setPageEndedListener(() => void (told += 1));
  await cut(() => new Response('{}', { status: 403 }));
  assert.deepEqual([told, reloads], [0, 1]);
});

test('with nothing to show it on, the page is loaded again', async () => {
  await cut(() => session({ ended: true }));
  assert.equal(reloads, 1);
});
