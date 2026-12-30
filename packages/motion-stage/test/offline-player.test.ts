import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { mountPlayer } from '../src/offline/player.ts';
import type { StageFilm } from '../src/protocol.ts';

const film: StageFilm = {
  script: '',
  modules: [],
  assets: [],
  faces: null,
  narration: null,
  clippedTextWaitMs: 0,
  mode: 'final',
};

class Frame extends EventTarget {
  title = '';
  style = { cssText: '' };
  removed = false;
  port?: MessagePort;
  contentWindow = {
    postMessage: (_data: unknown, _origin: string, [port]: MessagePort[]) => { this.port = port; },
  };
  setAttribute(): void {}
  remove(): void { this.removed = true; }
}

async function fixture(script: string, check: (player: ReturnType<typeof mountPlayer>, frame: Frame, errors: string[]) => Promise<void>) {
  const old = Reflect.get(globalThis, 'document');
  const frame = new Frame();
  const errors: string[] = [];
  Reflect.set(globalThis, 'document', { createElement: () => frame });
  const holder = { appendChild<T extends Node>(node: T) { return node; } };
  try {
    const player = mountPlayer({
      container: holder as HTMLElement,
      film: { ...film, script },
      runtime: '',
      audio: null,
      onStopped: (error) => errors.push(error),
    });
    await check(player, frame, errors);
    assert.equal(frame.removed, true);
    player.play();
    assert.equal(player.playing, false);
  } finally {
    frame.port?.close();
    Reflect.set(globalThis, 'document', old);
  }
}

test('the standalone page gives people and animals more time to start', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const [script, seconds] of [['', 20], ['kit.person({})', 60], ['kit.animal({})', 60]] as const) {
      await fixture(script, async (player, frame, errors) => {
        assert.equal(frame.title, 'Video');
        mock.timers.tick(seconds * 1000 - 1);
        assert.equal(frame.removed, false);
        mock.timers.tick(1);
        await assert.rejects(player.ready, /The video did not start/);
        assert.match(errors[0]!, new RegExp('within ' + seconds + ' s'));
      });
    }
  } finally {
    mock.timers.reset();
  }
});

test('a second frame navigation stops playback, and a script failure keeps its details off the page', async () => {
  await fixture('', async (player, frame, errors) => {
    frame.dispatchEvent(new Event('load'));
    frame.dispatchEvent(new Event('load'));
    await assert.rejects(player.ready, /open another page/);
    assert.equal(errors.length, 1);
  });
  await fixture('', async (player, frame, errors) => {
    frame.dispatchEvent(new Event('load'));
    frame.port?.postMessage({ type: 'error', phase: 'load', message: 'bad\nscript', stack: '' });
    await assert.rejects(player.ready, /code reported: bad script/);
    assert.deepEqual(errors, ['The video could not start.']);
  });
});
