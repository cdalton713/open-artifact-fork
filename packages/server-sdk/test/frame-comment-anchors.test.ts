/** How a comment on a page is found again and told in words: the parts that need no document (`client/runtime/`, `client/page/`). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pairsToAsk, comparable } from '../src/frame/client/page/translator-codes.ts';
import { boxOfShares, inRuns, readShares } from '../src/frame/client/runtime/areas.ts';
import { readKept } from '../src/frame/client/runtime/quotes.ts';
import { isOtherScreen, readScreen } from '../src/frame/client/runtime/screens.ts';
import { betterPlace, bitsApart, printOf, readMark, type Lookalike } from '../src/frame/client/runtime/words.ts';

describe('the print of an element’s words', () => {
  const HOURS = 'Monday to Saturday, from nine in the morning to six in the evening.';
  it('is the same for the same words however they are spaced, and near for an edit', () => {
    assert.equal(printOf(HOURS).length, 16);
    assert.equal(printOf(HOURS), printOf(HOURS.replaceAll(' ', '\n  ')));
    assert.equal(bitsApart(printOf(HOURS), printOf(HOURS)), 0);
    assert.ok(bitsApart(printOf(HOURS), printOf(HOURS.replace('six', 'seven'))) <= 20);
    assert.ok(bitsApart(printOf(HOURS), printOf('Everything in the garden shop is twenty percent off until May.')) > 20);
  });
  it('is not taken of a few letters', () => assert.equal(printOf('Buy now'), ''));
});

describe('where a comment’s words went', () => {
  // Only told apart, never read.
  const element = (): Element => Object.create(null);
  const at = (apart: number): Lookalike => ({ el: element(), apart });
  const here = (apart: number, path = 'main > p:nth-of-type(1)') => ({ apart, path, home: null });
  it('goes to the only element with the same words', () => {
    const same = at(0);
    assert.equal(betterPlace(here(30), [same, at(12)]), same.el);
    assert.equal(betterPlace(here(15), [same]), same.el, 'even when its own were only edited');
  });
  it('stays where two have the same words, and at an id whose words were only edited', () => {
    assert.equal(betterPlace(here(30), [at(0), at(0)]), null);
    assert.equal(betterPlace(here(15, '#hours'), [at(0)]), null);
  });
  it('goes to the only one much closer once its own words are gone', () => {
    const close = at(8);
    assert.equal(betterPlace(here(30), [close]), close.el);
    assert.equal(betterPlace(here(30), [close, at(9)]), null);
    assert.equal(betterPlace(here(17), [close]), null, 'its own words were only edited');
  });
});

describe('what a stored anchor says', () => {
  it('is read as written, or not at all', () => {
    assert.deepEqual(readMark({ tag: 'p', print: '0123456789abcdef' }), { tag: 'p', print: '0123456789abcdef' });
    assert.equal(readMark({ print: 'x' }), null);
    assert.deepEqual(readShares([0, 0.25, 1, 0.5]), [0, 0.25, 1, 0.5]);
    for (const wrong of [[0, 0, 1], [0, 0, 1, 2], [0.5, 0, 0.5, 1], ['0', 0, 1, 1], null]) assert.equal(readShares(wrong), null, JSON.stringify(wrong));
    assert.deepEqual(readKept({ text: 'the plan', start: 4 }), { text: 'the plan', start: 4 });
    for (const wrong of [{ text: ' ', start: 0 }, { text: 'x'.repeat(513), start: 0 }, { text: 'x', start: -1 }, 'x']) assert.equal(readKept(wrong), null);
    assert.deepEqual(readScreen({ view: 'orders', heading: 3 }), { view: 'orders' });
    assert.equal(readScreen({}), null);
  });
  it('puts an area where its element is now', () => {
    assert.deepEqual(boxOfShares([0.25, 0, 0.75, 0.5], { left: 100, top: 40, width: 400, height: 200 }), { left: 200, top: 40, width: 200, height: 100 });
  });
  it('tells numbers in runs', () => {
    assert.equal(inRuns([1, 2, 3, 5]), '1 to 3, 5');
    assert.equal(inRuns([2, 4, 5]), '2, 4 to 5');
  });
});

describe('the screen a comment on the page itself was made on', () => {
  it('is another one when the view differs, or both the heading and the selected item do', () => {
    assert.equal(isOtherScreen({ view: 'orders' }, { view: 'stock' }), true);
    assert.equal(isOtherScreen({ view: 'orders' }, {}), true);
    assert.equal(isOtherScreen({ heading: 'orders', item: 'orders' }, { heading: 'stock', item: 'stock' }), true);
    assert.equal(isOtherScreen({ heading: 'orders', item: 'orders' }, { heading: 'open orders', item: 'orders' }), false, 'the agent edited the heading');
    assert.equal(isOtherScreen({ heading: 'orders' }, { heading: 'stock' }), false, 'nothing says it is not the same screen, renamed');
  });
});

describe('the names a translator has for languages', () => {
  const pairs = (source: string, target: string): string[] => pairsToAsk(source, target).map((p) => `${p.sourceLanguage} > ${p.targetLanguage}`);
  it('come first, and the page’s own after them', () => {
    assert.deepEqual(pairs('nb', 'zh-TW'), ['no > zh-Hant', 'nb > zh-TW']);
    assert.deepEqual(pairs('fr', 'zh-HK'), ['fr > zh-Hant', 'fr > zh-HK']);
    assert.deepEqual(pairs('fr', 'nb-NO'), ['fr > no', 'fr > nb-NO']);
  });
  it('are asked once when they are the page’s own', () => {
    assert.deepEqual(pairs('fr', 'en-US'), ['fr > en-US']);
    assert.deepEqual(pairs('zh', 'zh-CN'), ['zh > zh-CN']);
  });
  it('make one Norwegian of two codes', () => {
    assert.equal(comparable('nb-NO'), comparable('no'));
    assert.notEqual(comparable('nn'), comparable('no'));
  });
});
