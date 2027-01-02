/** The key a page gives a comment reaches the host, on a new thread and on a reply. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';

const bodies = new Map<string, unknown>();
const realFetch = globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

before(() => {
  Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1:9/a/b/index.html' }, configurable: true });
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const route = new URL(String(input)).pathname.replace('/a/b/', '');
    if (typeof init?.body === 'string') bodies.set(route, JSON.parse(init.body));
    const body = route === API.session ? { artifact: { id: 'x', title: 'X', type: 'docs' }, viewer: { id: 'v', name: 'V', role: 'owner' }, agent: {}, stores: { comments: true } } : { thread: { id: 't1' } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});

after(() => {
  globalThis.fetch = realFetch;
  if (realLocation) Object.defineProperty(globalThis, 'location', realLocation);
  else delete (globalThis as { location?: unknown }).location;
});

test('the key of a comment goes with it', async () => {
  const comments = (await createLocalProvider().get('comments'))!;
  await comments.create({ anchor: '{}', label: 'Intro', text: 'Look', key: 'k1' });
  assert.deepEqual(bodies.get(API.commentsCreate), { input: { anchor: '{}', label: 'Intro', text: 'Look', key: 'k1' } });
  await comments.reply('t1', 'Yes', { to: ['Bo'], key: 'k2' });
  assert.deepEqual(bodies.get(API.commentsReply), { threadId: 't1', text: 'Yes', to: ['Bo'], key: 'k2' });
  await comments.reply('t1', 'No');
  assert.deepEqual(bodies.get(API.commentsReply), { threadId: 't1', text: 'No' });
});
