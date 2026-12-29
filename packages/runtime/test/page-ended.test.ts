/**
 * A site signs a page's address for some hours. Once it ended the event stream is refused for good, though the session
 * still answers for the same viewer: the provider says so once and stops, instead of asking the site forever.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { API } from '../src/http-api.ts';
import { createLocalProvider, type AccessChange, type PageLook } from '../src/local-provider.ts';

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

test('a server that no longer has the page open is told of each time, and the stream goes on trying', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const answer = globalThis.fetch;
  try {
    const changes: AccessChange[] = [];
    let notOpen = 0;
    const artifact = await createLocalProvider({ onAccessChange: (change) => changes.push(change), onNotOpen: () => void (notOpen += 1) }).get('artifact');
    artifact!.onChange(() => undefined);
    FakeSocket.all[0]!.onopen?.();
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 'not_found', message: 'This page is not open.' }), { status: 404, headers: { 'content-type': 'application/json' } });
    FakeSocket.all[0]!.close();
    await turns();
    assert.deepEqual([notOpen, changes], [1, []]);
    mock.timers.tick(2000);
    assert.equal(FakeSocket.all.length, 2, 'it connects again');
    FakeSocket.all[1]!.close();
    await turns();
    assert.deepEqual([notOpen, changes], [2, []]);

    // A server that is down, or fails, has not said so.
    globalThis.fetch = async () => { throw new TypeError('down'); };
    mock.timers.tick(2000);
    FakeSocket.all[2]!.close();
    await turns();
    globalThis.fetch = async () => new Response('Bad gateway', { status: 502 });
    mock.timers.tick(2000);
    FakeSocket.all[3]!.close();
    await turns();
    assert.deepEqual([notOpen, changes], [2, []]);
  } finally {
    globalThis.fetch = answer;
    mock.timers.reset();
  }
});

/** Calls the page's store on a server that says `answers` in turn (the last one repeats); `look` is what asking for the page comes to. */
async function store(answers: (() => Response)[], look: () => void | Promise<PageLook>): Promise<{ sent: string[]; write: () => Promise<unknown> }> {
  const sent: string[] = [];
  globalThis.fetch = async () => json(200, { artifact: { id: 'x', title: 'X' }, viewer: { id: 'u1', name: 'Ada', role: 'editor' }, stores: { db: true } })();
  const db = await createLocalProvider({ onNotOpen: look }).get('db');
  globalThis.fetch = async (_input, init) => {
    sent.push(String(init?.body));
    return (answers.length > 1 ? answers.shift()! : answers[0]!)();
  };
  return { sent, write: async () => db!.write([{ op: 'set', path: 'notes/a', data: { text: 'kept' } }]) };
}
const json = (status: number, body: unknown) => (): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notOpenYet = json(404, { code: 'not_found', message: 'This page is not open.', reason: 'not_open' });

test('a call that came before the page was open again waits for it and is sent once more', async () => {
  const answer = globalThis.fetch;
  try {
    let open!: (look: PageLook) => void;
    const opened = new Promise<PageLook>((resolve) => (open = resolve));
    const { sent, write } = await store([notOpenYet, json(200, {})], () => opened);
    const written = write();
    await turns();
    assert.equal(sent.length, 1, 'nothing is sent while the page is looked for');
    open('open');
    await written;
    assert.equal(sent.length, 2);
    assert.equal(sent[1], sent[0], 'the same call');
  } finally {
    globalThis.fetch = answer;
  }
});

test('a page not open yet counts as a server that is away; one that is gone, or a 404 of the call itself, does not', async () => {
  const answer = globalThis.fetch;
  try {
    const codeOf = async (first: () => Response, look: () => void | Promise<PageLook>): Promise<[unknown, number]> => {
      const { sent, write } = await store([first], look);
      const code = await write().then(() => 'written', (error: { code?: unknown }) => error.code);
      return [code, sent.length];
    };
    assert.deepEqual(await codeOf(notOpenYet, async () => 'later' as const), ['unavailable', 1]);
    assert.deepEqual(await codeOf(notOpenYet, async () => 'open' as const), ['unavailable', 2], 'once more, not forever');
    assert.deepEqual(await codeOf(notOpenYet, async () => 'gone' as const), ['not_found', 1]);
    assert.deepEqual(await codeOf(notOpenYet, () => undefined), ['not_found', 1]);
    let looked = 0;
    assert.deepEqual(await codeOf(json(404, { code: 'not_found', message: 'No such document.' }), async () => ((looked += 1), 'open' as const)), ['not_found', 1]);
    assert.equal(looked, 0, 'nobody looks for the page over a call that found nothing');
  } finally {
    globalThis.fetch = answer;
  }
});
