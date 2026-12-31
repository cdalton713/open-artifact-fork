import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Block, blocksToMarkdown, isAtom, type MarkdownContext, numberedRuns, numberIn, onlySigns, parseMarkdown, underscoresStay } from '../src/index.ts';

let serial = 0;
const ids = { take: () => `p.${++serial}` };
const pasted: MarkdownContext = { lenient: true, keepDollars: true, pasted: 'line' };
const read = (text: string, context: MarkdownContext = pasted) => parseMarkdown(text, ids, {}, context);

const words = (block: Block): string => (block.inline ?? []).map(item => (isAtom(item) ? '\ufffc' : item.ch)).join('') + (block.children ?? []).map(words).join('');
/** The rows of the one table in `rows`, cell by cell, under a two-column head. */
const cells = (rows: string, context?: MarkdownContext) => read(`| a | b |\n| --- | --- |\n${rows}`, context)[0]!.children!.map(row => row.children!.map(words)).slice(1);
/** Each block as `type:words`, a list with its first number and its items apart. */
const shape = (text: string, context?: MarkdownContext) =>
  read(text, context).map(block => (block.type === 'list' ? `${block.attrs!.kind} ${block.attrs!.start ?? 1}: ${block.children!.map(words).join(' | ')}` : `${block.type}: ${words(block)}`));
const marked = (text: string, context?: MarkdownContext) => {
  const out: string[] = [];
  for (const item of read(text, context)[0]!.inline!) if (!isAtom(item)) for (const mark of Object.keys(item.marks ?? {})) out.push(`${mark}:${item.ch}`);
  return out.join(' ');
};

describe('a pasted table with bars nobody escaped', () => {
  it('keeps a row to the columns of its head, the rest as words of the last cell', () => {
    assert.deepEqual(cells('| p | q | r |'), [['p', 'q | r']]);
    assert.deepEqual(cells('| p | q | r |'), cells('| p | q \\| r |'));
    assert.deepEqual(cells('| p | q | r | s |'), [['p', 'q | r | s']]);
    assert.deepEqual(cells('| p | q | |'), [['p', 'q']]);
    assert.deepEqual(cells('| p |'), [['p', '']]);
  });

  it('takes the bar in code and in a link for a character', () => {
    for (const [row, escaped] of [
      ['| `x|y` | 2 |', '| `x\\|y` | 2 |'],
      ['| [t|u](https://z.co) | 3 |', '| [t\\|u](https://z.co) | 3 |'],
      ['| [t](https://z.co/a|b) | 3 |', '| [t](https://z.co/a\\|b) | 3 |'],
      ['| (a|b) | c |', '| (a\\|b) | c |'],
      ['| (a|b) c | d | e |', '| (a\\|b) c | d \\| e |'],
    ] as const)
      assert.deepEqual(cells(row), cells(escaped), row);
    assert.deepEqual(cells('| [t|u](https://z.co) | 3 |'), [['t|u', '3']]);
    assert.deepEqual(cells('| `x|y` | 2 |'), [['x|y', '2']]);
  });

  it('leaves the bars of a formula to the formula', () => {
    assert.deepEqual(cells('| $|x|$ | 2 |'), [['$|x|$', '2']]);
    assert.deepEqual(cells('| $|x|$ | 2 | 3 |'), [['$|x|$', '2 | 3']]);
  });

  it('asks three dashes a cell of the line under the head', () => {
    assert.equal(read('| a | b |\n|-|-|\n| p | q | r |')[0]!.children![1]!.children!.length, 3);
  });

  it('reads back what the page writes of a table', () => {
    const table = read('| a | b |\n| --- | --- |\n| `x\\|y` | p \\| q |\n| $\\|x\\|$ | (r\\|s) |', {});
    const written = blocksToMarkdown(table, {});
    assert.deepEqual(read(written).map(block => block.children!.map(row => row.children!.map(words))), read(written, { lenient: true, keepDollars: true }).map(block => block.children!.map(row => row.children!.map(words))));
  });

  it('is only for a paste', () => {
    assert.deepEqual(cells('| p | q | r |', {}), [['p', 'q', 'r']]);
  });
});

describe('a pasted name with underscores', () => {
  it('stays as it is', () => {
    assert.equal(marked('call __init__ and __foo__(self) and a_b_c'), '');
    assert.equal(words(read('call __init__ and __foo__(self) and a_b_c')[0]!), 'call __init__ and __foo__(self) and a_b_c');
    assert.equal(marked('plain **bold** and _it_ here'), 'bold:b bold:o bold:l bold:d italic:i italic:t');
    assert.equal(marked('__Note__ here'), 'bold:N bold:o bold:t bold:e');
  });

  it('is told by the name, or by what comes after it', () => {
    for (const name of ['init', 'name', 'getitem', 'setattr', 'pycache', 'dirname', 'proto']) assert.equal(underscoresStay(name, '', true), true, name);
    for (const after of ['(self)', '(cls, x)', '()', '.path', ' = 1', ' import a']) assert.equal(underscoresStay('foo', after, true), true, after);
    for (const after of ['', ' and', '(x)', '. Then', '=1']) assert.equal(underscoresStay('foo', after, true), false, after);
    assert.equal(underscoresStay('Foo', '()', true), false);
    assert.equal(underscoresStay('init', '', false), false);
    for (const after of ['é', '9', 'A']) assert.equal(underscoresStay('foo', after, false), true, after);
    assert.equal(underscoresStay('foo', '中', false), false);
  });

  it('or by holding nothing but signs', () => {
    for (const signs of ['.', ':', '年', '年3月', '.5.']) assert.equal(onlySigns(signs), true, signs);
    for (const said of ['5', '3.5', 'a', '年月', '5.', '']) assert.equal(onlySigns(said), false, said);
  });

  it('is only for a paste', () => {
    assert.equal(marked('call __init__ now', {}), 'bold:i bold:n bold:i bold:t');
    assert.equal(marked('__foo__(self)', {}), 'bold:f bold:o bold:o');
  });
});

describe('signs pasted inside code and names', () => {
  it('bold and italic underscores stand where a word begins', () => {
    for (const text of ['if name == "__main__":', '(__file__)', 'x=__file__', 'obj.__class__.__name__', 'snake_case_name and _x_y']) assert.equal(marked(text), '', text);
    assert.equal(marked('a _b_ c'), 'italic:b');
    assert.equal(marked('obj.__class__', {}).includes('bold:c'), true);
  });

  it('two equals signs mark nothing', () => {
    assert.equal(marked('a ==b== c'), '');
    assert.equal(marked('a ==b== c', {}), 'highlight:b');
  });
});

describe('blocks pasted right under words', () => {
  it('a table is a table', () => {
    const under = 'Results\n| a | b |\n| --- | --- |\n| 1 | 2 |';
    assert.deepEqual(shape(under), ['paragraph: Results', 'table: ab12']);
    assert.deepEqual(shape(under, {}).length, 1);
    assert.deepEqual(shape('Results | x\nmore'), ['paragraph: Results | x more']);
  });

  it('an item that begins with a date is one item', () => {
    const items = read('- 2026. 3. 5. meeting\n- 3. März party')[0]!;
    assert.deepEqual(items.children!.map(item => item.children!.map(child => `${child.type}: ${words(child)}`)), [['paragraph: 2026. 3. 5. meeting'], ['paragraph: 3. März party']]);
    assert.equal(read('- 1. one', {})[0]!.children![0]!.children!.some(child => child.type === 'list'), true);
  });

  it('an item that begins with a box keeps it as words, for the editor to draw', () => {
    assert.deepEqual(shape('1. [ ] a\n2. [x] b'), ['ordered 1: [ ] a | [x] b']);
    assert.equal(words(read('- [x] a\n- b')[0]!.children![0]!.children![0]!), '[x] a');
    assert.equal(read('- [x] a\n- b', {})[0]!.attrs!.kind, 'check');
  });
});

describe('pasted numbers that are dates', () => {
  const runs = (lines: [string, string][], into?: MarkdownContext['pasted'], beside?: string[]) =>
    numberedRuns(
      lines.map(([number, words]) => ({ number, words })),
      into,
      beside && new Set(beside),
    );

  it('tells a date from a thing to do', () => {
    for (const date of ['März', 'Jan. 2026', '3. 5.']) {
      assert.equal(runs([['1', date], ['1', date]]), null, date);
    }
    assert.deepEqual(runs([['1', 'Buy milk'], ['1', 'Buy eggs']]), [0]);
  });

  it('leaves them as lines', () => {
    assert.deepEqual(shape('2026. 3. 5. meeting'), ['paragraph: 2026. 3. 5. meeting']);
    assert.deepEqual(shape('3. März 2026'), ['paragraph: 3. März 2026']);
    assert.deepEqual(shape('3. März 2026\n3. März 2027'), ['paragraph: 3. März 2026', 'paragraph: 3. März 2027']);
    assert.deepEqual(shape('3. März 2026\n\n3. März 2027'), ['paragraph: 3. März 2026', 'paragraph: 3. März 2027']);
    assert.deepEqual(shape('Termine\n\n2026. 3. 5. meeting'), ['paragraph: Termine', 'paragraph: 2026. 3. 5. meeting']);
    assert.deepEqual(shape('1. Buy milk\n2. Buy eggs'), ['ordered 1: Buy milk | Buy eggs']);
    assert.deepEqual(shape('3. Buy milk\n4. Buy eggs'), ['ordered 3: Buy milk | Buy eggs']);
  });

  it('counts them where there is a line of something else', () => {
    assert.deepEqual(shape('Termine\n\n3. März **2026**'), ['paragraph: Termine', 'ordered 3: März 2026']);
    assert.deepEqual(shape('3. März 2026\n\nText\n\n5. März 2026'), ['ordered 3: März 2026', 'paragraph: Text', 'ordered 5: März 2026']);
    assert.deepEqual(shape('3. März\n4. März'), ['ordered 3: März | März']);
  });

  it('a paste of one line is no list, unless there is a link in it', () => {
    assert.deepEqual(shape('3. **Buy** milk'), ['paragraph: 3. Buy milk']);
    assert.deepEqual(shape('\n1. Buy `milk`\n'), ['paragraph: 1. Buy milk']);
    assert.deepEqual(shape('3. März [x](https://a.com)'), ['ordered 3: März x']);
    assert.deepEqual(shape('1. [x](./notes.md)'), ['paragraph: 1. [x](./notes.md)']);
    assert.deepEqual(shape('1. a ![x](https://a.com/x.png)'), ['paragraph: 1. a x']);
  });

  it('a 1 after a blank line starts a list of its own, and so does a number that doesn’t go on', () => {
    assert.deepEqual(shape('1. a\n\n1. b'), ['ordered 1: a', 'ordered 1: b']);
    assert.deepEqual(shape('1. a\n\n1. b\n2. c'), ['ordered 1: a', 'ordered 1: b | c']);
    assert.deepEqual(shape('3. a\n4. b\n\n1. c'), ['ordered 3: a | b', 'ordered 1: c']);
    assert.deepEqual(shape('1. a\n2. b\n\n2. c'), ['ordered 1: a | b', 'ordered 2: c']);
    assert.deepEqual(shape('3. a\n\n5. b'), ['paragraph: 3. a', 'paragraph: 5. b']);
    assert.deepEqual(shape('1. a\n\n0. b'), ['ordered 1: a', 'paragraph: 0. b']);
    assert.deepEqual(shape('1. a\n\n2. b'), ['ordered 1: a | b']);
  });

  it('counts a list only where its numbers go up by one', () => {
    assert.deepEqual(runs([['1', 'a'], ['2', 'b'], ['1', 'c'], ['2', 'd']]), [0, 2]);
    assert.equal(runs([['2', 'a'], ['3', 'b'], ['1', 'c']]), null);
    assert.equal(runs([['1', 'a'], ['3', 'b']]), null);
    assert.equal(runs([['0', 'a'], ['1', 'b']]), null);
    assert.equal(runs([['2147483648', 'a']]), null);
    assert.deepEqual(runs([['2147483647', 'a']]), [0]);
    assert.deepEqual(shape('1. a\n2. b\n1. c\n2. d'), ['ordered 1: a | b', 'ordered 1: c | d']);
    assert.deepEqual(shape('1. a\n3. b'), ['paragraph: 1. a', 'paragraph: 3. b']);
    assert.deepEqual(shape('1. a\n1. b\n1. c'), ['ordered 1: a | b | c']);
    assert.deepEqual(shape('1. a\n\n3. b'), ['ordered 1: a', 'ordered 3: b']);
    assert.deepEqual(shape('1. a\n\n2. b'), ['ordered 1: a | b']);
  });

  it('keeps what is under a line that is no item', () => {
    assert.deepEqual(shape('3. März\n   - Berlin\n3. März\n   - Wien'), ['paragraph: 3. März', 'bullet 1: Berlin', 'paragraph: 3. März', 'bullet 1: Wien']);
  });

  it('minds where the paste goes in', () => {
    assert.equal(runs([['3', 'Buy milk']], 'after-words'), null);
    assert.deepEqual(runs([['1', 'Buy milk']], 'after-words'), [0]);
    assert.equal(runs([['3', 'März Berlin'], ['4', 'März Wien']], 'bullets'), null);
    assert.deepEqual(runs([['3', 'März Berlin'], ['4', 'April Wien']], 'bullets'), [0]);
    assert.deepEqual(runs([['1', 'a'], ['2', 'b'], ['1', 'c'], ['2', 'd']], 'numbers'), [0]);
    assert.deepEqual(shape('3. a\n4. b', { ...pasted, pasted: 'after-words' }), ['paragraph: 3. a', 'paragraph: 4. b']);
    assert.deepEqual(shape('x\n\n3. a\n4. b', { ...pasted, pasted: 'after-words' }), ['paragraph: x', 'ordered 3: a | b']);
  });

  it('a year is a date unless a number next to it is there too', () => {
    assert.equal(runs([['2026', '3. 5. meeting']], undefined, ['2026']), null);
    assert.equal(runs([['2026', '3. 5.']], undefined, ['2026']), null);
    assert.equal(runs([['2026', '3.']], undefined, ['2026']), null);
    assert.equal(runs([['2026', 'március 5.']], undefined, ['2026']), null);
    assert.deepEqual(runs([['2026', '3. 5.']], undefined, ['2026', '2027']), [0]);
    assert.deepEqual(runs([['2026', 'Buy milk']], undefined, ['2026']), [0]);
  });

  it('is only for a paste', () => {
    assert.deepEqual(shape('3. März 2026', {}), ['ordered 3: März 2026']);
    assert.deepEqual(shape('1. a\n3. b', {}), ['ordered 1: a | b']);
  });
});

it('a number is written the way its list counts', () => {
  assert.deepEqual([1, 26, 27, 703].map(value => numberIn('a', value)), ['a', 'z', 'aa', 'aaa']);
  assert.deepEqual([4, 9, 14, 40, 1994].map(value => numberIn('I', value)), ['IV', 'IX', 'XIV', 'XL', 'MCMXCIV']);
  assert.deepEqual([numberIn('A', 3), numberIn('i', 3), numberIn(undefined, 3), numberIn('1', 3)], ['C', 'iii', '3', '3']);
});
