/**
 * A page left open on another device, over HTTPS, once its sign-in ended: it says so, and goes on after the person signed
 * in again in another tab (issue #238). `e2e/owner-access.test.mjs` does it in Chrome.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { daemonApi } from '../src/home/library/page.ts';
import type { EventSourceLike } from '../src/lib/api.ts';
import { stillSignedIn } from '../src/lib/signed-in.ts';
import { checkSignedIn } from '../src/shell/signed-out.ts';
import { useShell } from '../src/shell/store.ts';

const answering = (status: number): typeof fetch => async () => new Response(status === 200 ? '{}' : 'Sign in to Open Artifacts.', { status });

describe('whether this browser is still signed in', () => {
  it('asks the library over HTTPS, and says so only when it knows', async () => {
    const asked: string[] = [];
    const fetcher: typeof fetch = async (input) => (asked.push(String(input)), new Response('{}'));
    assert.equal(await stillSignedIn(fetcher, 'https:'), true);
    assert.deepEqual(asked, ['/api/open-artifacts.access.status']);
    assert.equal(await stillSignedIn(answering(401), 'https:'), false);
    // A proxy's error page, no connection, and the library's own computer, where nobody signs in.
    assert.equal(await stillSignedIn(answering(502), 'https:'), null);
    assert.equal(await stillSignedIn(() => Promise.reject(new TypeError('Failed to fetch')), 'https:'), null);
    assert.equal(await stillSignedIn(answering(401), 'http:'), null);
  });
});

describe('an artifact left open', () => {
  const boot = { id: 'art_1', url: 'open-artifacts://artifact/art_1', title: 'Doc', type: 'docs', page: 'https://library.test:4841/docs/a/', problem: null, empty: false } as unknown as ShellBoot;
  const initial = useShell.getState();
  let status = 200;
  let back = 0;
  const check = () => checkSignedIn(() => (back += 1), () => stillSignedIn(answering(status), 'https:'));
  beforeEach(() => {
    status = 200;
    back = 0;
    useShell.getState().setBoot(boot);
  });
  afterEach(() => useShell.setState(initial, true));

  it('says that it is signed out, and opens its page again once it is signed in', async () => {
    await check();
    assert.deepEqual([useShell.getState().signedOut, back], [false, 0], 'nothing to do while it is signed in');
    status = 401;
    await check();
    assert.equal(useShell.getState().signedOut, true);
    status = 502;
    await check();
    assert.equal(useShell.getState().signedOut, true, 'an answer that says nothing changes nothing');
    status = 200;
    await check();
    assert.deepEqual([useShell.getState().signedOut, back], [false, 1], 'its address is asked for, which opens the editor’s port again');
    await check();
    assert.equal(back, 1, 'once');
  });

  it("a site's page does not ask", async () => {
    useShell.getState().setBoot({ ...boot, cloud: {} } as unknown as ShellBoot);
    status = 401;
    await check();
    assert.equal(useShell.getState().signedOut, false);
  });
});

describe('the library page left open', () => {
  it('hears that its stream was refused, and reads no list for it', () => {
    const sources: Array<{ onerror?: (() => void) | null; onmessage: unknown; readyState: number; close(): void }> = [];
    class Refused {
      onmessage = null;
      onerror: (() => void) | null = null;
      readyState = 0;
      constructor() {
        sources.push(this);
      }
      close(): void {}
    }
    let refused = 0;
    const events: unknown[] = [];
    const stop = daemonApi(undefined, undefined, { EventSource: Refused as unknown as EventSourceLike, onRefused: () => (refused += 1) }).events((event) => events.push(event), () => {});
    sources[0]!.readyState = 2;
    sources[0]!.onerror!();
    assert.deepEqual([refused, events], [1, []]);
    stop!();
  });
});
