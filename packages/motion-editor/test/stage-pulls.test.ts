import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { filmSeconds, playSeconds } from '@openartifactsai/motion-core';
import type { HostToStage, StageFilm, StageMeta, StageToHost } from '@openartifactsai/motion-stage';
import { StageFrameError, StageGoneError } from '../src/engine/frame-errors.ts';
import { STAGE_FRAME_TIMEOUT_MS, StageController } from '../src/engine/stage-controller.ts';
import { STAGE_PULSE } from '../src/engine/stage-pulse.ts';

/*
 * An export asks for a frame while the one before it is still being drawn, and the stage draws its pulls in turn: the
 * time a pull has to answer counts from when the pull before it was settled, not from when it was asked. A late pull
 * first asks whether the stage still answers; one asked with more time gets a frame's time more when it does.
 */

const FILM: StageFilm = {
  script: 'window.CUT = { duration: 1, render() {} };',
  modules: [],
  assets: [],
  faces: null,
  narration: null,
  clippedTextWaitMs: 0,
  mode: 'final',
};
const META = {
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 1,
  filmDuration: 1,
  chapters: [],
  scenes: null,
  background: ['rgb(255, 255, 255)', 'none'],
  parts: [{ key: null, label: 'Film', own: 'Film', a0: 0, nat: 1, p0: 0, dur: 1 }],
} as unknown as StageMeta;
const READY: StageToHost = { type: 'ready', meta: META, score: null, narration: null, loadMs: 1 };

/** A frame as the controller makes one, holding the far end of its port: what its stage hears, and a way to answer. */
class FakeFrame {
  className = '';
  title = '';
  srcdoc = '';
  referrerPolicy = '';
  dataset: Record<string, string> = {};
  readonly heard: HostToStage[] = [];
  #loaded: (() => void) | null = null;
  #port: MessagePort | null = null;
  readonly contentWindow = {
    postMessage: (_data: unknown, _origin: string, transfer: MessagePort[]): void => {
      const port = transfer[0] ?? null;
      this.#port = port;
      if (port !== null) port.onmessage = (event: MessageEvent) => this.heard.push(event.data as HostToStage);
    },
  };
  setAttribute(): void {}
  addEventListener(type: string, listener: () => void): void {
    if (type === 'load') this.#loaded = listener;
  }
  remove(): void {
    this.#port?.close();
  }
  load(): void {
    this.#loaded?.();
  }
  say(message: StageToHost): void {
    this.#port?.postMessage(message);
  }
}

/** Waits on the event loop itself: the clock the pulls run on is stopped. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 5000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(done(), 'it did not happen in time');
}

type Outcome = { frame?: unknown; error?: unknown };

const watch = (pull: Promise<unknown>): Outcome => {
  const outcome: Outcome = {};
  pull.then(
    (frame) => {
      outcome.frame = frame;
    },
    (error: unknown) => {
      outcome.error = error;
    },
  );
  return outcome;
};

const settled = (outcome: Outcome): boolean => 'frame' in outcome || 'error' in outcome;

const pullSeqs = (frame: FakeFrame): number[] => frame.heard.flatMap((message) => (message.type === 'frame' ? [message.seq] : []));

test('a pull asked behind another has its whole time from when that one is settled', async () => {
  const frames: FakeFrame[] = [];
  const before = Reflect.get(globalThis, 'document');
  Reflect.set(globalThis, 'document', { createElement: () => new FakeFrame() });
  const controller = new StageController({ runtime: '', title: 'Film', origin: 'opaque', events: {} });
  controller.attach({ appendChild: (frame: FakeFrame) => frames.push(frame) } as unknown as HTMLElement);
  try {
    controller.load(FILM);
    const stage = frames[0]!;
    stage.load();
    await until(() => stage.heard.length > 0);
    stage.say(READY);
    await until(() => controller.live);
    mock.timers.enable({ apis: ['setTimeout'] });
    const first = watch(controller.pullFrame({ t: playSeconds(0), scale: 1 }));
    const second = watch(controller.pullFrame({ t: playSeconds(0.5), scale: 1 }));
    await until(() => pullSeqs(stage).length === 2);
    const firstSeq = pullSeqs(stage)[0]!;
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS - 1000);
    stage.say({ type: 'frame', seq: firstSeq, t: filmSeconds(0), svg: '<svg/>', pw: 1, ph: 1, ms: 1 });
    await until(() => settled(first));
    assert.ok('frame' in first);
    // Later than the second pull's own time since it was asked, yet within its time since the first came.
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS - 1000);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled(second), false);
    mock.timers.tick(1000);
    await until(() => stage.heard.some((message) => message.type === 'ping'));
    assert.equal(settled(second), false, 'the stage is asked whether it answers first');
    stage.say({ type: 'pong' });
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(1);
    await until(() => settled(second));
    assert.ok(second.error instanceof StageFrameError, 'it answers at once, so the frame is not just slow: it gives up');
  } finally {
    mock.timers.reset();
    controller.dispose();
    Reflect.set(globalThis, 'document', before);
  }
});

test('a late export frame whose stage still answers, if only after a while, gets a frame’s time more', async () => {
  const frames: FakeFrame[] = [];
  const realNow = Date.now;
  const before = Reflect.get(globalThis, 'document');
  Reflect.set(globalThis, 'document', { createElement: () => new FakeFrame() });
  const controller = new StageController({ runtime: '', title: 'Film', origin: 'opaque', events: {} });
  controller.attach({ appendChild: (frame: FakeFrame) => frames.push(frame) } as unknown as HTMLElement);
  try {
    controller.load(FILM);
    const stage = frames[0]!;
    stage.load();
    await until(() => stage.heard.length > 0);
    stage.say(READY);
    await until(() => controller.live);
    mock.timers.enable({ apis: ['setTimeout'] });
    const pull = watch(controller.pullFrame({ t: playSeconds(0), scale: 1, forFile: true, moreMs: 45_000 }));
    await until(() => pullSeqs(stage).length === 1);
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS);
    await until(() => stage.heard.some((message) => message.type === 'ping'));
    // Busy: the answer comes later than a ping is given.
    mock.timers.tick(STAGE_PULSE.answerMs - 1);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled(pull), false);
    // The answer comes after the ping's time (the echo it would make is left out: the page clock moves on alone).
    Date.now = () => realNow() + STAGE_PULSE.answerMs + 1;
    stage.say({ type: 'pong' });
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS - 1);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled(pull), false, 'a frame’s time more');
    stage.say({ type: 'frame', seq: pullSeqs(stage)[0]!, t: filmSeconds(0), svg: '<svg/>', pw: 1, ph: 1, ms: 1 });
    await until(() => settled(pull));
    assert.ok('frame' in pull);
  } finally {
    Date.now = realNow;
    mock.timers.reset();
    controller.dispose();
    Reflect.set(globalThis, 'document', before);
  }
});

for (const origin of ['opaque', 'same'] as const) test(origin + ': after media loss the stage receives edits before retried pulls, and rejects them if its size changed', async () => {
  const frames: FakeFrame[] = [];
  const channels: MessageChannel[] = [];
  const before = Reflect.get(globalThis, 'document');
  const Native = MessageChannel;
  class ObservedChannel extends Native {
    constructor() {
      super();
      channels.push(this);
    }
  }
  Reflect.set(globalThis, 'document', { createElement: () => new FakeFrame() });
  Reflect.set(globalThis, 'MessageChannel', ObservedChannel);
  let interruptions = 0;
  const controller = new StageController({ runtime: '', title: 'Film', origin, events: { restoring: () => interruptions++ } });
  const holder = { appendChild<T extends Node>(frame: T) { if (frame instanceof FakeFrame) frames.push(frame); return frame; } };
  controller.attach(holder as HTMLElement);
  try {
    const media = new Blob(['video']);
    controller.load({ ...FILM, assets: [{ name: 'sample', mime: 'video/mp4', w: 2, h: 2, media }] });
    const play = async (frame: FakeFrame, message: StageToHost): Promise<void> => {
      frame.load();
      await until(() => frame.heard.some((msg) => msg.type === 'load'));
      frame.say(message);
      await until(() => frame.dataset.state === 'ready');
    };
    await play(frames[0]!, READY);
    controller.send({ type: 'captions', show: false });
    controller.tune('earlier');
    controller.send({ type: 'tune', text: 'latest' });
    for (const index of [0, 1]) {
      const current = frames[index]!;
      const one = watch(controller.pullFrame({ t: playSeconds(0.2), scale: 1, smallMedia: false }));
      const two = watch(controller.pullFrame({ t: playSeconds(0.5), scale: 1, readAhead: true }));
      await until(() => pullSeqs(current).length >= 2 + index * 2);
      const ids = pullSeqs(current).slice(-2);
      const recent = current.heard.filter((msg) => msg.type === 'frame').slice(-2);
      assert.deepEqual(recent.map((msg) => msg.prime), [true, undefined]);
      const mediaChannel = channels.at(-1)!;
      assert.ok(mediaChannel.port1.onmessage);
      mediaChannel.port1.onmessage = null;
      current.say({ type: 'pong' });
      await until(() => frames.length === index + 2);
      assert.equal(interruptions, index + 1);
      current.say({ type: 'frame-error', seq: ids[0]!, hold: true, env: false, message: 'late' });
      const newer = frames[index + 1]!;
      await play(newer, index === 0 ? READY : { ...READY, meta: { ...META, width: 1000 } });
      if (index === 0) {
        await until(() => pullSeqs(newer).length === 2);
        assert.deepEqual(pullSeqs(newer), ids);
        const messages = newer.heard.map((msg) => msg.type);
        assert.deepEqual(newer.heard.filter((msg) => msg.type === 'tune'), [{ type: 'tune', text: 'latest' }]);
        assert.ok(messages.indexOf('tune') < messages.indexOf('frame'));
        assert.ok(messages.includes('captions') && messages.indexOf('captions') < messages.indexOf('frame'));
        assert.equal(settled(one), false);
        for (const seq of ids) newer.say({ type: 'frame', seq, t: filmSeconds(0), svg: '<svg/>', pw: 1, ph: 1, ms: 1 });
        await until(() => settled(one) && settled(two));
        assert.ok(one.frame && two.frame);
      } else {
        await until(() => settled(one) && settled(two));
        assert.ok(one.error instanceof StageGoneError && two.error instanceof StageGoneError);
        assert.deepEqual(pullSeqs(newer), []);
      }
    }
  } finally {
    controller.dispose();
    Reflect.set(globalThis, 'document', before);
    Reflect.set(globalThis, 'MessageChannel', Native);
  }
});
