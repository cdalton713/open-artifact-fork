import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filmSeconds, playSeconds, type LaidItem } from '@openartifactsai/motion-core';
import { soundOutOfStep } from '../src/laid/model.ts';

const part = (key: string | null, filmDur: number, playDur: number) => ({ key, filmDur: filmSeconds(filmDur), playDur: playSeconds(playDur) });
const sound = (of?: string): LaidItem => ({ id: 's1', kind: 'sound', asset: 'clip', scene: 'pour', at: 0, dur: 2, ...(of === undefined ? {} : { of }) });

test('a sound split off a clip is out of step once its scene plays at another speed', () => {
  assert.equal(soundOutOfStep(sound('pour'), [part('pour', 4, 4), part('bell', 2, 3)]), false);
  assert.equal(soundOutOfStep(sound('pour'), [part('pour', 4, 2)]), true);
  assert.equal(soundOutOfStep(sound('_1'), [part('pour', 4, 4), part(null, 2, 3)]), true, 'a part with no id is known by its place');
  assert.equal(soundOutOfStep(sound(), [part('pour', 4, 2)]), false, 'a sound laid from a file keeps its own time');
  assert.equal(soundOutOfStep({ ...sound('pour'), kind: 'video' }, [part('pour', 4, 2)]), false);
});
