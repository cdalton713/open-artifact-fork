import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, LIMITS, nodeText, serializeNode, type ListNode, type SlideNode, type TextBoxNode } from '@openartifactsai/slides-core';
import { insertionOf, type Insertion, type PasteSpot } from '../src/lib/paste-in-text.ts';
import { blocksOfLines, lineText, linesAsText, PASTE_LIMITS, pastedAddress, type PasteLine } from '../src/lib/paste-lines.ts';
import { markdownRuns, markdownTable } from '../src/lib/paste-markdown.ts';
import { linesOfMarkup } from '../src/lib/paste-markup.ts';
import { nodeOfLines, partsOfPaste, stackOfParts } from '../src/lib/paste-parts.ts';
import { wordsOfPaste } from '../src/lib/paste-words.ts';
import { cellWords } from '../src/lib/table-paste.ts';

const words = (text: string, html = '', inItem = false): string | undefined => {
  const lines = wordsOfPaste(text, html, inItem);
  return lines && linesAsText(lines);
};
const marked = (text: string, inTable = false): string[] =>
  markdownRuns(text, inTable).map((run) => `${Object.keys(run.marks ?? {}).join('+')}:${run.text}`);

/** What `node` reads as after the slide is written and read again, without a complaint. */
function reread(node: SlideNode | undefined): SlideNode {
  assert.ok(node);
  const { slide, diagnostics } = compileSlide(`<section id="s">${serializeNode(node)}</section>`, { id: 's' });
  assert.deepEqual(diagnostics.filter((d) => d.level !== 'lint'), []);
  assert.equal(slide.children.length, 1);
  return slide.children[0]!;
}

describe('Markdown read as words', () => {
  it('reads emphasis, links and code', () => {
    assert.deepEqual(marked('a **b** and *c*'), [':a ', 'b:b', ': and ', 'i:c']);
    assert.deepEqual(marked('see [the site](https://example.org/a_(b)) now'), [':see ', 'href:the site', ': now']);
    assert.deepEqual(marked('run `a*b*c` twice'), [':run a*b*c twice']);
  });

  it('leaves stars that are not emphasis', () => {
    for (const text of ['2 * 3 * 4', 'src/**/*.ts', 'a* b* c']) assert.deepEqual(marked(text), [`:${text}`]);
  });

  it('reads lists, headings and links as what they are', () => {
    const lines = wordsOfPaste('## Plan\n\n- **one**\n  - two\n- [three](https://example.org)\n\n1. first\n2. second', '');
    assert.ok(lines);
    assert.equal(linesAsText(lines), 'Plan\n\u2022 one\n  \u2022 two\n\u2022 three\n1. first\n2. second');
    assert.deepEqual(lines[0]!.runs, [{ text: 'Plan', marks: { b: true } }]);
    assert.equal(lines[3]!.runs[0]!.marks?.href, 'https://example.org');
  });

  it('reads plain lists of two items or more, and nothing in plain words', () => {
    assert.equal(words('- one\n- two'), '\u2022 one\n\u2022 two');
    for (const text of ['one\ntwo', '- one', 'a - b', '3.5 percent']) assert.equal(words(text), undefined);
  });

  it('reads nothing past the limits', () => {
    const list = (count: number): string => Array.from({ length: count }, (_, i) => `- item ${i}`).join('\n');
    assert.equal(wordsOfPaste(list(PASTE_LIMITS.lines), '')?.length, PASTE_LIMITS.lines);
    assert.equal(wordsOfPaste(list(PASTE_LIMITS.lines + 1), ''), undefined);
    assert.equal(wordsOfPaste(`- a\n- ${'b'.repeat(PASTE_LIMITS.text)}`, ''), undefined);
    assert.equal(wordsOfPaste('a', `<b>a</b>${' '.repeat(PASTE_LIMITS.html)}`), undefined);
  });

  it('keeps web addresses only', () => {
    assert.equal(pastedAddress('https://example.org/a'), 'https://example.org/a');
    assert.equal(pastedAddress('javascript:alert(1)'), undefined);
  });

  it('reads tables with the alignment of their rule', () => {
    const table = markdownTable(['| **Name** | N |', '|:-:|--:|', '| `a\\|b` | [x\\|y](https://example.org) |']);
    assert.ok(table);
    assert.deepEqual(table.align, ['center', 'right']);
    assert.deepEqual(table.rows.map((row) => row.map((runs) => runs.map((run) => run.text).join(''))), [['Name', 'N'], ['a|b', 'x|y']]);
    assert.equal(table.rows[0]![0]![0]!.marks, undefined);
    assert.equal(markdownTable(['| a |', '|---|', '| b |']), undefined);
    assert.equal(markdownTable(['| a | b |', '|---|', '| c | d |']), undefined);
  });
});

describe('web markup read as words', () => {
  it('reads marks, links and nested lists', () => {
    const html = '<p>Hi <b>all</b></p><ul><li>one<ul><li><a href="https://example.org">two</a></li></ul></li><li>three</li></ul>';
    const lines = wordsOfPaste('Hi all\n\none\ntwo\nthree', html);
    assert.ok(lines);
    assert.equal(linesAsText(lines.filter((line) => line.runs.length)), 'Hi all\n\u2022 one\n  \u2022 two\n\u2022 three');
    assert.deepEqual(lines[0]!.runs, [{ text: 'Hi ' }, { text: 'all', marks: { b: true } }]);
  });

  it('counts lists down, from their start, and in each level', () => {
    const shown = (html: string): number[] => linesOfMarkup(html, false).lines.map((line) => line.number ?? 0);
    assert.deepEqual(shown('<ol reversed><li>a</li><li>b</li><li>c</li></ol>'), [3, 2, 1]);
    assert.deepEqual(shown('<ol reversed start="9"><li>a</li><li>b</li></ol>'), [9, 8]);
    assert.deepEqual(shown('<ol start="3"><li>a<ol><li>x</li></ol></li><li>b</li></ol>'), [3, 1, 4]);
    assert.deepEqual(shown('<ol reversed><li>a<ol><li>x</li><li>y</li></ol></li><li>b</li></ol>'), [2, 1, 2, 1]);
    assert.deepEqual(shown('<ol><li>a<ol reversed><li>x</li><li>y</li></ol></li><li>b</li></ol>'), [1, 2, 1, 2]);
  });

  it('raises numbers the plain text has flat', () => {
    assert.equal(words('x10', 'x<sup>10</sup>'), 'x\u00b9\u2070');
    assert.equal(words('hello', 'hello'), undefined);
    assert.equal(words('10\u2075', '10<sup>5</sup>'), undefined);
    assert.equal(words('105', '10<sup>5</sup>'), '10\u2075');
    assert.equal(words('1st', '1<sup>st</sup>'), undefined);
  });

  it('keeps raised numbers and blank lines through a copied page', () => {
    const lines = wordsOfPaste('Area m\u00b2\n\nLine two\n\nLine three', '<p>Area m<sup>2</sup></p><p><br></p><p><b>Line two</b></p><p><br></p><p>Line three</p>');
    assert.ok(lines);
    assert.deepEqual(lines.map(lineText), ['Area m\u00b2', '', 'Line two', '', 'Line three']);
  });

  it('is left alone when the markup says something else than the text', () => {
    assert.equal(wordsOfPaste('one two', '<b>three</b>'), undefined);
  });
});

describe('pasted words on a slide', () => {
  const numbered = (...numbers: number[]): PasteLine[] => numbers.map((number, i) => ({ runs: [{ text: `item ${i}` }], list: 'ol', number }));

  it('makes a list count down from its first number', () => {
    const lines = wordsOfPaste('3. \u7532\n2. \u4e59\n1. \u4e19', '');
    const node = reread(nodeOfLines(lines ?? [])) as ListNode;
    assert.equal(node.kind, 'list');
    assert.equal(node.tag, 'ol');
    assert.equal(node.reversed, true);
    assert.equal(node.start, undefined);
    assert.deepEqual(node.items.map((item) => nodeText({ kind: 'text', tag: 'p', style: {}, runs: item.runs })), ['\u7532', '\u4e59', '\u4e19']);
  });

  it('starts a list at another number', () => {
    const up = reread(nodeOfLines(numbered(4, 5, 6))) as ListNode;
    assert.deepEqual([up.kind, up.start, up.reversed], ['list', 4, undefined]);
    const down = reread(nodeOfLines(numbered(9, 8))) as ListNode;
    assert.deepEqual([down.kind, down.start, down.reversed], ['list', 9, true]);
  });

  it('writes numbers a list would not show into the words', () => {
    const blocks = blocksOfLines(numbered(2, 5, 1), { ownList: true });
    assert.deepEqual(blocks?.map((block) => block.kind === 'text' && nodeText(block)), ['2. item 0', '5. item 1', '1. item 2']);
    const inBox = blocksOfLines(numbered(3, 2, 1));
    assert.deepEqual(inBox?.map((block) => block.kind === 'text' && nodeText(block)), ['3. item 0', '2. item 1', '1. item 2']);
  });

  it('writes every shape so that it reads back the same', () => {
    const text = '# Plan\n\nWe **ship** on [Monday](https://example.org).\n\n- one\n  1. first\n  2. second\n- two\n\n1. a\n2. b';
    const made = nodeOfLines(wordsOfPaste(text, '') ?? []) as TextBoxNode;
    const again = reread(made) as TextBoxNode;
    assert.equal(again.kind, 'textbox');
    assert.deepEqual(again.blocks, made.blocks);
    const struck = nodeOfLines(wordsOfPaste('old new', '<p><s>old</s> new</p>') ?? []) as TextBoxNode;
    assert.deepEqual((reread(struck) as TextBoxNode).blocks, struck.blocks);
    assert.match(serializeNode(struck), /text-decoration-line:line-through/);
  });

  it('refuses words too long for one element', () => {
    const long = 'x'.repeat(LIMITS.textChars / 2 + 1);
    assert.equal(nodeOfLines([{ runs: [{ text: long }], list: 'ul' }, { runs: [{ text: long }], list: 'ul' }]), undefined);
  });
});

describe('words and tables pasted together', () => {
  const shape = (text: string, html = ''): unknown => {
    const parts = partsOfPaste(text, html);
    return Array.isArray(parts) ? parts.map((part) => ('table' in part ? cellWords(part.table) : linesAsText(part.lines))) : parts;
  };

  it('splits Markdown at its tables', () => {
    assert.deepEqual(shape('Intro\n\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- x\n- y'), ['Intro', [['a', 'b'], ['1', '2']], '\u2022 x\n\u2022 y']);
    assert.equal(shape('| a | b |\n|---|---|\n| 1 | 2 |'), undefined);
    assert.equal(shape('a | b\nand more'), undefined);
    const table = '| a | b |\n|---|---|\n| 1 | 2 |';
    assert.equal((shape(Array(PASTE_LIMITS.tables).fill(table).join('\n\n')) as unknown[]).length, PASTE_LIMITS.tables);
    assert.equal(shape(Array(PASTE_LIMITS.tables + 1).fill(table).join('\n\n')), undefined);
    assert.equal(shape(`Intro\n| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(100)}`), 'over');
  });

  it('splits a copied page at its tables', () => {
    const html = '<p>Intro</p><table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table><ol><li>x</li><li>y</li></ol>';
    assert.deepEqual(shape('Intro\na\tb\n1\t2\nx\ny', html), ['Intro', [['a', 'b'], ['1', '2']], '1. x\n2. y']);
    assert.equal(shape('Intro\na\tb\n1\t3\nx\ny', html), undefined);
  });

  it('puts them one under another without a fixed height', () => {
    const parts = partsOfPaste('Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd', '');
    assert.ok(Array.isArray(parts));
    const stack = reread(stackOfParts(parts));
    assert.ok(stack.kind === 'box');
    assert.deepEqual(stack.children.map((child) => child.kind), ['textbox', 'table', 'textbox']);
    assert.equal(stack.style['flex-direction'], 'column');
    assert.equal(stack.style.height, undefined);
    assert.equal(stack.children[0]!.style['font-size'], '40px');
  });

  it('takes smaller type when there is more', () => {
    const row = '| some words | other words |\n';
    const parts = partsOfPaste(`Intro\n\n| a | b |\n|---|---|\n${row.repeat(30)}`, '');
    assert.ok(Array.isArray(parts));
    const stack = stackOfParts(parts);
    assert.ok(stack?.kind === 'box');
    assert.equal(stack.children[0]!.style['font-size'], '24px');
    assert.equal(stack.style.top, '64px');
  });
});

describe('words pasted at a caret', () => {
  const at = (spot: PasteSpot, text: string, html = ''): Insertion | undefined => {
    const lines = wordsOfPaste(text, html, spot.kind === 'item');
    assert.ok(lines);
    return insertionOf(lines, spot);
  };
  const item = (empty: boolean, level = 0, tag: 'ul' | 'ol' = 'ul'): PasteSpot => ({ kind: 'item', tag, level, empty });

  it('makes blocks where blocks can stand', () => {
    assert.deepEqual(at({ kind: 'block' }, '- **one**\n- two'), { html: '<ul style=""><li><b>one</b></li><li>two</li></ul>' });
    assert.deepEqual(at({ kind: 'block' }, 'a **b** c'), { html: 'a <b>b</b> c' });
  });

  it('writes the markers out where only words can', () => {
    assert.deepEqual(at({ kind: 'words' }, '- **one**\n- two'), { html: '\u2022 <b>one</b><br>\u2022 two' });
  });

  it('adds the items to the list the caret is in, at its level', () => {
    assert.deepEqual(at(item(false), '- one\n- two'), { text: 'one\ntwo' });
    assert.deepEqual(at(item(true, 0, 'ol'), '- one\n- two'), { html: '<ol style=""><li>one</li><li>two</li></ol>' });
    const nested = at(item(false, 1), '- **one**\n  - two');
    assert.ok(nested && 'html' in nested);
    assert.deepEqual([...nested.html.matchAll(/data-level="(\d)"/g)].map((match) => match[1]), ['1', '2']);
  });

  it('keeps every space', () => {
    assert.deepEqual(insertionOf([{ runs: [{ text: 'a  b   c', marks: { b: true } }] }], { kind: 'block' }), { html: '<b>a &nbsp;b &nbsp;&nbsp;c</b>' });
  });
});
