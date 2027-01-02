import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { feedColumn, newestFocus, unfeedColumn, useMarginColumn } from '../src/margin/column.ts';
import { inSight, liftNext, liftTogether, type PlacedCard } from '../src/margin/lift.ts';
import { markerRows, stackCards } from '../src/margin/stack.ts';

describe('margin column', () => {
  it('the newest wish whose card is in the column wins', () => {
    const present = (id: string) => id !== 'gone';
    assert.equal(newestFocus([['a', 1], ['b', 5], [null, 9]], present), 'b');
    assert.equal(newestFocus([['a', 1], ['gone', 5]], present), 'a');
    assert.equal(newestFocus([[null, 1]], present), null);
  });

  it('a feed keeps when its focus began until the focus changes', () => {
    feedColumn('test', [], 'x');
    const first = useMarginColumn.getState().feeds.test!.focusedAt;
    feedColumn('test', [], 'x');
    assert.equal(useMarginColumn.getState().feeds.test!.focusedAt, first);
    unfeedColumn('test');
    assert.equal(useMarginColumn.getState().feeds.test, undefined);
  });
});

describe('markerRows', () => {
  it('shares one marker among the cards that start on about the same line', () => {
    const rows = markerRows([
      { id: 'c', top: 140 },
      { id: 'a', top: 20 },
      { id: 'b', top: 26 },
    ]);
    assert.deepEqual(rows, [
      { top: 20, ids: ['a', 'b'] },
      { top: 140, ids: ['c'] },
    ]);
  });
});

describe('liftNext', () => {
  const sight = { top: 1000, height: 800 };
  const card = (id: string, line: number, top = line, height = 160): PlacedCard => ({ id, line, top, height });
  // The first card's button is at 1500 to 1530; the second one's would be at 1810, under the window's edge at 1800.
  const pressed = { top: 1500, bottom: 1530 };
  const lift = (cards: PlacedCard[], buttons = 1810) => liftNext(cards, 'a', pressed, buttons, sight);

  it('ends the next card just over the button that was pressed', () => {
    assert.deepEqual(lift([card('a', 1380), card('b', 1420, 1690)]), { id: 'b', by: 88 });
    assert.deepEqual(lift([card('a', 1200, 1380), card('b', 1220, 1690)]), { id: 'b', by: 0 }, 'no lower than its words');
  });

  it('leaves it when its buttons show, or there is no room for it', () => {
    assert.equal(lift([card('a', 1380), card('b', 1420, 1590)], 1799), null, 'its buttons show');
    assert.equal(lift([card('a', 1380), card('b', 1800)]), null, 'its words are below the window');
    assert.equal(lift([card('a', 1380), card('b', 1420, 1690, 397)]), null, 'too tall');
    assert.deepEqual(lift([card('a', 1380), card('b', 1420, 1690, 396)]), { id: 'b', by: 324 });
    assert.equal(lift([card('before', 1170), card('a', 1380), card('b', 1420, 1690)]), null, 'over a card before it');
    assert.ok(lift([card('before', 1164), card('a', 1380), card('b', 1420, 1690)]));
    assert.equal(lift([card('a', 1380), card('b', 1420, 1690), card('c', 1529, 1900)]), null, 'over the words of a later card');
    assert.ok(lift([card('a', 1380), card('b', 1420, 1690), card('c', 1530, 1900)]));
    assert.equal(lift([card('b', 1420, 1690), card('a', 1430)]), null, 'none after it');
  });

  it('holds while its words are in the window', () => {
    assert.deepEqual([999, 1000, 1799, 1800, NaN].map(line => inSight(line, sight)), [false, true, true, false, false]);
  });
});

describe('liftTogether', () => {
  const sight = { top: 1000, height: 800 };
  const card = (id: string, line: number, top = line, height = 160): PlacedCard => ({ id, line, top, height });
  // Each card's buttons end 150 below its top.
  const lift = (cards: PlacedCard[], ...ids: string[]) => liftTogether(cards, new Map(ids.map(id => [id, 150])), sight);

  it('brings cards up until the last one shows its buttons, the others over it', () => {
    assert.deepEqual(lift([card('a', 1400)], 'a'), [], 'its buttons show');
    assert.deepEqual(lift([card('a', 1700)], 'a'), [{ id: 'a', by: 90 }]);
    const cards = [card('a', 1600), card('b', 1620, 1768)];
    // b goes up by 158 to 1610, and a has to end over it.
    assert.deepEqual(lift(cards, 'a', 'b'), [{ id: 'b', by: 10 }, { id: 'a', by: 158 }]);
    const items = cards.map(({ id, line, height }) => ({ id, top: line, height, lift: id === 'b' ? 10 : 0 }));
    assert.deepEqual(Object.fromEntries(stackCards(items, 'b')), { a: 1442, b: 1610 });
  });

  it('leaves out the ones the window has no room for', () => {
    const cards = [card('a', 1300), card('b', 1310, 1468), card('c', 1320, 1636), card('d', 1330, 1804), card('e', 1340, 1972)];
    assert.deepEqual(lift(cards, 'a', 'b', 'c', 'd', 'e').map(({ id }) => id), ['d', 'c', 'b', 'a']);
    assert.deepEqual(lift([card('a', 1700, 1700, 900)], 'a'), [{ id: 'a', by: 90 }]);
    assert.deepEqual(liftTogether([card('a', 1300, 1300, 900)], new Map([['a', 890]]), sight), [{ id: 'a', by: 204 }], 'as far as it can');
  });

  it('takes the new cards that follow one another, by words in the window', () => {
    assert.deepEqual(lift([card('x', 1500), card('a', 1700)], 'a'), [{ id: 'a', by: 90 }]);
    assert.deepEqual(lift([card('a', 1690), card('x', 1700, 1858), card('b', 1710, 2026)], 'a', 'b'), [{ id: 'a', by: 80 }]);
    assert.deepEqual(lift([card('a', 900), card('b', 1850)], 'a', 'b'), [], 'out of the window');
  });
});
