import assert from 'node:assert/strict';
import { it } from 'node:test';
import { installPaintTasks } from '../src/engine/paint-tasks.ts';

it('restores the page hook after startup, delivers work once and renews a disconnected queue', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const channels: MessageChannel[] = [];
  const page = {};
  const detach = installPaintTasks(page, () => {
    const channel = new MessageChannel();
    channels.push(channel);
    return channel;
  });
  const dispatch = Reflect.get(page, 'setImmediate');
  assert.equal(typeof dispatch, 'function');
  detach();
  assert.ok(!('setImmediate' in page));
  const result: number[] = [];
  dispatch(() => result.push(1));
  channels[0]!.port1.onmessage = null;
  dispatch(() => result.push(2));
  assert.equal(channels.length, 2);
  channels[1]!.port1.dispatchEvent(new MessageEvent('message'));
  assert.deepEqual(result, [1, 2]);
  dispatch(() => result.push(3));
  t.mock.timers.tick(1499);
  assert.deepEqual(result, [1, 2]);
  t.mock.timers.tick(1);
  assert.deepEqual(result, [1, 2, 3]);
  dispatch(() => result.push(4));
  assert.equal(channels.length, 3);
  channels[1]!.port1.dispatchEvent(new MessageEvent('message'));
  assert.deepEqual(result, [1, 2, 3]);
  channels[2]!.port1.dispatchEvent(new MessageEvent('message'));
  assert.deepEqual(result, [1, 2, 3, 4]);
  dispatch(() => {
    result.push(5);
    dispatch(() => result.push(6));
  });
  channels[2]!.port1.dispatchEvent(new MessageEvent('message'));
  assert.deepEqual(result, [1, 2, 3, 4, 5]);
  t.mock.timers.tick(1500);
  assert.deepEqual(result, [1, 2, 3, 4, 5, 6]);
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
});

it('respects another task provider before and after installation', () => {
  const existing = () => 7;
  const host = { setImmediate: existing };
  const reset = installPaintTasks(host);
  assert.equal(host.setImmediate, existing);
  reset();
  assert.equal(host.setImmediate, existing);
  const empty = {};
  const release = installPaintTasks(empty);
  Object.assign(empty, host);
  release();
  assert.deepEqual(empty, host);
  const channel = globalThis.MessageChannel;
  try {
    Reflect.set(globalThis, 'MessageChannel', undefined);
    const page = {};
    const detach = installPaintTasks(page);
    assert.ok(!('setImmediate' in page));
    detach();
    assert.ok(!('setImmediate' in page));
  } finally {
    Reflect.set(globalThis, 'MessageChannel', channel);
  }
});
