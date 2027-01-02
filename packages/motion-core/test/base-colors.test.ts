import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { baseColorRows, baseColorsShown, colorPairsWithin, paletteCardNames, paletteCardStates, paletteCards, schemeForColors, type BaseColor, type HueScheme } from '../src/index.ts';

const colors: BaseColor[] = [
  { name: 'ground', was: '#ffffff', part: 'ground' },
  { name: 'ink', was: '#111111', part: 'text' },
  { name: 'brand', was: '#2255aa', part: null },
];

describe('Colors rows', () => {
  it('shows the record, a color being dragged, or the film’s own colors', () => {
    const pairs = [{ was: '#111111', v: '#333333' }];
    const shown = baseColorRows(colors, pairs, { live: null, fell: false, original: false });
    assert.deepEqual(
      shown.map((row) => [row.v, row.changed]),
      [
        ['#ffffff', false],
        ['#333333', true],
        ['#2255aa', false],
      ],
    );
    assert.equal(baseColorRows(colors, pairs, { live: { was: '#2255aa', v: '#00ff00' }, fell: false, original: false })[2]!.v, '#00ff00');
    const fell = baseColorRows(colors, pairs, { live: null, fell: true, original: false })[1]!;
    assert.deepEqual([fell.v, fell.changed], ['#111111', true]);
    assert.equal(baseColorRows(colors, pairs, { live: null, fell: false, original: true })[1]!.v, '#111111');
  });

  it('shows the rows with a part, the rest under More colors', () => {
    assert.equal(baseColorsShown(colors), 2);
    assert.equal(baseColorsShown([{ part: null }, { part: null }]), 2);
    assert.equal(baseColorsShown([]), 0);
  });
});

describe('edited palette', () => {
  const rows = colors.map((color) => color.was);

  it('makes a card of the film’s colors and the person’s when nothing is offered', () => {
    const pairs = [{ was: '#2255aa', v: '#ff0000' }];
    const { cards, kept } = paletteCards({ schemes: [], scheme: -1, scenes: null, timed: true, colors: pairs, kept: null, rows });
    assert.deepEqual(kept, pairs);
    assert.deepEqual(cards?.[0], { pairs: [], bars: rows });
    assert.equal(cards?.[1]?.edited, true);
    // `#2255aa` is a bar, so it shows changed in place.
    assert.deepEqual(cards?.[1]?.bars, ['#ffffff', '#111111', '#ff0000']);
    assert.deepEqual(paletteCardNames(cards!), ['This video\u2019s own palette', 'Edited palette']);
    assert.equal(paletteCardStates(cards!, pairs, { fell: false, original: false })[1]!.edited, true);
  });

  it('shows a color none of the bars has in the last bar', () => {
    const pairs = [{ was: '#abcdef', v: '#ff0000' }];
    const { cards } = paletteCards({ schemes: [], scheme: -1, scenes: null, timed: true, colors: pairs, kept: null, rows: rows.slice(0, 2) });
    assert.deepEqual(cards?.[1]?.bars, ['#ffffff', '#ff0000']);
  });

  it('offers nothing with no color changed and nothing kept', () => {
    assert.equal(paletteCards({ schemes: [], scheme: -1, scenes: null, timed: true, colors: [], kept: null, rows }).cards, null);
  });

  it('keeps the old cards without rows', () => {
    const pairs = [{ was: '#2255aa', v: '#ff0000' }];
    const { cards } = paletteCards({ schemes: [], scheme: -1, scenes: null, timed: true, colors: pairs, kept: null });
    assert.equal(cards?.[1]?.edited, undefined);
    assert.deepEqual(cards?.[1]?.bars, ['#ff0000']);
  });

  it('finds a set of hues by the turn that holds every changed color', () => {
    const shift = { pairs: [{ was: '#ff0000', v: '#00ff00' }, { was: '#0000ff', v: '#ffff00' }], bars: ['#00ff00'] };
    const schemes: HueScheme[] = [{ own: { pairs: [], bars: ['#ff0000'] }, shifts: [shift], probe: [{ was: '#ff0000', v: '#00ffff' }], hues: [0] }];
    assert.equal(schemeForColors(schemes, null, [shift.pairs[0]!], true), 0);
    assert.equal(schemeForColors(schemes, null, [{ was: '#ff0000', v: '#123456' }], true), -1);
    assert.equal(schemeForColors(schemes, null, [{ was: '#ff0000', v: '#123456' }]), 0);
    assert.equal(colorPairsWithin([], shift.pairs), true);
  });
});
