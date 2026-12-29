import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AgentStatus } from '@openartifactsai/runtime';
import { meetingEvents, meetingNotices } from '../src/lib/meeting-events.ts';
import { roomOffer } from '../src/lib/room-offer.ts';

it('offers an empty room tip only for current availability', async () => {
  let push: ((status: AgentStatus) => void) | undefined;
  const results: boolean[] = [];
  const requests: ((status: AgentStatus) => void)[] = [];
  const offer = roomOffer({
    status: () => new Promise(resolve => requests.push(resolve)),
    onStatus: receive => {
      push = receive;
      return () => { push = undefined; };
    },
  }, value => results.push(value));
  const yes = { name: 'Agent', busy: false, available: true };
  const no = { ...yes, available: false };
  offer.refresh();
  offer.refresh();
  requests[1]!(yes);
  requests[0]!(no);
  await Promise.resolve();
  assert.deepEqual(results, [true]);
  offer.refresh();
  push!(no);
  requests[2]!(yes);
  await Promise.resolve();
  assert.deepEqual(results, [true, false]);
  offer.refresh();
  offer.stop();
  requests[3]!(yes);
  await Promise.resolve();
  assert.equal(push, undefined);
  assert.deepEqual(results, [true, false]);
});

it('rechecks a layout and subsequent changes in order after the current edit', async () => {
  let editing = true;
  const applied: number[] = [];
  const events = meetingEvents(() => editing, event => applied.push(event.seq!));
  events.changed({ seq: 1, changes: { 'elements/n': {} } });
  events.changed({ seq: 2, changes: { 'layout/1': {} } });
  events.changed({ seq: 3, changes: { 'elements/n': null } });
  assert.deepEqual(applied, [1]);
  events.recheck();
  editing = false;
  await Promise.resolve();
  assert.deepEqual(applied, [1, 2, 3]);
  editing = true;
  events.changed({ seq: 4, changes: { 'layout/paused': {} } });
  assert.deepEqual(applied, [1, 2, 3, 4]);
  events.changed({ seq: 5, changes: { 'layout/2': {} } });
  events.recheck();
  events.stop();
  editing = false;
  await Promise.resolve();
  assert.deepEqual(applied, [1, 2, 3, 4]);
});

it('announces a resumed meeting once without repeating the section notice', () => {
  const next = meetingNotices();
  const at = 1_000_000;
  const step = { digest: 'one', latest: 'topic', left: 0, top: 0, managed: {}, at };
  const paused = { ...step, paused: true } as const;
  const quiet = { started: false, section: undefined };
  assert.deepEqual(next(paused, at), { started: false, section: 'topic' });
  assert.deepEqual(next(paused, at + 1), quiet);
  assert.deepEqual(next(step, at + 2), { started: true, section: undefined });
  assert.deepEqual(next(step, at + 3), quiet);
  assert.deepEqual(next(paused, at + 4), quiet);
  assert.deepEqual(next(step, at + 5), { started: true, section: undefined });
  assert.deepEqual(next({ ...step, digest: 'two', latest: 'wrap' }, at + 6), { started: false, section: 'wrap' });
  assert.deepEqual(next({ ...step, finished: true }, at + 7), quiet);
  assert.deepEqual(next(paused, at + 8), quiet);
  assert.deepEqual(next(step, at + 300_000), quiet);
  assert.deepEqual(next(undefined, at + 300_001), quiet);
});
