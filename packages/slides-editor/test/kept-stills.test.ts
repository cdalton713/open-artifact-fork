import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createKeptStills, KEPT_MAX_CHARS, KEPT_TOTAL_CHARS, oneColor, type EmbedPlace, type KeptStill } from '../src/lib/kept-stills.ts';

const place = (slideId: string, count = 1, index = 0): EmbedPlace => ({ slideId, index, count });
const still = (html: string, more: Partial<KeptStill> = {}): KeptStill => ({ url: `data:image/webp;base64,${html}`, html, atRest: false, look: 'light', ...more });
const ofLength = (chars: number): string => 'data:image/webp;base64,'.padEnd(chars, 'A');

describe('the old picture of a changed embed', () => {
  it('stands in at its place, change after change', () => {
    const kept = createKeptStills();
    kept.keep(place('a'), still('one'));
    assert.equal(kept.standIn(place('a'), 'two')?.html, 'one');
    assert.equal(kept.standIn(place('a'), 'three')?.html, 'one');
    assert.equal(kept.standIn(place('b'), 'two'), null);
    assert.equal(kept.standIn(place('a', 1, 1), 'two'), null);
  });

  it('does not once the slide has another number of embeds', () => {
    const kept = createKeptStills();
    kept.keep(place('a', 2), still('one'));
    assert.equal(kept.standIn(place('a', 1), 'two'), null);
    assert.equal(kept.standIn(place('a', 2), 'two'), null);
  });

  it('does when only others came or went, and it is changed later', () => {
    const kept = createKeptStills();
    kept.keep(place('a', 2), still('one'));
    assert.equal(kept.standIn(place('a', 1), 'one')?.html, 'one');
    assert.equal(kept.standIn(place('a', 1), 'two')?.html, 'one');
  });

  it('is gone when dropped, unless a new one took its place', () => {
    const kept = createKeptStills();
    const old = still('one');
    kept.keep(place('a'), old);
    kept.keep(place('a'), still('two'));
    kept.drop(place('a'), old);
    const now = kept.standIn(place('a'), 'three');
    assert.equal(now?.html, 'two');
    kept.drop(place('a'), now!);
    assert.equal(kept.standIn(place('a'), 'three'), null);
  });
});

describe('what is kept', () => {
  it('is the page at rest over a first look at the same page, unless the settings changed', () => {
    const kept = createKeptStills();
    const at = place('a');
    kept.keep(at, still('one', { atRest: true }));
    kept.keep(at, still('one'));
    assert.equal(kept.standIn(at, 'one')?.atRest, true);
    kept.keep(at, still('one', { look: 'dark' }));
    assert.equal(kept.standIn(at, 'one')?.look, 'dark');
    kept.keep(at, still('one', { atRest: true }));
    kept.keep(at, still('two'));
    assert.equal(kept.standIn(at, 'two')?.html, 'two');
  });

  it('is a webp, jpeg or png of at most 100000 characters', () => {
    const kept = createKeptStills();
    const takes = (url: string): boolean => {
      const at = place(url.slice(0, 40) + url.length);
      kept.keep(at, still('one', { url }));
      return kept.standIn(at, 'one') !== null;
    };
    assert.equal(KEPT_MAX_CHARS, 100_000);
    assert.ok(takes(ofLength(100_000)));
    assert.ok(!takes(ofLength(100_001)));
    assert.ok(takes('data:image/jpeg;base64,AA'));
    assert.ok(takes('data:image/png;base64,AA'));
    for (const url of ['data:image/svg+xml;base64,AA', 'data:text/html;base64,AA', 'https://example.com/a.png', 'data:image/png,AA']) assert.ok(!takes(url), url);
  });

  it('is at most 500000 characters together: the oldest go first, those in use last', () => {
    const kept = createKeptStills();
    assert.equal(KEPT_TOTAL_CHARS, 500_000);
    for (const id of ['a', 'b', 'c', 'd', 'e']) kept.keep(place(id), still(id, { url: ofLength(100_000) }));
    kept.standIn(place('a'), 'a');
    kept.keep(place('f'), still('f', { url: ofLength(100_000) }));
    assert.equal(kept.standIn(place('b'), 'b'), null);
    for (const id of ['a', 'c', 'd', 'e', 'f']) assert.ok(kept.standIn(place(id), id), id);
  });
});

it('a picture of one color has nothing drawn yet', () => {
  const pixels = (...values: number[]): Uint8ClampedArray => new Uint8ClampedArray(values);
  assert.ok(oneColor(pixels(1, 2, 3, 255, 1, 2, 3, 255)));
  assert.ok(oneColor(pixels(0, 0, 0, 0, 0, 0, 0, 0)));
  assert.ok(!oneColor(pixels(1, 2, 3, 255, 1, 2, 4, 255)));
  assert.ok(!oneColor(pixels(0, 0, 0, 0, 0, 0, 0, 255)));
});
