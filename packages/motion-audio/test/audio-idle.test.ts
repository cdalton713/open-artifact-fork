import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AudioIdle } from '../src/audio-idle.ts';

function environment(apple = false) {
  const changes: string[] = [];
  const page = new EventTarget();
  const device = {
    state: 'running' as AudioContextState,
    currentTime: 50,
    async suspend() { changes.push('sleep'); },
    async resume() { changes.push('wake'); },
  };
  let playingUntil: number | null = null;
  const idle = new AudioIdle(device, () => playingUntil, page, apple);
  return { device, changes, idle, page, playTo: (end: number | null) => { playingUntil = end; } };
}

describe('resting the sound device', () => {
  it('waits five minutes after a pause, handles a focus change while suspend is settling, and detaches on close', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { idle, changes, page } = environment();
    idle.activate();
    t.mock.timers.tick(150000);
    idle.defer();
    t.mock.timers.tick(299999);
    assert.equal(idle.asleep, false);
    t.mock.timers.tick(1);
    assert.equal(idle.asleep, true);
    assert.deepEqual(changes, ['sleep']);
    page.dispatchEvent(new Event('focusin'));
    page.dispatchEvent(new Event('pointermove'));
    assert.deepEqual(changes, ['sleep', 'wake']);
    t.mock.timers.tick(300000);
    page.dispatchEvent(new Event('pointermove'));
    assert.deepEqual(changes, ['sleep', 'wake', 'sleep', 'wake']);
    t.mock.timers.tick(300000);
    idle.dispose();
    page.dispatchEvent(new Event('focusin'));
    t.mock.timers.tick(600000);
    assert.deepEqual(changes, ['sleep', 'wake', 'sleep', 'wake', 'sleep']);
  });

  it('keeps the clock alive through a long take, a stall, and five minutes past the final sound', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { idle, device, changes, playTo } = environment();
    playTo(600);
    idle.activate();
    device.currentTime = 300;
    t.mock.timers.tick(300000);
    playTo(Infinity);
    device.currentTime = 1000;
    t.mock.timers.tick(300000);
    playTo(1000);
    device.currentTime = 1299.999;
    t.mock.timers.tick(300000);
    assert.deepEqual(changes, []);
    device.currentTime = 1300;
    t.mock.timers.tick(300000);
    assert.deepEqual(changes, ['sleep']);
    idle.dispose();
  });

  it('leaves touch Apple audio alone and won\u2019t wake an unstarted device from a hover', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mobile = environment(true);
    const desktop = environment();
    desktop.device.currentTime = 0;
    mobile.idle.activate();
    desktop.idle.activate();
    t.mock.timers.tick(300000);
    desktop.page.dispatchEvent(new Event('pointermove'));
    assert.deepEqual(mobile.changes, []);
    assert.deepEqual(desktop.changes, ['sleep']);
    desktop.idle.activate();
    assert.deepEqual(desktop.changes, ['sleep', 'wake']);
    mobile.idle.dispose();
    desktop.idle.dispose();
  });
});
