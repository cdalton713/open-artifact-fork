import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWithTaskQueue } from '../src/lib/render-tasks.ts';

test('tasks run after the current stack, in order, even after renderer setup', async () => {
  const host: { setImmediate?: (task: () => void) => void } = {};
  const timeline: string[] = [];
  const queue = await loadWithTaskQueue(async () => {
    assert.ok(host.setImmediate);
    return host.setImmediate;
  }, host);
  assert.ok(!('setImmediate' in host));
  await new Promise<void>(resolve => {
    queue(() => { timeline.push('one'); queue(() => { timeline.push('three'); resolve(); }); });
    queue(() => timeline.push('two'));
    timeline.push('now');
  });
  assert.deepEqual(timeline, ['now', 'one', 'two', 'three']);
});

test('a stalled channel recovers once, the next batch uses a fresh port', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let sends = 0;
  t.mock.method(MessagePort.prototype, 'postMessage', () => { sends++; });
  const host: { setImmediate?: (task: () => void) => void } = {};
  const queue = await loadWithTaskQueue(async () => host.setImmediate!, host);
  let drawn = 0;
  queue(() => { drawn++; });
  queue(() => { drawn++; });
  t.mock.timers.tick(1499);
  assert.equal(drawn, 0);
  t.mock.timers.tick(1);
  assert.equal(drawn, 2);
  queue(() => { drawn++; });
  t.mock.timers.tick(1510);
  assert.equal(drawn, 3);
  assert.ok(sends >= 2);
});

test('renderer setup keeps an existing scheduler and cleans up on errors', async () => {
  const native = () => {};
  const existing = { setImmediate: native };
  await loadWithTaskQueue(async () => assert.equal(existing.setImmediate, native), existing);
  assert.equal(existing.setImmediate, native);
  const empty = {};
  await assert.rejects(loadWithTaskQueue(async () => { throw Error('loading'); }, empty), /loading/);
  assert.deepEqual(Object.getOwnPropertyNames(empty), []);
});
