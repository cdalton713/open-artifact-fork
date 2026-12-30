import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countSaid, countShown, filmMatches, findOffsets, firstMatchFrom, foldForFind, matchTime, searchAtStart, visibleHit, type FilmWords } from '../src/find/film-find.ts';

test('find compares folded text: case, accents, full width, katakana and curly quotes', () => {
  assert.equal(foldForFind('Café ＡＢＣ カタ ‘x’'), "cafe abc かた 'x'");
  assert.equal(foldForFind('Straße').length, 'Straße'.length);
  assert.deepEqual(findOffsets('The Café, the cafe', 'CAFE'), [4, 14]);
  assert.deepEqual(findOffsets('a  b', '   '), []);
});

test('matches come in film order, said lines too, and each has its own key', () => {
  const words: FilmWords[] = [
    { text: 'Order now', from: 5, to: 8 },
    { text: 'We bake to order', from: 1, to: 4, heard: true },
    { text: 'Order now', from: 9, to: 10 },
  ];
  const found = filmMatches(words, 'order');
  assert.deepEqual(
    found.map((match) => [match.words.from, match.start]),
    [
      [1, 11],
      [5, 0],
      [9, 0],
    ],
  );
  assert.equal(new Set(found.map((match) => match.key)).size, 3);
  assert.deepEqual(filmMatches(words, ' '), []);
});

test('the playhead goes to the middle of shown words unless it is well inside them; said words go where they are said', () => {
  const shown: FilmWords = { text: 'Hello', from: 2, to: 4 };
  assert.equal(matchTime({ key: 'a', words: shown, start: 0, length: 5 }, 0), 3);
  assert.equal(matchTime({ key: 'a', words: shown, start: 0, length: 5 }, 2.5), null);
  assert.equal(matchTime({ key: 'a', words: shown, start: 0, length: 5 }, 3.9), 3);
  const said: FilmWords = { text: 'abcdefghij', from: 10, to: 20, heard: true };
  assert.equal(matchTime({ key: 'b', words: said, start: 4, length: 2 }, 0), 15);
});

test('a search starts at the first match still to come, the count reads out with its scene', () => {
  const words: FilmWords[] = [
    { text: 'x', from: 0, to: 1 },
    { text: 'x', from: 3, to: 4 },
  ];
  const found = filmMatches(words, 'x');
  assert.equal(firstMatchFrom(found, 2), 1);
  assert.equal(firstMatchFrom(found, 9), 0);
  assert.equal(countShown(2, 5), '2/5');
  assert.equal(countSaid(2, 5), '2 of 5');
  assert.equal(countSaid(2, 5, 'Scene 2'), '2 of 5, Scene 2');
  assert.equal(countSaid(0, 0), 'No matches');
});

test('comments go under the chapter their moment falls in', async () => {
  const { chapterAt, commentChapters } = await import('../src/comments/chapters.ts');
  const scenes = commentChapters(
    [
      { playStart: 0, label: 'Oven' },
      { playStart: 5, label: '' },
    ],
    [],
  );
  assert.deepEqual(scenes, [
    { at: 0, label: 'Oven' },
    { at: 5, label: '' },
  ]);
  assert.equal(chapterAt(scenes, 4.99), 0);
  assert.equal(chapterAt(scenes, 5), 1);
  assert.deepEqual(
    commentChapters([], [
      { t: 0, label: 'a' },
      { t: 0, label: 'b' },
      { t: 3, label: 'c' },
    ]).map((c) => c.label),
    ['a', 'c'],
  );
});

test('only the active result gets a box and only while the picture is paused on its words', () => {
  const hits = filmMatches([
    { text: 'Night', from: 0, to: 2, box: [10, 8, 50, 16] },
    { text: 'night', from: 0, to: 2, box: [15, 48, 50, 16] },
    { text: 'Midnight', from: 0, to: 2, heard: true },
  ], 'Night');
  assert.equal(hits.length, 3);
  assert.equal(filmMatches(hits.map((item) => item.words), 'Night', true).length, 1);
  assert.deepEqual(visibleHit(hits[1], 0, false), [15, 48, 50, 16]);
  assert.deepEqual(visibleHit(hits[0], 2, false), [10, 8, 50, 16]);
  assert.equal(visibleHit(hits[0], 2.01, false), null);
  assert.equal(visibleHit(hits[0], 1, true), null);
  assert.equal(visibleHit(hits[2], 1, false), null);
  assert.equal(visibleHit(undefined, 1, false), null);
});

test('replace skips approximate spellings even when case does not matter', () => {
  const rows = [{ text: 'C\u00f3te Cote COTE', from: 0, to: 2 }];
  assert.equal(filmMatches(rows, 'Cote')[0]?.alike, true);
  assert.deepEqual(filmMatches(rows, 'Cote', false, true).map((hit) => hit.start), [5, 10]);
  assert.deepEqual(findOffsets('No\u202fOne', 'No One', true), [0]);
  assert.deepEqual(findOffsets('\uff76\uff9e', '\u304b'), []);
});

test('the search bar mirrors away from the current words unless it would cover them on either side', () => {
  const bounds = (left: number, right: number, top = 0) => ({ left, right, top, bottom: top + 48 });
  const player = bounds(0, 900);
  const bar = bounds(508, 892, 12);
  assert.equal(searchAtStart(bounds(700, 850), player, bar, false), true);
  assert.equal(searchAtStart(bounds(100, 800), player, bar, false), false);
  assert.equal(searchAtStart(bounds(700, 850, 68), player, bar, false), false);
  assert.equal(searchAtStart(bounds(80, 210), player, bar, true), true);
});

test('kana boundaries, voicing and non-spelling substitutions keep their source offsets', () => {
  assert.equal(foldForFind('\u30a0\u30a1\u30f6\u30f7'), '\u30a0\u3041\u3096\u30f7');
  assert.equal(foldForFind('\u30ac \uff76'), '\u304c \u304b');
  assert.equal(foldForFind('\uff76\uff9e'), '\uff76\uff9e');
  assert.equal(foldForFind('\u30ac \uff76', true), '\u30ac \uff76');
  assert.equal(foldForFind('\u00a0\u03c2', true), ' \u03c3');
});
