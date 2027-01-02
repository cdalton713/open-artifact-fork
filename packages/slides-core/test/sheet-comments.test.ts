import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSlidesProject, newDeckIndex, parseStylesheet, serializeDeckIndex, undeclaredNames } from '../src/index.ts';

const SIZE = { width: 1920, height: 1080 };
const rulesOf = (css: string) => parseStylesheet(css, SIZE).rules.map((rule) => rule.selectors.map((s) => s.text).join());

describe('comments in a stylesheet', () => {
  it('reads "/*" in a string as text', () => {
    const css = '.a::before{content:"/*"} .b{color:#f00} /* x */\n.c{color:#0f0}';
    const { rules, drops } = parseStylesheet(css, SIZE);
    assert.deepEqual(rules.slice(-2).map((r) => [r.line, r.declarations[0]!.value]), [[1, '#f00'], [2, '#0f0']]);
    assert.deepEqual(drops, []);
  });

  it('reads "/*" in an unquoted address as text, and in what only looks like one as a comment', () => {
    assert.equal(rulesOf('.a{background:url(data:image/svg+xml,/*x)}\n.b{color:#f00}').length, 2);
    assert.equal(rulesOf('.a{background:url( "data:/*x" )}\n.b{color:#f00}').length, 2);
    assert.deepEqual(rulesOf('.a{--x:my-url(/*x)} .b{color:#f00}*/1)} .c{color:#0f0}'), ['.a', '.c']);
  });

  it('skips an escaped quote and drops an unclosed comment to the end', () => {
    assert.equal(rulesOf('.a::before{content:"\\"/*"} .b{color:#f00}').length, 2);
    assert.equal(rulesOf('.a{color:#f00} /* .b{color:#0f0}').length, 1);
  });

  it('still finds the colors a sheet leaves to the installed systems', () => {
    assert.deepEqual(undeclaredNames('.a::before{content:"/*"} .t{color:var(--accent)} /* x */'), ['accent']);
    assert.deepEqual(undeclaredNames('.a{background:url(data:image/svg+xml,/*x)} .t{color:var(--accent)}'), ['accent']);
    assert.deepEqual(undeclaredNames('.t{color:var(--accent);border-color:var( --line )} .u{color:var(--ink, #000)} .v{--line:#ccc} /* var(--gone) */'), ['accent']);
  });
});

describe('the check of a deck with installed systems', () => {
  const system = (namespace: string) => ({ title: namespace, namespace, artifact: '', version: null, copiedAt: '' });
  const index = { ...newDeckIndex('Deck', new Date(0), { source: true }), order: ['s'], designSystems: [system('a'), system('broken'), system('gone'), system('b')] };
  const files = new Map([
    ['deck.json', serializeDeckIndex(index)],
    ['deck.css', '.t{color:var(--accent);font-size:40px} section{background:#ffffff}'],
    ['ds/a/tokens.json', '#ffffff'],
    ['ds/broken/tokens.json', ''],
    ['ds/b/tokens.json', '#111111'],
    ['slides/s.html', '<section id="s"><p class="t">Hello</p></section>'],
  ]);
  const readTokens = (text: string) => {
    if (!text) throw new Error('no tokens');
    return { themes: [{ id: 'light' }], colors: [{ name: 'accent', resolved: { light: text } }] };
  };
  const contrast = (given: ReadonlyMap<string, string>, options = {}) => checkSlidesProject(given, options).filter((found) => /contrast/i.test(found.message)).length;

  it('reads its slides in the color of the first system that has one', () => {
    assert.equal(contrast(files), 0);
    assert.equal(contrast(files, { readTokens }), 1);
    assert.equal(contrast(new Map(files).set('ds/a/tokens.json', ''), { readTokens }), 0);
  });
});
