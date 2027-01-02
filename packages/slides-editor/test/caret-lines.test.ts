import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { alignLines, type TextNode } from '@openartifactsai/slides-core';
import type { TextTree } from '../src/lib/caret-offset.ts';
import { keptLines, touchedLines } from '../src/lib/caret-lines.ts';

const text = (value: string): TextTree => ({ nodeName: '#text', nodeValue: value, childNodes: [] });
const el = (nodeName: string, ...childNodes: TextTree[]): TextTree => ({ nodeName, nodeValue: null, childNodes });
const br = (): TextTree => el('BR');

describe('the lines a selection touches', () => {
  const [one, two, three] = [text('one'), text('two'), text('three')];
  const root = el('P', one, br(), two, br(), three);

  it('is the line of the caret, also where the line starts or ends', () => {
    assert.deepEqual(touchedLines(root, [two, 1], [two, 1]), { words: ['one', 'two', 'three'], touched: [1, 1] });
    assert.deepEqual(touchedLines(root, [two, 0], [two, 0]).touched, [1, 1]);
    assert.deepEqual(touchedLines(root, [one, 3], [one, 3]).touched, [0, 0]);
    assert.deepEqual(touchedLines(root, [root, 2], [root, 2]).touched, [1, 1]);
  });

  it('leaves out the line a selection ends in front of', () => {
    assert.deepEqual(touchedLines(root, [one, 1], [two, 0]).touched, [0, 0]);
    assert.deepEqual(touchedLines(root, [one, 1], [two, 1]).touched, [0, 1]);
    assert.deepEqual(touchedLines(root, [one, 3], [two, 0]).touched, [0, 0]);
    assert.deepEqual(touchedLines(root, [root, 0], [root, 5]).touched, [0, 2]);
  });

  it('counts blocks, blank lines and the break that only holds a line open', () => {
    const [a, b] = [text('a'), text('b')];
    const blank = el('DIV', br());
    const typed = el('P', el('DIV', a), blank, el('DIV', b, br()));
    assert.deepEqual(touchedLines(typed, [blank, 0], [blank, 0]), { words: ['a', '', 'b'], touched: [1, 1] });
    assert.deepEqual(touchedLines(typed, [b, 1], [typed, 3]).touched, [2, 2]);
    const open = el('P', a, br(), br());
    assert.deepEqual(touchedLines(open, [open, 2], [open, 2]), { words: ['a', ''], touched: [1, 1] });
    assert.deepEqual(touchedLines(el('P', a, br()), [a, 1], [a, 1]).words, ['a']);
  });

  it('takes an item of a list as one line, breaks and all', () => {
    const [first, second, next] = [text('charlie'), text('delta'), text('echo')];
    const hollow = el('LI', br());
    const list = el('UL', el('LI', first, br(), el('B', second)), hollow, el('LI', next));
    assert.deepEqual(touchedLines(list, [second, 2], [second, 2]).touched, [0, 0]);
    assert.deepEqual(touchedLines(list, [hollow, 0], [next, 1]).touched, [1, 2]);
    assert.equal(touchedLines(list, [next, 0], [next, 0]).words.length, 3);
    const box = el('DIV', el('H2', text('title')), list);
    assert.deepEqual(touchedLines(box, [next, 4], [next, 4]).touched, [3, 3]);
  });

  it('is nothing for a selection elsewhere', () => {
    assert.equal(touchedLines(root, [text('x'), 0], [text('x'), 0]).touched, null);
  });
});

describe('lines drawn and lines kept', () => {
  it('counts a blank line that is not kept with the line above', () => {
    assert.deepEqual(keptLines(['a', '', 'b'], ['a', '', 'b'], [1, 2]), [1, 2]);
    assert.deepEqual(keptLines(['', 'a', 'b'], ['a', 'b'], [0, 1]), [0, 0]);
    assert.deepEqual(keptLines(['a', '', 'b'], ['a', 'b'], [1, 2]), [0, 1]);
  });

  it('puts the line of the caret on another side', () => {
    const node: TextNode = { kind: 'text', tag: 'p', style: {}, runs: [{ text: 'one\ntwo\nthree' }] };
    const [one, two] = [text('one'), text('two')];
    const root = el('P', one, br(), two, br(), text('three'));
    const caret = touchedLines(root, [two, 1], [two, 1]).touched!;
    assert.deepEqual(alignLines(node, 'center', caret).lineLooks, [null, { align: 'center' }, null]);
    const ending = touchedLines(root, [one, 1], [two, 0]).touched!;
    assert.deepEqual(alignLines(node, 'center', ending).lineLooks, [{ align: 'center' }, null, null]);
  });
});
