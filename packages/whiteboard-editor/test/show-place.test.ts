import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBoardContent } from '@openartifactsai/whiteboard-core';
import { placeToShow } from '../src/lib/show-place.ts';

const board = parseBoardContent({
  pages: [
    { id: 'p1', name: 'Plan', at: 1 },
    { id: 'p2', name: 'Launch', at: 2 },
  ],
  paged: { wins: 'p2', shipped: 'p2' },
  elements: [
    { id: 'risks', type: 'container', x: 0, y: 0, w: 600, h: 400, text: 'Risks' },
    { id: 'late', type: 'note', x: 40, y: 60, w: 200, h: 200, text: 'Parts arrive late' },
    { id: 'goals', type: 'container', x: 800, y: 0, w: 600, h: 400, text: 'Goals' },
    { id: 'a1', type: 'arrow', from: 'late', to: 'goals' },
    { id: 'loose', type: 'note', x: 2000, y: 0, w: 200, h: 200, text: 'Call the printer' },
    { id: 'wins', type: 'container', x: 0, y: 0, w: 500, h: 300, text: 'Wins' },
    { id: 'shipped', type: 'note', x: 30, y: 50, w: 200, h: 200, text: 'Parts   shipped' },
  ],
});

const at = (view: Omit<Parameters<typeof placeToShow>[0], 'n'>, open = 'p1') => placeToShow({ n: 1, ...view }, board, open);

describe('where a place the agent shows is', () => {
  it('frames the elements named by id, on the page of the first one there', () => {
    assert.deepEqual(at({ at: ['late'] }), { page: 'p1', area: { x: 40, y: 60, w: 200, h: 200 } });
    assert.equal(at({ at: ['gone', 'shipped', 'late'] })?.page, 'p2');
    assert.deepEqual(at({ at: ['gone', 'shipped', 'late'] })?.area, { x: 30, y: 50, w: 200, h: 200 });
    assert.equal(at({ at: ['gone'] }), null);
  });

  it('takes a section with its title, and an arrow by its line', () => {
    const section = at({ at: ['risks'] })?.area;
    assert.ok(section && section.y < 0 && section.y + section.h === 400, JSON.stringify(section));
    const arrow = at({ at: ['a1'] })?.area;
    assert.ok(arrow && arrow.w > 0 && arrow.x >= 200 && arrow.x + arrow.w <= 1400, JSON.stringify(arrow));
  });

  it('finds a section by its title, on the open page first and then the others', () => {
    assert.equal(at({ text: ['goals'] })?.area?.x, 800);
    assert.equal(at({ text: ['wins'] })?.page, 'p2');
    const both = at({ text: ['Risks', 'Goals'] })?.area;
    assert.deepEqual([both?.x, both?.w], [0, 1400]);
  });

  it('takes words inside a section to that section', () => {
    assert.equal(at({ text: ['arrive late'] })?.area?.w, 600);
    assert.equal(at({ text: ['shipped'] })?.page, 'p2');
  });

  it('falls back to the first element that says the words', () => {
    assert.deepEqual(at({ text: ['call  THE printer'] }), { page: 'p1', area: { x: 2000, y: 0, w: 200, h: 200 } });
    assert.deepEqual(at({ text: ['printer'] }, 'p2'), { page: 'p1', area: { x: 2000, y: 0, w: 200, h: 200 } });
    assert.equal(at({ text: ['nowhere'] }), null);
  });

  it('keeps to the page the request names, by id or name', () => {
    assert.deepEqual(at({ page: 'Launch' }), { page: 'p2' });
    assert.deepEqual(at({ page: 'p2' }), { page: 'p2' });
    assert.equal(at({ page: 'Launch', text: ['goals'] }), null);
    assert.equal(at({ page: 'Missing', text: ['goals'] }), null);
  });

  it('takes an area as given, on the open page or the named one', () => {
    const area = { x: 5, y: 6, w: 70, h: 80 };
    assert.deepEqual(at({ area }), { page: 'p1', area });
    assert.deepEqual(at({ area, page: 'Launch' }), { page: 'p2', area });
  });
});
