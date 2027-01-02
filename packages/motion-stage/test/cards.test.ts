import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardCalculator } from '../src/runtime/cards/formula.ts';
import { scopedCardStyle } from '../src/runtime/cards/style.ts';
import { look, registerCards, stills } from '../src/runtime/cards/index.ts';

test('a slideshow keeps authored frame ids and chapter timing, including text replaced by hand', () => {
  assert.throws(() => look(), /look\.json/);
  registerCards([
    {
      name: 'look.json',
      kind: 'json',
      text: JSON.stringify({
        v: 1,
        look: 'bold',
        frames: [
          { id: 'red', layout: 'title', text: { head: 'Red' } },
          { id: 'north', layout: 'quote', text: { quote: 'At the\n*harbor*' } },
        ],
      }),
    },
    { name: 'tweaks.json', kind: 'json', text: JSON.stringify({ v: 1, text: { 'red.head': { was: 'Red', v: 'Crimson' } } }) },
  ]);
  assert.equal(look(), look());
  const cards = look();
  assert.deepEqual(cards.frames, ['red', 'north']);
  assert.equal(cards.text('red.head'), 'Crimson');
  assert.equal(cards.text('north.quote'), 'At the *harbor*');
  assert.equal(cards.frame('missing'), null);
  assert.equal(cards.setText('no.id', '2026'), false);
  assert.equal(stills().duration, 6);
  assert.equal(stills({ duration: 0 }).duration, 6);
  assert.equal(stills({ duration: Infinity }).duration, 6);
  const cut = stills({ duration: 7.5 });
  assert.deepEqual([cut.width, cut.height, cut.fps, cut.duration], [1920, 1080, 30, 7.5]);
  assert.deepEqual(cut.chapters, [
    { t: 0, label: 'Crimson' },
    { t: 3.75, label: 'At the harbor' },
  ]);
});

test('local card styles cannot address another part of the stage or load a resource', () => {
  const css = scopedCardStyle(
    '& .tx-head {color:var(--c-a2);font-size:96px; background:url(https://invalid)} body {color:red} & .tx, body{margin:0} & .app{position:fixed; width:92%}',
  );
  assert.match(css, /font-size:96px/);
  assert.match(css, /width:92%/);
  assert.doesNotMatch(css, /url|fixed|body|invalid/);
});

test('card artwork expressions are bounded arithmetic with no property lookup or JS calls', () => {
  const number = cardCalculator();
  const variables = { i: 1, j: 3, t: 0.25, H: 1080, $speed: 2, r1: 0.4 };
  assert.equal(number('max(1, j*$speed) + H*t', variables), 276);
  assert.equal(number('sin(2*pi*t)', variables), 1);
  assert.equal(number('i>=1', variables), 1);
  assert.equal(number('noise(1)', variables), number('noise(1)', variables));
  assert.equal(number('j+1', { j: 4 }), 5);
  assert.equal(number('j+1', { j: 8 }), 9);
  for (const unsafe of ['1/0', 'j.constructor', 'alert(2)', 'i=1', '2+'.repeat(128) + '0', '0/0', '1e60', 'constructor', 'sin(1, '])
    assert.equal(number(unsafe, variables, -3), -3);
});
