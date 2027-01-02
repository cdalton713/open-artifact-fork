/**
 * A doc that is too large for one request to its site: it goes there in several, whole after each, and ends the same as one
 * that fits. The site is one with as little memory as a Cloudflare object has (`FakeHost.limits`), or one from before such
 * sites said so.
 */

import './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { STORE_ACTIONS } from '@openartifactsai/protocol';
import { runStoreAction } from '../../type-server/src/store-sync.ts';
import { FakeHost } from './fake-host.ts';
import { Computer, type ComputerOptions, stopAtEveryStep } from './replica-rig.ts';
import { addTab, inDoc, PERSON, publishDoc, renameDoc, reword, sameStore, tabsOf, wordsOf, writeTab } from './store-kit.ts';

let host: FakeHost;
let pc: Computer;
const LIMITS = { maxBodyBytes: 50 << 20, maxFileBytes: 20 << 20 };

const start = (options: ComputerOptions = {}): void => {
  pc = new Computer(host, options);
  pc.hub.start();
};
describe('a doc too large for one request', () => {
  before(async () => {
    host = await new FakeHost().start();
    host.stores = true;
  });
  afterEach(() => {
    pc.close();
    host.limits = LIMITS;
    host.smallBefore = false;
    host.tidies = false;
    host.onRequest = null;
  });
  after(() => host.close());

  const rootOf = (id: string): string => pc.record(id).root;
  const WORDS = 'Some words of it. '.repeat(120);
  /** What a tab with {@link WORDS} takes, and a little. */
  const ROOM = 1_200_000;
  const small = (room = ROOM): void => {
    host.limits = { ...LIMITS, storeMemoryBytes: room };
    pc.hub.forgetHello('dev');
  };
  const pushes = (): number => host.count('files', 'POST');

  async function settled(id: string): Promise<void> {
    const { state, conflicts, error, changes } = pc.status(id);
    assert.deepEqual([state, conflicts, error, changes], ['synced', [], null, 0]);
    sameStore(pc, host, id);
    const again = await pc.sync(id);
    assert.deepEqual([again.sent, again.received], [[], []]);
  }

  it('a doc that takes more memory than the site has goes in several requests, and is the same on both sides', async () => {
    start();
    const id = await publishDoc(pc);
    const old = addTab(rootOf(id), 'Old', WORDS);
    await pc.sync(id);
    small();
    for (const name of ['One', 'Two', 'Three', 'Four']) addTab(rootOf(id), name, `${name}. ${WORDS}`);
    writeTab(rootOf(id), old, 'More of it.');
    pc.write(id, 'comments.json', '{"threads":[]}');
    await host.onSite(id, (root) => reword(root, 'May', 'June'));
    const from = pushes();
    const { status, sent } = await pc.sync(id);
    assert.deepEqual([status.state, status.error], ['synced', null], pc.logs.slice(-6).join('\n'));
    assert.ok(pushes() - from >= 4, String(pushes() - from));
    assert.ok(sent.includes('comments.json') && sent.filter((path) => path.startsWith('doc/tabs/')).length >= 5, sent.join());
    assert.deepEqual(tabsOf(rootOf(id)).slice(-4), ['One', 'Two', 'Three', 'Four']);
    assert.deepEqual(wordsOf(rootOf(id), old), [WORDS, 'More of it.']);
    assert.ok(pc.logs.some((line) => /too large for one request to \S+, sent in \d+/.test(line)));
    await settled(id);
    // One small change after it is one request again.
    const now = pushes();
    writeTab(rootOf(id), old, 'And more.');
    await pc.sync(id);
    assert.equal(pushes() - now, 1);
    await settled(id);
  });

  it('stopped at any step, or changed on both sides between two requests: every edit is there once', async () => {
    start();
    const prepare = async (): Promise<string> => {
      host.limits = LIMITS;
      pc.hub.forgetHello('dev');
      const id = await publishDoc(pc);
      addTab(rootOf(id), 'Old', WORDS);
      await pc.sync(id);
      small(ROOM / 2);
      for (const name of ['One', 'Two']) addTab(rootOf(id), name, `${name}. ${WORDS}`);
      await reword(rootOf(id), 'two', 'three');
      return id;
    };
    const check = async (id: string, more: string[] = []): Promise<void> => {
      const [first, ...tabs] = inDoc(rootOf(id), (store) => store.tabIds());
      assert.deepEqual(tabsOf(rootOf(id)).slice(1), ['Old', 'One', 'Two']);
      assert.equal(wordsOf(rootOf(id), first!)[1], 'Hire three people.');
      assert.deepEqual(tabs.map((tab) => wordsOf(rootOf(id), tab)[0]), [WORDS, `One. ${WORDS}`, `Two. ${WORDS}`]);
      assert.deepEqual(wordsOf(rootOf(id), tabs[0]!).slice(1).sort(), more);
      await settled(id);
    };
    const steps = await stopAtEveryStep(pc, { prepare, check: (id) => check(id) });
    for (const step of ['sending', 'part 1', 'part 2', 'sent']) assert.ok(steps.includes(step), `${step}: ${steps.join()}`);
    // Written there, and here, while it was stopped.
    await stopAtEveryStep(pc, {
      prepare,
      meanwhile: async (id) => {
        const old = inDoc(rootOf(id), (store) => store.tabIds()[1]!);
        await host.onSite(id, (root) => writeTab(root, old, 'There.'));
        writeTab(rootOf(id), old, 'Here.');
      },
      check: (id, stoppedAt) => check(id, stoppedAt === 'the end' ? [] : ['Here.', 'There.']),
    });
  });

  it('a person writes on the site between two requests: joined, and the rest goes', async () => {
    start();
    const id = await publishDoc(pc);
    const old = addTab(rootOf(id), 'Old', WORDS);
    await pc.sync(id);
    small();
    for (const name of ['One', 'Two', 'Three']) addTab(rootOf(id), name, WORDS);
    writeTab(rootOf(id), old, 'Here.');
    let count = 0;
    let wrote: Promise<unknown> | null = null;
    host.onRequest = ({ route, method }) => {
      if (route !== 'files' || method !== 'POST' || ++count !== 2) return;
      wrote = host.onSite(id, (root) => writeTab(root, old, 'There.'));
    };
    const { status } = await pc.sync(id);
    await wrote;
    host.onRequest = null;
    if (status.state !== 'synced') await pc.sync(id);
    await pc.sync(id);
    assert.deepEqual(wordsOf(rootOf(id), old).slice(1).sort(), ['Here.', 'There.']);
    assert.equal(tabsOf(rootOf(id)).length, 5);
    await settled(id);
  });

  it('a site that says no limit and refuses the whole takes it in several', async () => {
    start();
    const id = await publishDoc(pc);
    host.smallBefore = true;
    const text = 'word '.repeat(50_000);
    for (const name of ['One', 'Two']) addTab(rootOf(id), name, text);
    const { status } = await pc.sync(id);
    assert.deepEqual([status.state, status.error], ['synced', null], pc.logs.slice(-6).join('\n'));
    assert.deepEqual(tabsOf(rootOf(id)).slice(-2), ['One', 'Two']);
    await settled(id);
    // One tab that it would not take alone, and then does, as it is smaller.
    const long = addTab(rootOf(id), 'All of it', text.repeat(2));
    const refused = await pc.sync(id);
    assert.deepEqual([refused.status.error?.code, refused.sent], ['too_large', []]);
    assert.match(refused.status.error!.message, /^The tab “All of it” is larger than/);
    inDoc(rootOf(id), (store) => {
      const doc = structuredClone(store.doc(long));
      store.putDoc(long, { ...doc, rev: doc.rev + 1, blocks: [{ ...doc.blocks[0]!, inline: doc.blocks[0]!.inline!.slice(0, 500) }] }, PERSON);
    });
    assert.equal((await pc.sync(id)).status.state, 'synced');
    await settled(id);
  });

  it('a tab that is too large alone is named, what else there is waits, and it goes once it is smaller', async () => {
    start({ times: { retry: [20, 3_600_000], quiet: 30 } });
    const id = await publishDoc(pc);
    small();
    const long = addTab(rootOf(id), 'All of it', WORDS.repeat(20));
    const { status, sent } = await pc.sync(id);
    assert.deepEqual([status.state, status.error?.code, sent], ['failed', 'too_large', []]);
    assert.match(status.error!.message, /^The tab “All of it” is larger than \S+ takes\. Part it into two tabs, then sync again\. Nothing was sent, and your changes stay here\./);
    inDoc(rootOf(id), (store) => {
      const doc = structuredClone(store.doc(long));
      store.putDoc(long, { ...doc, rev: doc.rev + 1, blocks: [{ ...doc.blocks[0]!, inline: doc.blocks[0]!.inline!.slice(0, 500) }] }, PERSON);
    });
    assert.equal((await pc.sync(id)).status.state, 'synced');
    await settled(id);
  });

  it('what nothing in a doc shows is cleared out before it is sent, once the site can bring it back', async () => {
    start();
    const id = await publishDoc(pc);
    const unused = 'c2b0c1f2-0000-4000-8000-000000000001';
    inDoc(rootOf(id), (store) => {
      (store.manifest.visuals ??= {})[unused] = { id: unused, tab: store.tabIds()[0]!, pub: 1, code: '{"svg":""}', visual: { svg: '' } } as never;
      store.touch();
    });
    const manifest = (): { visuals?: object } => JSON.parse(readFileSync(join(rootOf(id), 'doc', 'doc.json'), 'utf8')) as { visuals?: object };
    await pc.sync(id);
    assert.ok(unused in manifest().visuals!);
    // It was first missed eight days ago.
    const note = await runStoreAction(STORE_ACTIONS.tidy, { store: 'doc', root: rootOf(id) }, { now: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() });
    assert.equal(note.drawings, 0);
    const days = join(rootOf(id), 'doc', 'history', '.tidy.json');
    writeFileSync(days, JSON.stringify({ versions: true, unused: { [unused]: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() } }));
    await renameDoc(rootOf(id), 'Plan B');
    pc.restart();
    await pc.sync(id);
    // This site cannot.
    assert.ok(unused in manifest().visuals!);
    await settled(id);
    writeFileSync(days, JSON.stringify({ versions: true, unused: { [unused]: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() } }));
    host.tidies = true;
    await renameDoc(rootOf(id), 'Plan C');
    pc.restart();
    pc.hub.forgetHello('dev');
    await pc.sync(id);
    assert.ok(!(unused in (manifest().visuals ?? {})), pc.logs.slice(-5).join('\n'));
    assert.ok(pc.logs.some((line) => /cleared out 1 unused drawing/.test(line)));
    await settled(id);
  });
});
