/** A viewer's page whose session ran out: its reads are refused, and the page opens again instead of failing for good. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';
import { createRefusedReads } from '../src/refused-reads.ts';

function tab(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

describe('refused reads', () => {
  const refuse = (reads: ReturnType<typeof createRefusedReads>, times: number): boolean[] => Array.from({ length: times }, () => reads.refused(false));

  it('asks at the eighth in a row, and at the first after the person acted', () => {
    const reads = createRefusedReads({ storage: tab, now: () => 0 });
    assert.deepEqual(refuse(reads, 7), Array(7).fill(false));
    reads.answered();
    assert.deepEqual(refuse(reads, 8), [...Array(7).fill(false), true]);
    assert.equal(createRefusedReads({ storage: tab, now: () => 0 }).refused(true), true);
  });

  it('waits two minutes by itself and half a minute after the person acted, over page loads', () => {
    const kept = tab();
    let time = 1_000_000;
    const load = () => createRefusedReads({ storage: () => kept, now: () => time });
    assert.equal(refuse(load(), 8).at(-1), true);
    time += 29_999;
    assert.equal(load().refused(true), false);
    assert.equal(refuse(load(), 8).at(-1), false);
    time += 1;
    assert.equal(load().refused(true), true);
    time += 119_999;
    assert.equal(refuse(load(), 20).includes(true), false);
    time += 1;
    assert.equal(refuse(load(), 8).at(-1), true);
    // A clock set back does not hold it up.
    time -= 500_000;
    assert.equal(load().refused(true), true);
  });

  it('does nothing by itself where the tab keeps nothing', () => {
    const reads = createRefusedReads({ storage: () => { throw new Error('denied'); }, now: () => 0 });
    assert.equal(refuse(reads, 20).includes(true), false);
    assert.equal(reads.refused(true), true);
  });
});

describe('the page that reads', () => {
  const names = ['location', 'window', 'navigator', 'sessionStorage', 'fetch'] as const;
  const real = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const define = (name: (typeof names)[number], value: unknown): void => void Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  let role = 'viewer';
  let signedIn = true;
  let asked = 0;

  before(() => {
    define('location', { href: 'http://127.0.0.1:9/a/b/index.html' });
    define('fetch', async (input: string | URL | Request) => {
      const route = new URL(String(input)).pathname.replace('/a/b/', '');
      const reply = (body: unknown, status: number): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (route !== API.session) return reply({ code: 'not_writer', message: 'Refused' }, 403);
      asked++;
      return signedIn ? reply({ artifact: { id: 'x', title: 'X' }, viewer: { id: 'v', role } }, 200) : reply({}, 401);
    });
  });
  beforeEach(() => {
    role = 'viewer';
    asked = 0;
    const page = {};
    define('window', Object.assign(page, { parent: page }));
    define('navigator', { userActivation: { isActive: false } });
    define('sessionStorage', tab());
  });
  after(() => {
    for (const [name, was] of real) {
      if (was) Object.defineProperty(globalThis, name, was);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  /** Opens the page, lets its session end unless `stays`, and reads `times` times. Answers how often the page was opened again. */
  async function readAfterwards(times: number, stays = false): Promise<number> {
    let reopened = 0;
    signedIn = true;
    const artifact = (await createLocalProvider({ onAccessChange: () => reopened++ }).get('artifact'))!;
    signedIn = stays;
    for (let i = 0; i < times; i++) await assert.rejects(i % 2 ? artifact.list() : artifact.readText('project/a.html'), { code: 'not_writer' });
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    return reopened;
  }

  it('opens again once its session is over', async () => {
    assert.equal(await readAfterwards(7), 0);
    assert.equal(await readAfterwards(30), 1);
    // The next load, moments later.
    assert.equal(await readAfterwards(30), 0);
  });

  it('opens again at the first refusal after Try again', async () => {
    define('navigator', { userActivation: { isActive: true } });
    assert.equal(await readAfterwards(1), 1);
  });

  it('stays where only the file is refused, and asks once', async () => {
    assert.equal(await readAfterwards(30, true), 0);
    assert.equal(asked, 2);
  });

  it('stays for someone who can write, and inside another page', async () => {
    role = 'editor';
    assert.equal(await readAfterwards(30), 0);
    role = 'viewer';
    define('window', { parent: {} });
    assert.equal(await readAfterwards(30), 0);
  });
});
