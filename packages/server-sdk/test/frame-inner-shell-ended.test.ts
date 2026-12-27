/**
 * The inner shell's event stream (client/shell.ts) once a site's page address ended: it is not asked for again, and the
 * outer Shell is told, which offers to load the page again. While the server is only away it goes on trying.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { innerShell, json, turns, type Any, type Route } from './inner-shell-vm.ts';

/** The shell with timers a test runs by hand, and its session as `next` answers it after the first time. */
async function shellWith(next: () => Response) {
  const due: (() => void)[] = [];
  const first: Any = {
    id: 'art_x', title: 'Notes', key: null, ver: 'v1', contract: '0.2.92', contentOrigin: 'http://art-x.frame.localhost:4100', shellOrigin: 'http://127.0.0.1:4100', brokerGen: 3, grants: [], stubs: {}, configs: {}, capabilities: {}, flags: {},
    readyTimeoutS: 60, me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' }, comments: { available: false, count: 0 }, agent: { available: false, name: null },
  };
  const routes: Record<string, Route> = { session: () => json(first) };
  // Only the reconnects are kept: they wait at most ten seconds, by steps that double from half a second.
  const waits = [500, 1000, 2000, 4000, 8000, 10_000];
  const shell = await innerShell(routes, {
    outer: true,
    timers: { setTimeout: (fn, ms) => (waits.includes(ms ?? 0) ? due.push(fn) : 0), clearTimeout: () => undefined },
  });
  due.length = 0;
  routes.session = next;
  const session = () => shell.fetched.filter((f) => f.url.endsWith('/api/frame/session')).length;
  /** The newest stream is cut, and what waits then is run. */
  const cut = async () => {
    shell.streams.at(-1).onclose();
    await turns();
    for (const run of due.splice(0)) run();
    await turns();
  };
  return { shell, first, cut, session, said: () => shell.toOuter.filter((m) => m.openArtifacts === 'page_ended').length };
}

it('stops when the session says that the address ended, and tells the outer Shell once', async () => {
  let ended = false;
  const { shell, first, cut, session, said } = await shellWith(() => json({ ...first, ...(ended ? { ended: true } : {}) }));
  shell.streams[0].onopen();
  await cut();
  assert.equal(shell.sockets.length, 2, 'an address that holds is connected again');
  assert.equal(said(), 0);
  ended = true;
  await cut();
  assert.deepEqual([shell.sockets.length, said()], [2, 1]);
  const asked = session();
  await turns(20);
  assert.deepEqual([shell.sockets.length, session()], [2, asked], 'nothing more is asked');
});

it('stops when the server keeps refusing the page, not after one refusal', async () => {
  let refuse = true;
  const { shell, first, cut, said } = await shellWith(() => (refuse ? json({ error: { code: 'not_granted', message: 'No.' } }, 403) : json(first)));
  for (let i = 0; i < 3; i++) await cut();
  assert.deepEqual([shell.sockets.length, said()], [4, 0]);
  // It answers again in between (a server that had only started): counted anew.
  refuse = false;
  await cut();
  refuse = true;
  for (let i = 0; i < 4; i++) await cut();
  assert.deepEqual([shell.sockets.length, said()], [9, 0]);
  await cut();
  assert.deepEqual([shell.sockets.length, said()], [9, 1]);
});

it('goes on while the server is away', async () => {
  const { shell, cut, said } = await shellWith(() => {
    throw new TypeError('fetch failed');
  });
  for (let i = 0; i < 12; i++) await cut();
  assert.deepEqual([shell.sockets.length, said()], [13, 0]);
});
