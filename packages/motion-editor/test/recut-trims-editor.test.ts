import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClock, filmSeconds, parseRecutRecord, partRecut, serializeRecutRecord, setRecutScene, splitScenes, type SceneEntry } from '@openartifactsai/motion-core';
import { recutParts, splitLengths, splitRejoined } from '../src/recut/lapsed.ts';
import { cardsEndingOnMarks, dropPlace, shareAcross, listPlaceAfterMove, startsAfterMove } from '../src/timeline/timeline-math.ts';
import { textParts } from '../src/reading/film-text.ts';

const scenes = (pour: number): SceneEntry[] => [
  { id: 'pour', name: 'Pour', dur: filmSeconds(pour) },
  { id: 'bell', name: 'Bell', dur: filmSeconds(3) },
];
const record = parseRecutRecord({ v: 1, scenes: [{ id: 'pour-part2', split: { of: 'pour', was: 6, at: 2.5 } }] });

test('a split lapses, and says so, only when the agent gives the scene another length', () => {
  const before = splitLengths(splitScenes(scenes(6), record));
  assert.deepEqual([...before], [['pour', 6]]);
  const changed = scenes(7);
  assert.equal(splitRejoined(before, splitLengths(splitScenes(changed, record)), changed), true);
  const same = scenes(6);
  assert.equal(splitRejoined(before, splitLengths(splitScenes(same, record)), same), false, 'still split');
  const takenBack = parseRecutRecord({ v: 1, scenes: [] });
  assert.equal(splitRejoined(before, splitLengths(splitScenes(same, takenBack)), same), false, 'joined by hand');
  assert.equal(splitRejoined(before, new Map(), [scenes(6)[1]!]), false, 'the scene was taken out');
});

const pieces = buildClock(
  [
    { key: 'pour', name: 'Pour', dur: filmSeconds(2.5), piece: { of: 'pour', from: filmSeconds(0), was: filmSeconds(6) } },
    { key: 'pour-part2', name: 'Pour', dur: filmSeconds(3.5), piece: { of: 'pour', from: filmSeconds(2.5), was: filmSeconds(6) } },
    { key: 'bell', name: 'Bell', dur: filmSeconds(3) },
  ],
  null,
).parts;

test('a part cut by hand counts as its scene: in the record’s parts, the film as text and a move’s place', () => {
  assert.deepEqual(
    recutParts(pieces, scenes(6)).map((part) => [part.key, part.piece?.from ?? null]),
    [
      ['pour', 0],
      ['pour-part2', 2.5],
      ['bell', null],
    ],
  );
  assert.deepEqual(
    textParts(pieces, 9).map((part) => part.key),
    ['pour', 'pour', 'bell'],
  );
  assert.equal(listPlaceAfterMove(pieces, 2, 1, scenes(6)), 0, 'dropped between the parts, the bell goes before the whole scene');
  assert.equal(listPlaceAfterMove(pieces, 2, 0, scenes(6)), 0);
  assert.equal(listPlaceAfterMove(pieces, 0, 3, scenes(6)), -1, 'past the end');
  assert.equal(listPlaceAfterMove(pieces, 5, 0, scenes(6)), -1, 'no such part');
});

test('a later piece of a split scene comes on with a cut of its own, and takes an entrance picked for it', () => {
  const parts = recutParts(pieces, scenes(6));
  assert.deepEqual(
    parts.map((part) => [part.key, part.enter ?? null]),
    [
      ['pour', null],
      ['pour-part2', 'cut'],
      ['bell', 'cut'],
    ],
  );
  const picked = setRecutScene(record, parts, 1, { kind: 'enter', enter: 'fade' });
  const entry = JSON.parse(serializeRecutRecord(picked) ?? '{}').scenes.find((each: { id?: string }) => each.id === 'pour-part2');
  assert.deepEqual(entry, { id: 'pour-part2', split: { of: 'pour', was: 6, at: 2.5 }, enter: { was: 'cut', v: 'fade' } });
  assert.deepEqual(partRecut(picked, parts, 1).enter, { was: 'cut', v: 'fade' });
  assert.equal(JSON.parse(serializeRecutRecord(setRecutScene(picked, parts, 1, { kind: 'enter', enter: 'cut' })) ?? '{}').scenes[0].enter, undefined, 'back to its own cut');
});

test('a dragged card lands where its middle passes the others’ middles, and the others close up round it', () => {
  const spans = [
    { start: 0, dur: 2 },
    { start: 2, dur: 4 },
    { start: 6, dur: 2 },
  ];
  assert.equal(dropPlace(spans, 0, 1), 0, 'barely moved');
  assert.equal(dropPlace(spans, 0, 4.5), 1, 'past the middle of the long one');
  assert.equal(dropPlace(spans, 0, 7.5), 2);
  assert.equal(dropPlace(spans, 2, 1.5), 0);
  assert.equal(dropPlace(spans, 2, 3), 1);
  assert.deepEqual(startsAfterMove(spans, 0, 2), [6, 0, 4]);
  assert.deepEqual(startsAfterMove(spans, 2, 0), [2, 4, 0]);
  const listed = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const parts = listed.map((scene) => ({ key: scene.id }));
  assert.equal(listPlaceAfterMove(parts, 0, 2, listed), 2, 'to the end');
  assert.equal(listPlaceAfterMove(parts, 0, 1, listed), 1, 'before the last');
  assert.equal(listPlaceAfterMove(parts, 2, 0, listed), 0);
});

test('a hidden scene’s button sits on the end of the card before where it would play', () => {
  const spans = [{ key: 'dawn' }, { key: 'dusk' }, { key: 'night' }];
  assert.deepEqual([...cardsEndingOnMarks(['dusk'], spans)], [0]);
  assert.deepEqual([...cardsEndingOnMarks([null], spans)], [2], 'the last card, for a scene hidden at the end');
  assert.deepEqual([...cardsEndingOnMarks(['dawn', 'gone'], spans)], [], 'none before the first card, none for a scene not shown');
  assert.deepEqual([...cardsEndingOnMarks(['night', 'night'], spans)].sort(), [1]);
});

test('a press counts as a share of the way across its box, kept within it', () => {
  assert.equal(shareAcross(150, { left: 100, width: 200 }), 0.25);
  assert.equal(shareAcross(50, { left: 100, width: 200 }), 0);
  assert.equal(shareAcross(400, { left: 100, width: 200 }), 1);
  assert.equal(shareAcross(150, { left: 100, width: 0 }), 0);
});
