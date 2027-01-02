import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type LaidItem, type LaidRecord, parseLaidRecord, serializeLaidRecord,
  separateVideoAudio, restoreDetachedSound, removeLaidItem, setLaidLevel, MAX_LAID_ITEMS,
} from '../src/index.ts';

const video: LaidItem = { kind: 'video', id: 'film', scene: 'beach', asset: 'cam.mp4', at: 0, from: 1, dur: 3 };
const other = { ...video, id: 'extra', level: 0 };
const roundtrip = (r: LaidRecord): LaidRecord => parseLaidRecord(serializeLaidRecord(r, { about: false }));

test('restoring audio follows the original video, including edits made while detached', () => {
  const base = { items: [video, other], mutes: [] };
  const separate = roundtrip(separateVideoAudio(base, 'film'));
  const [track, silent] = separate.items;
  assert.equal(track!.of, 'laid-row-film');
  assert.equal(silent!.level, 0);
  assert.equal(silent!.loud, undefined);
  assert.equal(separateVideoAudio(separate, 'film'), separate);
  for (const [settings, volume] of [
    [{}, undefined],
    [{ level: 0 }, undefined],
    [{ level: 0.5 }, 0.5],
    [{ level: 1 }, undefined],
    [{ level: 0, loud: 0.35 }, 0.35],
    [{ level: 0.005, loud: 0.7 }, 0.7],
    [{ level: 0, loud: 1 }, undefined],
    [{ level: 0.01 }, 0.01],
  ] as const) {
    const mixed = { ...separate, items: [{ ...track!, ...settings }, silent!, other] };
    const restored = roundtrip(restoreDetachedSound(mixed, track!.id, []));
    assert.equal(restored.items.length, 2);
    assert.deepEqual(restored.items[0], volume === undefined ? video : { ...video, level: volume });
    assert.deepEqual(restored.items[1], other);
    const deleted = roundtrip(removeLaidItem(mixed, track!.id));
    assert.deepEqual(deleted.items[0], { ...video, level: 0, loud: volume ?? 1 });
    assert.deepEqual(deleted.items[1], other);
  }
});

test('audio detaches from an already muted video, and split pieces return as a group', () => {
  const record = { items: [{ ...video, level: 0, loud: 0.4 }], mutes: [] };
  const separate = separateVideoAudio(record, 'film');
  const [track, picture] = separate.items;
  assert.equal(track!.loud, 0.4);
  assert.equal(picture!.loud, undefined);
  const split = { ...separate, items: [...separate.items, { ...track!, id: 'more', locked: true as const }] };
  assert.equal(restoreDetachedSound(split, 'more', []), split);
  delete split.items[2]!.locked;
  assert.deepEqual(restoreDetachedSound(split, 'more', []).items, [{ ...video, level: 0.4 }]);
  const full = { items: Array(MAX_LAID_ITEMS).fill(video), mutes: [] };
  assert.equal(separateVideoAudio(full, video.id), full);
  const silent = setLaidLevel({ ...video, level: 0.4 }, 0);
  assert.equal(silent.loud, 0.4);
  assert.equal(setLaidLevel(silent, 0.8).loud, undefined);
});
