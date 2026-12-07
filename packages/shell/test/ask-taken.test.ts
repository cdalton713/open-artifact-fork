/**
 * The Ask pane after the owner session took what waited in its inbox (`wake/state` with `via: "taken"`): every message
 * of this tab that was waiting is delivered now, kept that way across a reload; delivered, drafted and failed ones stay
 * as they were. Before, a message that went to the inbox showed "waiting for the session" for as long as the tab lived.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliveryOfState, parseSent, sentAfterRequests, takenSent, type SentMessage } from '../src/shell/model.ts';

test('taken: waiting messages become delivered, the others stay', () => {
  const list: SentMessage[] = [
    { text: 'a', at: '1', delivery: 'inbox' },
    { text: 'b', at: '2', delivery: 'delivered' },
    { text: 'c', at: '3', delivery: 'failed' },
    { text: 'd', at: '4', delivery: 'drafted' },
    { text: 'e', at: '5', delivery: 'inbox' },
  ];
  const next = takenSent(list);
  assert.deepEqual(next.map((m) => m.delivery), ['delivered', 'delivered', 'failed', 'drafted', 'delivered']);
  assert.deepEqual(parseSent(JSON.stringify(next)), next, 'kept across a reload');
});

test('taken with nothing waiting returns the same list (no store update)', () => {
  const list: SentMessage[] = [{ text: 'b', at: '2', delivery: 'delivered' }];
  assert.equal(takenSent(list), list);
});

// 2026-12-03 (#120): "the session took something" moved every waiting message of the tab, also one the session never
// had. A message the host follows by id is shown as the host says that request stands, and by nothing else.
test('a message with an id follows its own request: another one being taken does not move it', () => {
  const list: SentMessage[] = [
    { text: 'first', at: '1', delivery: 'inbox', id: 'ask_1' },
    { text: 'second', at: '2', delivery: 'inbox', id: 'ask_2' },
    { text: 'from an older host', at: '3', delivery: 'inbox' },
  ];
  // The session took its inbox, where only the first was (the second went to another session's, say).
  assert.deepEqual(takenSent(list).map((m) => m.delivery), ['inbox', 'inbox', 'delivered'], 'only the one without an id goes by the old signal');
  const taken = sentAfterRequests(list, [{ id: 'ask_1', state: 'taken' }]);
  assert.deepEqual(taken.map((m) => m.delivery), ['delivered', 'inbox', 'inbox']);
  // Put back: it waits again. Then the whole list, as the artifact's view gives it after a reload.
  assert.deepEqual(sentAfterRequests(taken, [{ id: 'ask_1', state: 'waiting' }]).map((m) => m.delivery), ['inbox', 'inbox', 'inbox']);
  const whole = sentAfterRequests(list, [
    { id: 'ask_1', state: 'done' },
    { id: 'ask_2', state: 'failed' },
    { id: 'someone-elses', state: 'taken' },
  ]);
  assert.deepEqual(whole.map((m) => m.delivery), ['delivered', 'failed', 'inbox']);
  assert.deepEqual(parseSent(JSON.stringify(whole)), whole, 'the id is kept across a reload');
});

test('each state as the pane shows it; nothing named, nothing changes', () => {
  assert.deepEqual(
    (['waiting', 'taken', 'drafted', 'done', 'stopped', 'failed'] as const).map(deliveryOfState),
    ['inbox', 'delivered', 'drafted', 'delivered', 'delivered', 'failed'],
  );
  const list: SentMessage[] = [{ text: 'a', at: '1', delivery: 'inbox', id: 'ask_1' }];
  assert.equal(sentAfterRequests(list, []), list);
  assert.equal(sentAfterRequests(list, [{ id: 'other', state: 'done' }]), list);
  assert.equal(sentAfterRequests(list, [{ id: 'ask_1', state: 'waiting' }]), list, 'the same state: the same list (no store update)');
});

// Fork: an agent on a site's MCP answers a request (`ArtifactComments answer`); the pane shows the answer under it.
test('a request the agent answered carries its answer, kept across a reload', () => {
  const list: SentMessage[] = [
    { text: 'Add a legend', at: '1', delivery: 'inbox', id: 'ask_1' },
    { text: 'other', at: '2', delivery: 'inbox', id: 'ask_2' },
  ];
  const answered = sentAfterRequests(list, [{ id: 'ask_1', state: 'done', answer: 'Added it under the chart.' }]);
  assert.deepEqual(answered[0], { text: 'Add a legend', at: '1', delivery: 'delivered', id: 'ask_1', answer: 'Added it under the chart.' });
  assert.equal(answered[1], list[1], 'a request the host does not name stays as it was');
  // The same state said again without the answer (an event from before it) keeps the answer.
  assert.equal(sentAfterRequests(answered, [{ id: 'ask_1', state: 'done' }]), answered);
  assert.deepEqual(parseSent(JSON.stringify(answered)), answered);
});
