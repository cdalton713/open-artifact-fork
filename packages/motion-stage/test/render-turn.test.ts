import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RenderTurn } from '../src/runtime/render-turn.ts';

test('lost playback tasks open a fresh port and late replies cannot draw twice', () => {
  let draws = 0;
  const channels: MessageChannel[] = [];
  const turn = new RenderTurn(() => {
    const channel = new MessageChannel();
    channels.push(channel);
    return channel;
  }, () => draws++);
  try {
    assert.equal(turn.request(0, true, false), false);
    assert.equal(turn.request(999, true, false), false);
    assert.equal(turn.request(1000, true, false), true);
    assert.equal(turn.request(1250, true, false), true);
    assert.equal(channels.length, 1);
    assert.equal(turn.request(1251, true, false), true);
    assert.equal(channels.length, 2);
    channels[0]!.port1.dispatchEvent(new MessageEvent('message', { data: 1 }));
    assert.equal(draws, 0);
    channels[1]!.port1.dispatchEvent(new MessageEvent('message', { data: 2 }));
    assert.equal(draws, 1);
    assert.equal(turn.request(1300, true, true), false);
    assert.equal(turn.request(1301, true, false), true);
    assert.equal(turn.request(1400, false, false), false);
    channels[1]!.port1.dispatchEvent(new MessageEvent('message', { data: 3 }));
    assert.equal(draws, 1);
    assert.equal(turn.request(1500, true, false), false);
  } finally {
    for (const channel of channels) {
      channel.port1.close();
      channel.port2.close();
    }
  }
});

test('if a playback port is unavailable the stage asks for a normal animation callback', () => {
  const turn = new RenderTurn(() => { throw new Error('no port'); }, () => assert.fail());
  turn.request(0, true, false);
  assert.equal(turn.request(1100, true, false), false);
});
