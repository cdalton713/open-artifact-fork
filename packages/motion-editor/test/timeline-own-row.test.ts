import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EMPTY_LAID_RECORD, SCENES_CUT, buildClock, clipSceneForm, filmSeconds, parseLaidRecord, videoSceneModule, withClipFrom, type LaidRecord, type VideoSceneFilm } from '@openartifactsai/motion-core';
import { pastStripBottom, planOwnRow } from '../src/timeline/own-row-plan.ts';

const VIDEO = 'video-aaaaaa';
const scenes = [
  { id: 'a', name: 'A', dur: 2 },
  { id: VIDEO, name: 'Talk', dur: 3 },
  { id: 'b', name: 'B', dur: 2 },
];
const scenesText = (list: unknown[]): string => JSON.stringify({ v: 1, stage: 'final', width: 1920, height: 1080, fps: 30, background: '#000000', scenes: list });
const module = withClipFrom(videoSceneModule(VIDEO), 1.5);
const film = (): VideoSceneFilm => ({
  script: SCENES_CUT,
  modules: new Map([
    ['scenes.json', scenesText(scenes)],
    [`scene-${VIDEO}.js`, module],
  ]),
  assets: new Set([`${VIDEO}.mp4`]),
});
const parts = buildClock(scenes.map((scene) => ({ key: scene.id, name: scene.name, dur: filmSeconds(scene.dur) }))).parts;
const form = clipSceneForm(module, VIDEO, () => 'video/mp4');

const plan = (laid: LaidRecord = EMPTY_LAID_RECORD, index = 1) => planOwnRow({ parts, index, form, laid, film: film(), id: 'l1' });

describe('moving a scene to its own row', () => {
  it('lays its video, whole, at the start of the scene after it, and takes the scene out', () => {
    const moved = plan();
    assert.ok(moved !== null);
    assert.deepEqual(
      JSON.parse(moved.scenes).scenes.map((scene: { id: string }) => scene.id),
      ['a', 'b'],
    );
    assert.deepEqual(moved.item, { id: 'l1', kind: 'video', asset: `${VIDEO}.mp4`, scene: 'b', at: 0, dur: 3, from: 1.5, fit: 'contain', name: 'Talk' });
    assert.deepEqual(parseLaidRecord(moved.laid).items, [moved.item]);
  });

  it('keeps a muted video quiet, and takes laid sound along to where it played', () => {
    const laid: LaidRecord = {
      items: [{ id: 's1', kind: 'sound', asset: 'bell.mp3', scene: VIDEO, at: 1, dur: 1 }],
      mutes: [{ scene: VIDEO, asset: `${VIDEO}.mp4` }],
    };
    const moved = plan(laid);
    assert.ok(moved !== null);
    assert.equal(moved.item.level, 0);
    const sound = parseLaidRecord(moved.laid).items.find((item) => item.id === 's1');
    assert.equal(sound?.scene, 'b', 'it played 3s in, which is now the scene after');
  });

  it('refuses a scene made by hand, the last scene, and a full row', () => {
    assert.equal(plan(EMPTY_LAID_RECORD, 0), null);
    assert.equal(planOwnRow({ parts: parts.slice(0, 2), index: 1, form, laid: EMPTY_LAID_RECORD, film: film() }), null, 'nothing after it to lay it on');
    const full: LaidRecord = { items: Array.from({ length: 8 }, (_, at) => ({ id: `v${at}`, kind: 'video' as const, asset: `${VIDEO}.mp4`, scene: 'a', at: 0, dur: 1 })), mutes: [] };
    assert.equal(plan(full), null);
  });

  it('goes once the pointer is past the strip’s bottom edge by the slack', () => {
    assert.equal(pastStripBottom(110, 100), false);
    assert.equal(pastStripBottom(115, 100), true);
  });
});
