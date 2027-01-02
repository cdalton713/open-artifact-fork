/**
 * The inner shell of a guest of the local network (client/shell.ts): there is no outer Shell around it, so it loads
 * itself again when the guest's access went or changed, and only then.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { innerShell, json, turns, type Any, type Route } from './inner-shell-vm.ts';

/** A guest's shell, its session answered by `next` once it is up, and its stream cut and connected again by hand. */
async function guestShell(next: (first: Any) => Response) {
  const first: Any = {
    id: 'art_x', title: 'Notes', key: null, ver: 'v1', contract: '0.2.92', contentOrigin: 'http://art-x.frame.localhost:4100', shellOrigin: 'http://127.0.0.1:4100', brokerGen: 3, grants: ['db', 'comments'], stubs: {}, configs: {}, capabilities: {}, flags: {},
    readyTimeoutS: 60, me: { id: 'guest-1', name: '', avatarUrl: null, color: '#000' }, comments: { available: true, count: 0 }, agent: { available: false, name: null }, guest: true,
  };
  const routes: Record<string, Route> = { session: () => json(first) };
  const due: (() => void)[] = [];
  const shell = await innerShell(routes, { timers: { setTimeout: (fn, ms) => (ms === 500 || ms === 1000 ? due.push(fn) : 0), clearTimeout: () => undefined } });
  routes.session = () => next(first);
  const hello = async () => {
    shell.streams.at(-1).onopen();
    shell.streams.at(-1).onmessage({ data: JSON.stringify({ t: 'hello', ver: 'v1', brokerGen: 3, peers: [], count: 0 }) });
    await turns();
  };
  const cut = async () => {
    shell.streams.at(-1).onclose();
    await turns();
    for (const run of due.splice(0)) run();
    await turns();
  };
  return { shell, hello, cut };
}

it('loads itself again when the server says the page is no longer shared with them', async () => {
  const { shell, hello, cut } = await guestShell(() => json({ error: { code: 'not_granted', message: 'No.' } }, 403));
  await hello();
  await cut();
  assert.equal(shell.reloads(), 1);
  assert.equal(shell.sockets.length, 1, 'and does not connect again');
});

it('loads itself again when their role is another', async () => {
  let grants = ['db', 'comments'];
  const { shell, hello, cut } = await guestShell((first) => json({ ...first, grants }));
  await hello();
  await cut();
  await hello();
  assert.equal(shell.reloads(), 0, 'a stream that was only cut changes nothing');
  grants = ['db'];
  await cut();
  await hello();
  assert.equal(shell.reloads(), 1);
});

it('keeps connecting while the server is away, or has not opened the page yet', async () => {
  let answer = (): Response => {
    throw new TypeError('fetch failed');
  };
  const { shell, hello, cut } = await guestShell(() => answer());
  await hello();
  await cut();
  answer = () => json({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  await cut();
  assert.equal(shell.reloads(), 0);
  assert.equal(shell.sockets.length, 3);
});
