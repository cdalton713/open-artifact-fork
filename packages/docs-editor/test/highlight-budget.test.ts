import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import hljs from 'highlight.js/lib/core';
import { EditorState } from 'prosemirror-state';
import { countedGrammar, piecesAllowed, piecesIn, readingAllowed, timeAllowed, withinBudget } from '../src/code/highlight-budget.ts';
import { highlightOf, highlightPlugin } from '../src/code/highlight-plugin.ts';
import { highlight, loadGrammar } from '../src/code/highlight.ts';
import { schema } from '../src/editor/schema.ts';

/** Each open one nests in the last, so the pieces grow with the square of the length. */
const NESTED = '`${'.repeat(3000);
/** Read through to its end from every bracket, when nothing closes them. */
const OPEN_LINKS = '[a]('.repeat(3000);

describe('how long a block may take to highlight', () => {
  it('allows half a second, and more for a long block', () => {
    assert.equal(timeAllowed(4000), 600);
    assert.equal(timeAllowed(20_000), 1000);
  });

  it('allows a short block more reading and pieces for each character than a long one', () => {
    assert.equal(readingAllowed(100), 250_000);
    assert.equal(readingAllowed(100_000), 29_000_000);
    assert.equal(piecesAllowed(100), 10_000);
    assert.equal(piecesAllowed(100_000), 2_200_000);
  });

  it('counts a stretch of text once for every span around it', () => {
    assert.equal(piecesIn('plain'), 0);
    assert.equal(piecesIn('a<span class="x">b<span class="y">c</span>d</span>e'), 4);
  });

  const reader = hljs.newInstance();
  reader.registerLanguage('back', countedGrammar(() => ({ contains: [{ begin: /a/, 'on:begin': (_match, response) => response.ignoreMatch() }, { match: /z/, scope: 'end' }] })));
  const back = (code: string, now?: () => number) => withinBudget(code.length, () => reader.highlight(code, { language: 'back' }).value, now);

  it('gives up on a block read over and over', () => {
    assert.equal(back('aaaz', () => 0), 'aaa<span class="hljs-end">z</span>');
    assert.equal(back('a'.repeat(6000), () => 0), null);
  });

  it('gives up when the time is up', () => {
    let time = 0;
    assert.ok(back(`${'b'.repeat(6000)}z`, () => time));
    assert.equal(back(`${'b'.repeat(6000)}az`, () => (time += 10_000)), null);
  });

  it('highlights as before after giving up', () => {
    assert.equal(back('a'.repeat(6000), () => 0), null);
    assert.equal(back('az', () => 0), 'a<span class="hljs-end">z</span>');
  });
});

describe('a block that is too much to highlight', () => {
  it('shows without colours', async () => {
    assert.ok(await loadGrammar('typescript'));
    assert.deepEqual(highlight(NESTED, 'typescript'), { ranges: [], detected: null, tooMuch: true });
    assert.ok(highlight('const a = 1;', 'typescript')!.ranges.length > 0);
  });

  it('is not made of brackets left open in Markdown', async () => {
    assert.ok(await loadGrammar('markdown'));
    const started = performance.now();
    highlight(OPEN_LINKS, 'markdown');
    assert.ok(performance.now() - started < 1500);
    const code = '[one](https://a.b/c) [two](/d "e") [three][four] [](x)';
    const links = highlight(code, 'markdown')!.ranges.map(range => [code.slice(range.from, range.to), range.classes]);
    assert.deepEqual(links, [
      ['one', 'hljs-string'],
      ['https://a.b/c', 'hljs-link'],
      ['two', 'hljs-string'],
      ['/d "e"', 'hljs-link'],
      ['three', 'hljs-string'],
      ['four', 'hljs-symbol'],
      ['x', 'hljs-link'],
    ]);
  });

  it('is left plain while it is typed in, and tried again as another language', async () => {
    assert.ok(await loadGrammar('typescript'));
    const block = schema.nodes.codeBlock!.create({ language: 'typescript' }, schema.text(NESTED));
    const state = EditorState.create({ doc: schema.nodes.doc!.create(null, [schema.nodes.paragraph!.create(null, schema.text('Above')), block]), plugins: [highlightPlugin()] });
    const before = highlightOf(block);
    assert.equal(before?.tooMuch, true);
    const typed = state.apply(state.tr.insertText('More ', 1).insertText('x', 20));
    assert.equal(typed.doc.child(1).textContent.length, NESTED.length + 1);
    assert.equal(highlightOf(typed.doc.child(1)), before);
    const plain = typed.apply(typed.tr.setNodeMarkup(typed.doc.child(0).nodeSize, null, { ...block.attrs, language: 'javascript' }));
    assert.notEqual(highlightOf(plain.doc.child(1)), before);
  });
});
