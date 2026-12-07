import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playSeconds, type ClipSoundUse } from '@openartifactsai/motion-core';
import { withClipSound, type FootageState } from '../src/engine/clip-sound.ts';

const use: ClipSoundUse = { name: 'walk.mp4', level: 1, loop: false, at: playSeconds(0), dur: 2, second: 0, rate: 1 };
const load = (current: () => boolean) => ({ isCurrent: current, assets: [], bytes: async (): Promise<ArrayBuffer | null> => null });

test('says where the clips’ sound stands, so an export knows whether to wait for it', async () => {
  const heard: FootageState[] = [];
  withClipSound(() => undefined, {}, load(() => true), (state) => void heard.push(state));
  assert.deepEqual(heard, ['none']);

  heard.length = 0;
  withClipSound(() => undefined, { clips: [use] }, load(() => true), (state) => void heard.push(state));
  assert.deepEqual(heard, ['coming']);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(heard, ['coming', 'ready']);

  // Another film came on show meanwhile: what this one's clips came to is not said.
  heard.length = 0;
  withClipSound(() => undefined, { clips: [use] }, load(() => false), (state) => void heard.push(state));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(heard, ['coming']);
});
