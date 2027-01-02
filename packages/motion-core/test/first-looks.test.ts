import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkFilm,
  decodeFilm,
  firstLookDocuments,
  firstLookModule,
  isFirstLooksModule,
  lookPickRequest,
  readFilmVersions,
  readFirstLooks,
  versionSource,
  FIRST_LOOKS_MODULE,
  type JsonObject,
} from '../src/index.ts';

const listing = {
  v: 1,
  width: 1080,
  height: 1920,
  lang: 'en',
  looks: [
    { name: 'Paper cut', say: 'Torn paper shapes slide in.', stills: [{ note: 'slides in', what: 'A torn red shape.' }] },
    { name: 'Chalk', say: 'Chalk on a board.', fonts: { display: 'Caveat' }, stills: [] },
  ],
};

test('looks read from first-looks.json, with each look\u2019s code', () => {
  const looks = readFirstLooks([
    { name: FIRST_LOOKS_MODULE, text: JSON.stringify(listing) },
    { name: firstLookModule(1), text: 'return ["<p>a</p>"];' },
  ]);
  assert.ok(looks);
  assert.equal(looks.width, 1080);
  assert.equal(looks.height, 1920);
  assert.equal(looks.lang, 'en');
  assert.equal(looks.looks.length, 2);
  assert.deepEqual(looks.looks[0]!.stills, [{ note: 'slides in', what: 'A torn red shape.' }]);
  assert.equal(looks.looks[0]!.code, 'return ["<p>a</p>"];');
  assert.equal(looks.looks[1]!.code, undefined);
  assert.deepEqual(looks.looks[1]!.fonts, { display: 'Caveat' });
});

test('looks fall back to 1920 \u00d7 1080 when the size is missing or too narrow, and stop at eight', () => {
  const many = { width: 4000, height: 100, looks: Array.from({ length: 12 }, (_, i) => ({ name: `Look ${i}`, say: 'x'.repeat(400) })) };
  const looks = readFirstLooks([{ name: FIRST_LOOKS_MODULE, text: JSON.stringify(many) }]);
  assert.ok(looks);
  assert.equal(looks.width, 1920);
  assert.equal(looks.height, 1080);
  assert.equal(looks.looks.length, 8);
  assert.equal([...looks.looks[0]!.say].length, 300);
});

test('code files alone still count as looks, and no sketches is no looks', () => {
  const looks = readFirstLooks([
    { name: firstLookModule(1), text: 'return [];' },
    { name: firstLookModule(2), text: 'return [];' },
  ]);
  assert.equal(looks?.looks.length, 2);
  assert.equal(readFirstLooks([]), null);
});

test('the looks\u2019 files are no part of the film the player runs', () => {
  assert.ok(isFirstLooksModule('first-looks.json'));
  assert.ok(isFirstLooksModule('first-look-3.txt'));
  assert.ok(!isFirstLooksModule('first-look-10.txt'));
  assert.ok(!isFirstLooksModule('scene-look.js'));
  const film = decodeFilm(
    new Map<string, unknown>([
      ['film/meta', { v: 1, title: 'T', updatedAt: '2026-01-01T00:00:00.000Z' }],
      ['modules/first-looks.json', { kind: 'json', text: JSON.stringify(listing) }],
      ['modules/first-look-1.txt', { kind: 'text', text: 'return [];' }],
      ['modules/scene-a.js', { kind: 'js', text: '' }],
    ]),
  );
  assert.deepEqual(
    film.modules.map((module) => module.name),
    ['scene-a.js'],
  );
  assert.deepEqual(
    film.sketches.map((module) => module.name),
    ['first-look-1.txt', 'first-looks.json'],
  );
});

test('a version never copies the looks', () => {
  const documents = new Map<string, JsonObject>([
    ['film/script', { code: 'window.CUT = kit.scenes();' }],
    ['modules/scenes.json', { kind: 'json', text: JSON.stringify({ v: 1, scenes: [{ id: 'a', dur: 2 }] }) }],
    ['modules/scene-a.js', { kind: 'js', text: '' }],
    ['modules/first-looks.json', { kind: 'json', text: '{}' }],
    ['modules/first-look-1.txt', { kind: 'text', text: 'return [];' }],
  ]);
  const source = versionSource(documents, readFilmVersions(documents), null);
  assert.ok(typeof source !== 'string');
  assert.deepEqual([...source.modules.keys()].sort(), ['scene-a.js', 'scenes.json']);
});

test('check leaves film/script alone while the looks wait to be picked', () => {
  const files = new Map<string, string>([
    ['film/meta', JSON.stringify({ v: 1, title: 'T', updatedAt: '2026-01-01T00:00:00.000Z' })],
    ['modules/first-looks.json', JSON.stringify({ kind: 'json', text: JSON.stringify(listing) })],
    ['modules/first-look-1.txt', JSON.stringify({ kind: 'text', text: 'return ["<p>a</p>"];' })],
  ]);
  const errors = checkFilm(files).filter((finding) => finding.level === 'error');
  assert.deepEqual(errors, []);
  files.delete('modules/first-looks.json');
  assert.ok(checkFilm(files).some((finding) => finding.file === 'db/film/script.json' && finding.level === 'error'));
});

test('a look frame is a one-scene film of its HTML, at the looks\u2019 size', () => {
  const documents = firstLookDocuments({ code: 'return ["<p>a</p>", "<p>b</p>"];', fonts: { display: 'Caveat' } }, { width: 1080, height: 1920 }, 1, [
    ['assets/logo', { ref: '_blob/' + '0'.repeat(32), mime: 'image/png' }],
  ]);
  const film = decodeFilm(documents);
  assert.equal(film.problems.length, 0);
  assert.ok(film.script.includes('frames[1]'));
  assert.ok(film.scenes?.ok);
  assert.equal(film.assets.length, 1);
  const scenes = JSON.parse(film.modules.find((module) => module.name === 'scenes.json')!.text);
  assert.equal(scenes.width, 1080);
  assert.deepEqual(scenes.fonts, { display: 'Caveat' });
  assert.deepEqual(lookPickRequest(4), { title: 'Make this one', text: 'Make the video from look 4.' });
});
