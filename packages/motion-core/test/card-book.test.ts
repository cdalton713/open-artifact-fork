import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCardBook, usesCardBook } from '../src/card-book.ts';

const pages = [
  { id: 'open', layout: 'title', text: { head: 'City at night', sub: 'North' } },
  { id: 'chart', layout: 'screen', body: 'page.html', text: { view: 'Map' } },
];
const load = (options = {}, changes = {}, styles: unknown[] = []) =>
  readCardBook([
    { name: 'look.json', text: JSON.stringify({ v: 1, look: 'bold', frames: pages, ...options }) },
    { name: 'tweaks.json', text: JSON.stringify({ v: 1, ...changes }) },
    { name: 'styles-2.json', text: JSON.stringify({ v: 1, styles }) },
  ]);

test('card documents are distinct from the sketches offered before production', () => {
  assert.equal(readCardBook([{ name: 'first-looks.json', text: '{}' }]), null);
  assert.equal(readCardBook([{ name: 'look.json', text: '{' }]), null);
  const mixed = load({
    look: 'unlisted',
    frames: [...pages, ...pages, { id: 'ok', layout: 'bad' }, { id: '__proto__', layout: 'title' }],
  })!;
  assert.deepEqual(
    mixed.frames.map((f) => f.id),
    ['open', 'chart'],
  );
  assert.equal(mixed.id, 'sketch');
  assert.equal(mixed.frames[1]!.body, 'page.html');
  assert.equal(load({ frames: Array.from({ length: 40 }, (_, i) => ({ id: 'n' + i, layout: 'title' })) })!.frames.length, 24);
});

test('each hand change follows its own original field and the selected design', () => {
  const edits = {
    text: {
      'open.head': { was: 'City at night', v: '*Late* night' },
      'open.sub': { was: 'West', v: 'East' },
      caption: { was: 'Rain', v: 'Sun' },
    },
    values: { bold: { size: { was: 85, v: 19 }, grid: { was: null, v: false } } },
  };
  const a = load({ values: { size: 85 }, text: { caption: 'Rain' } }, edits)!;
  assert.equal(a.frames[0]!.text.head, '*Late* night');
  assert.equal(a.frames[0]!.text.sub, 'North');
  assert.equal(a.text.caption, 'Sun');
  assert.equal(a.values.size, 70);
  assert.equal(a.values.grid, false);
  assert.equal(load({ values: { size: 80 } }, edits)!.values.size, 80);
  const b = load({}, { ...edits, look: { was: 'bold', v: 'midnight' } })!;
  assert.equal(b.id, 'midnight');
  assert.equal(b.dark, true);
  assert.equal(b.values.grid, 'dots');
  assert.equal(load({ look: 'sketch' }, { look: { was: 'bold', v: 'midnight' } })!.id, 'sketch');
});

test('custom styles resolve controls, family slots, both logo variants and color roles by name', () => {
  const roles = { bg: '#0a1920', ink: '#fffefe', muted: '#ddeeff', a1: '#dc7943', a2: '#c3df92', a3: '#e7c25c' };
  const custom = {
    base: 1,
    id: 'own-field',
    name: 'Field',
    palettes: [{ roles }],
    fonts: { head: 'fraunces', body: 'manrope-500' },
    controls: { count: { label: 'Count', editor: 'int', min: 1, max: 8, default: 5 } },
  };
  const book = load({ look: custom.id, values: { count: 3.7 }, logo: { light: 'sun.svg', dark: 'moon.png' } }, {}, [custom])!;
  assert.equal(book.values.count, 4);
  assert.equal(book.id, custom.id);
  assert.deepEqual(book.palette, roles);
  assert.equal(book.logo, 'moon.png');
  assert.equal(book.dark, true);
  const blue = load({ palette: { a1: '#0000ff' } })!;
  assert.equal(blue.palette.a1, '#0000ff');
  assert.equal(load({ palette: 'night' })!.dark, true);
});

test('a light bubble background selects the light version of a mark', () => {
  const book = load({ look: 'bubbles', values: { ground: 'light' }, logo: { light: 'l.png', dark: 'd.png' } })!;
  assert.equal(book.dark, false);
  assert.equal(book.logo, 'l.png');
});

test('only a call outside quoted text and comments selects card fonts', () => {
  assert.equal(usesCardBook('window.CUT = kit /* choice */ . stills({duration: 8});'), true);
  assert.equal(usesCardBook('const deck = kit.look();'), true);
  assert.equal(usesCardBook('// kit.stills()\nwindow.CUT = kit.scenes();'), false);
  assert.equal(usesCardBook('const label = "kit.look()";'), false);
  assert.equal(usesCardBook('/* kit.look() */ const n = mykit.look();'), false);
});

test('a card treats line breaks as spaces in both the saved copy and a matching edit', () => {
  const text = { trip: '  North\r\nEast  ', fare: 'Gate\u200b6' };
  const book = load({ text }, { text: { trip: { was: 'North East', v: 'Night\nTrain' } } })!;
  assert.deepEqual(book.text, { trip: 'Night Train', fare: 'Gate 6' });
});
