import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { startDaemon } from '../src/daemon.ts';

/** An app whose artifacts are cards in its conversation (`caps.library: "cards"`), over a real daemon. */

test('an app that shows cards: a page no window could show is ready, and the agent gets no address to give', async () => {
  const workspace = tempDir('open-artifacts-cards-ws-');
  const daemon = await startDaemon({ port: 0 });
  const chat = { session: 'chat-cards', workspace };
  const cards = await createHarness({ harness: 'cards-app', home: TEST_HOME, autoStart: false, caps: { library: 'cards' }, open: () => false, log: () => undefined });
  const plain = await createHarness({ harness: 'plain-app', home: TEST_HOME, autoStart: false, open: () => false, log: () => undefined });
  try {
    await cards.ready();
    await cards.attach(chat);
    const made = (await cards.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/docs', title: 'Carded', open: 'never' }, chat)) as { url: string; instructions: string; next: string };
    assert.match(made.next, /your app shows a card for it/);
    assert.doesNotMatch(made.next + made.instructions.split('\n---\n')[0], /open view_url in your app's built-in browser/);
    const shown = (await cards.call('Artifact', { action: 'open', url: made.url }, chat)) as { opened: boolean; view_url?: string; next: string };
    assert.equal(shown.opened, false);
    assert.equal(shown.view_url, undefined);
    assert.match(shown.next, /opens it from its card/);
    const panel = (await cards.call('Artifact', { action: 'open', url: made.url, panel: 'export' }, chat)) as { next: string };
    assert.match(panel.next, /its page has Export/);
    assert.match((await cards.client.request('skill.get', {})).prompt!, /Your app shows a card for each artifact/);
    // An app that shows none gets the address, as before.
    await plain.ready();
    await plain.attach({ session: 'chat-plain', workspace });
    const other = (await plain.call('Artifact', { action: 'open', url: made.url }, { session: 'chat-plain', workspace })) as { opened: boolean; view_url?: string; next: string };
    assert.equal(other.opened, false);
    assert.ok(other.view_url);
    assert.match(other.next, /Give the person this link/);
  } finally {
    cards.close();
    plain.close();
    await daemon.close();
  }
});
