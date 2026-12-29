import assert from 'node:assert/strict';
import test from 'node:test';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';

test('a board can send its last position as the page leaves and resumes ordinary requests when it comes back', async (t) => {
  const page = new EventTarget();
  const original = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries({ window: page, location: { href: 'http://example.test/' } })) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original[name]) Object.defineProperty(globalThis, name, original[name]);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const heard: string[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, init?: RequestInit) => {
    const [type, ...parts] = new URL(address).pathname.slice(1).split('/');
    const route = parts.join('/');
    if (init?.keepalive) heard.push(`${type}/${route}`);
    if (route === API.session) return Response.json({ artifact: { type }, viewer: { role: 'owner' } });
    return Response.json({ ok: true });
  });
  const board = createLocalProvider({ base: '/whiteboard/' });
  const deck = createLocalProvider({ base: '/slides/' });
  await Promise.all([board.get('user'), deck.get('user')]);
  const onBoard = await board.get('room');
  const onSlide = await deck.get('room');
  const agent = await board.get('agent');
  assert.ok(onBoard && onSlide && agent);
  const send = async (): Promise<void> => {
    await onBoard.presence({ point: null });
    await onBoard.emit('motion', { visible: false });
    await onSlide.presence({ point: null });
    await onSlide.emit('motion', { visible: false });
    await agent.status();
  };
  await send();
  assert.deepEqual(heard, []);
  page.dispatchEvent(new Event('pagehide'));
  await send();
  const last = [`whiteboard/${API.presence}`, `whiteboard/${API.roomEmit}`];
  assert.deepEqual(heard, last);
  page.dispatchEvent(new Event('pageshow'));
  await send();
  assert.deepEqual(heard, last);
});

test('room subscribers see both live stream types, including a connection made before subscribing', async (t) => {
  const restore = Object.getOwnPropertyDescriptors(globalThis);
  const use = (key: string, value: unknown): void => {
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (restore[key]) Object.defineProperty(globalThis, key, restore[key]);
      else Reflect.deleteProperty(globalThis, key);
    });
  };
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    constructor() { super(); streams.push(this); }
    onopen?: () => void;
    onclose?: () => void;
    onerror?: () => void;
    readyState = 0;
    static CLOSED = 2;
  }
  use('window', new EventTarget());
  use('location', { href: 'http://example.test/' });
  use('WebSocket', Stream);
  use('EventSource', Stream);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ artifact: { type: 'whiteboard' }, viewer: { role: 'owner' } }));
  const room = await createLocalProvider({ base: '/whiteboard/' }).get('room');
  assert.ok(room?.onConnection);
  const states: boolean[] = [];
  const stop = room.onConnection(state => states.push(state));
  streams[0]!.onclose!();
  const source = streams[1]!;
  source.onopen!();
  const later: boolean[] = [];
  room.onConnection(value => later.push(value));
  source.onerror!();
  stop();
  source.onopen!();
  assert.deepEqual(states, [false, true, false]);
  assert.deepEqual(later, [true, false, true]);
  const direct = await createLocalProvider({ base: '/whiteboard/' }).get('room');
  assert.ok(direct?.onConnection);
  direct.onConnection(value => later.push(value));
  streams[2]!.onopen!();
  assert.deepEqual(later.slice(-2), [false, true]);
});
