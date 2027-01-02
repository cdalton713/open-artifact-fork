/**
 * Web Audio that a page starts while its context stands still (client/page/queued-sounds.ts), over stand-ins for the
 * browser's classes: which sounds are stopped before the context goes on.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { dropLateSounds, forgetQueuedSounds, noteQueuedSounds } from '../src/frame/client/page/queued-sounds.ts';

class FakeContext {
  state = 'suspended';
  currentTime = 5;
}
class Source {
  stops: number[] = [];
  readonly context: object;
  constructor(context: object) {
    this.context = context;
  }
  start(_when?: number): void {}
  stop(when = 0): void {
    this.stops.push(when);
  }
}
class BufferSource extends Source {
  loop = false;
  playbackRate = { value: 1 };
  buffer: { duration: number } | null;
  constructor(context: object, duration: number) {
    super(context);
    this.buffer = { duration };
  }
  override start(_when?: number, _offset?: number, _duration?: number): void {}
}

let still = true;
noteQueuedSounds({ AudioScheduledSourceNode: Source, AudioBufferSourceNode: BufferSource, AudioContext: FakeContext } as never, () => still);

describe('sounds started while the context stands still', () => {
  let now = 0;
  const clock = mock.method(performance, 'now', () => now);
  const context = new FakeContext();
  const all = (): boolean => true;
  /** Starts a sound at `at` ms, and answers it. */
  const at = (ms: number, seconds: number, on: object = context, delay = 0): BufferSource => {
    now = ms;
    const source = new BufferSource(on, seconds);
    source.start(delay && 5 + delay);
    return source;
  };
  const dropped = (...sources: Source[]): boolean[] => sources.map((source) => source.stops.includes(0));
  afterEach(() => {
    forgetQueuedSounds();
    still = true;
  });

  it('are stopped when a later one followed and they would be over: a beat every half second plays once', () => {
    const beats = [0, 500, 1000, 1500].map((ms) => at(ms, 0.2));
    now = 2000;
    dropLateSounds(all, all);
    assert.deepEqual(dropped(...beats), [true, true, true, false]);
  });

  it('go on when they still sound, when nothing followed, or when they are one moment’s', () => {
    const long = at(0, 60);
    const looped = new BufferSource(context, 0.2);
    looped.loop = true;
    looped.start();
    const chord = [at(3000, 0.2), at(3050, 0.2)];
    now = 5000;
    dropLateSounds(all, all);
    assert.deepEqual(dropped(long, looped, ...chord), [false, false, false, false]);
  });

  it('count their speed, their start and how much of them was asked for', () => {
    now = 0;
    const slowed = new BufferSource(context, 1);
    slowed.playbackRate.value = 0.1;
    slowed.start();
    const cut = new BufferSource(context, 60);
    cut.start(0, 0, 0.5);
    const rest = new BufferSource(context, 60);
    rest.start(0, 59);
    const ended = new BufferSource(context, 60);
    ended.start();
    ended.stop(5.5);
    at(1500, 0.1);
    now = 4000;
    dropLateSounds(all, all);
    assert.deepEqual([slowed, cut, rest].map((source) => source.stops.length > 0), [false, true, true]);
    assert.deepEqual(ended.stops, [5.5, 0]);
  });

  it('are a series of their own for each delay, and in each context that was playing', () => {
    const other = new FakeContext();
    const first = at(0, 0.1);
    const later = at(0, 0.1, context, 0.3);
    const elsewhere = at(1000, 0.1, other);
    now = 3000;
    dropLateSounds(all, all);
    assert.deepEqual(dropped(first, later, elsewhere), [false, false, false]);
    dropLateSounds(all, () => false);
    assert.deepEqual(dropped(first, later, elsewhere), [true, false, false], 'contexts that were not playing are one series');
  });

  it('are left alone in a context that does not go on, in one that runs, and while the artifact is shown', () => {
    const stays = [at(0, 0.1), at(1000, 0.1)];
    now = 3000;
    dropLateSounds(() => false, all);
    assert.deepEqual(dropped(...stays), [false, false]);
    forgetQueuedSounds();
    const running = Object.assign(new FakeContext(), { state: 'running' });
    const plays = [at(0, 0.1, running), at(1000, 0.1, running)];
    const buffer = [at(0, 0.1, {}), at(1000, 0.1, {})];
    still = false;
    const shown = [at(0, 0.1), at(1000, 0.1)];
    now = 3000;
    dropLateSounds(all, all);
    assert.deepEqual(dropped(...plays, ...buffer, ...shown), [false, false, false, false, false, false]);
    clock.mock.restore();
  });
});
