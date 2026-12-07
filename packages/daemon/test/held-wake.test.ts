/**
 * `wake.deliver` answered `held`: an app plugin (Orca's) leaves the message in the session's inbox and starts the
 * agent's turn itself, by typing into its terminal. The daemon keeps the message as for `failed`, but does not run the
 * profile's nudge, which would start a second turn (`codex queue` for Codex).
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { HARNESS_FEATURES, type SessionRef, type WakeDeliverStatus } from '@openartifactsai/protocol';
import { startDaemon } from '../src/daemon.ts';
import { Inbox } from '../src/inbox.ts';
import { ArtifactStore, sessionKeyOf } from '../src/store.ts';
import { WakeRouter, deliverAnswer } from '../src/wake.ts';

const owner = (name: string): SessionRef => ({ harness: 'held-app', session: name, workspace: '/w' });

function router(answer: () => WakeDeliverStatus) {
  const store = new ArtifactStore();
  const inbox = new Inbox();
  const nudges: string[] = [];
  const wake = new WakeRouter({
    store,
    inbox,
    live: () => ({ deliver: async () => answer() }),
    viewUrl: () => 'v',
    log: () => {},
    mergeMs: 0,
    nudge: (target) => nudges.push(sessionKeyOf(target)!),
  });
  return { store, inbox, nudges, wake };
}

test('held is a known answer, and in the feature list', () => {
  assert.deepEqual(deliverAnswer('held'), { status: 'held' });
  assert.ok(HARNESS_FEATURES.includes('wake.held'));
});

test('held: the message waits in the inbox and the session is not nudged; failed still nudges', async () => {
  let status: WakeDeliverStatus = 'held';
  const { store, inbox, nudges, wake } = router(() => status);
  const held = owner('held-1');
  const record = store.create({ root: join(tempDir('open-artifacts-held-'), 'r'), type: 'design', owner: held, title: 'Held' });

  const first = await wake.deliver(record.id, [], [{ id: 'r1', text: 'Bigger title' }]);
  assert.equal(first.via, 'inbox');
  assert.equal(inbox.count(sessionKeyOf(held)!), 1);
  assert.deepEqual(nudges, [], 'held: the app starts the turn, the daemon does not nudge');

  const failed = owner('failed-1');
  store.update(record.id, { owner: failed });
  status = 'failed';
  const second = await wake.deliver(record.id, [], [{ id: 'r2', text: 'Smaller title' }]);
  assert.equal(second.via, 'inbox');
  assert.deepEqual(nudges, [sessionKeyOf(failed)]);
});

test('held: deliverWaiting puts it back without a nudge', async () => {
  const { store, inbox, nudges, wake } = router(() => 'held');
  const held = owner('held-2');
  const record = store.create({ root: join(tempDir('open-artifacts-held-'), 'r'), type: 'design', owner: null, title: 'Waiting' });
  await wake.deliver(record.id, [], [{ id: 'r1', text: 'Waiting for an owner' }]);
  store.update(record.id, { owner: held });
  wake.handOff(record.id, held, 'assign');
  const results = await wake.deliverWaiting(record.id, held);
  assert.equal(results.length, 1);
  assert.equal(results[0]!.via, 'inbox');
  assert.equal(inbox.count(sessionKeyOf(held)!), 1);
  assert.deepEqual(nudges, []);
});

test("held end to end: an adapter answers held and the message waits in the session's inbox", async () => {
  const daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  const harness = await createHarness({ harness: 'held-app', home: TEST_HOME, autoStart: false, wake: () => 'held' });
  try {
    const workspace = tempDir('open-artifacts-ws-');
    await harness.attach({ session: 'chat-1', workspace });
    const ref = { harness: 'held-app', session: 'chat-1', workspace };
    const record = daemon.store.create({ root: join(workspace, 'card'), type: 'greeter', owner: ref, title: 'Held card' });
    const result = await daemon.wake.deliver(record.id, [], [{ id: 'r1', text: 'Warmer colors' }]);
    assert.equal(result.via, 'inbox');
    assert.equal(daemon.inbox.count(sessionKeyOf(ref)!), 1);
  } finally {
    await harness.close();
    await daemon.close();
  }
});
