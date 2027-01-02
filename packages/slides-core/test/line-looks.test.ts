import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alignLines, compileSlide, lineAligns, lineSpaceAbove, parseLineSpaces, patchNodeStyle, serializeLineSpaces, type ListNode, type TableNode, type TextBoxNode, type TextNode } from '../src/index.ts';

const slideOf = (body: string) => compileSlide(`<section id="a">${body}</section>`, { id: 'a', lints: false }).slide;
const first = <N extends TextNode | ListNode | TextBoxNode>(body: string) => slideOf(body).children[0] as N;

describe('the space between lines', () => {
  it('is kept to two decimals, with equal ones at the end written once', () => {
    const again = (raw: string) => serializeLineSpaces(parseLineSpaces(raw)!);
    assert.equal(again('1.23456 1 1'), '1.23 1');
    assert.equal(again('2 2 2'), '2');
    assert.equal(again('1 2 1'), '1 2 1');
  });

  it('stays within 256 px either way, one by one', () => {
    assert.deepEqual(parseLineSpaces('10000 -10000 -12.346'), [256, -256, -12.35]);
    assert.equal(parseLineSpaces('12 wide'), undefined);
  });

  it('holds for every line after the last one named', () => {
    assert.deepEqual([0, 1, 2, 3].map((line) => lineSpaceAbove([12, 24], line)), [undefined, 24, 24, 24]);
    assert.equal(lineSpaceAbove([16], 1), 16);
    assert.equal(lineSpaceAbove(undefined, 1), undefined);
  });
});

describe('a line height for a whole text', () => {
  it('replaces the ones of its lines and keeps the rest of their looks', () => {
    const slide = slideOf('<p data-lines="line:2; align:center | line:3">a<br>b</p>');
    const node = patchNodeStyle(slide, [0], { 'line-height': '1.1' }).children[0] as TextNode;
    assert.deepEqual(node.lineLooks, [{ align: 'center' }, null]);
    assert.equal(node.style['line-height'], '1.1');
    const only = patchNodeStyle(slideOf('<p data-lines="line:2">a</p>'), [0], { 'line-height': undefined }).children[0] as TextNode;
    assert.equal(only.lineLooks, undefined);
    assert.deepEqual((patchNodeStyle(slide, [0], { color: '#112233' }).children[0] as TextNode).lineLooks, (slide.children[0] as TextNode).lineLooks);
  });

  it('reaches lists, the blocks of a text box, and cells', () => {
    const list = patchNodeStyle(slideOf('<ul data-lines="line:2"><li>a</li></ul>'), [0], { 'line-height': '1' }).children[0] as ListNode;
    assert.equal(list.lineLooks, undefined);
    const box = patchNodeStyle(slideOf('<div data-text><p data-lines="line:2">a</p></div>'), [0], { 'line-height': '1' }).children[0] as TextBoxNode;
    assert.equal(box.blocks[0]!.lineLooks, undefined);
    const table = patchNodeStyle(slideOf('<table><tr><td data-lines="line:2; shift:40">a</td></tr></table>'), [0], { 'line-height': '1' }).children[0] as TableNode;
    assert.deepEqual(table.rows[0]!.cells[0]!.lineLooks, [{ shift: 40 }]);
  });
});

describe('the alignment of some lines', () => {
  const three = first<TextNode>('<p>a<br>b<br>c</p>');

  it('changes the chosen lines alone', () => {
    const one = alignLines(three, 'center', [1, 1]);
    assert.deepEqual(one.lineLooks, [null, { align: 'center' }, null]);
    assert.equal(one.style['text-align'], undefined);
    assert.deepEqual(lineAligns(one), ['left', 'center', 'left']);
  });

  it('goes on the whole text once every line has it', () => {
    const all = alignLines(alignLines(alignLines(three, 'center', [1, 1]), 'center', [0, 0]), 'center', [2, 2]);
    assert.equal(all.style['text-align'], 'center');
    assert.equal(all.lineLooks, undefined);
    assert.deepEqual(alignLines(all, 'left').style, {});
    assert.deepEqual(alignLines(all, 'left', undefined, { spelled: true }).style, { 'text-align': 'left' });
  });

  it('keeps the other looks of the lines, and a line can go against the text', () => {
    const shifted = first<TextNode>('<p style="text-align:center" data-lines="shift:40">a<br>b</p>');
    const back = alignLines(shifted, 'left', [0, 0]);
    assert.deepEqual(back.lineLooks, [{ shift: 40, align: 'start' }, null]);
    assert.deepEqual(lineAligns(back), ['left', 'center']);
    assert.deepEqual(alignLines(back, 'center', [0, 0]).lineLooks, [{ shift: 40 }, null]);
  });

  it('counts each item of a list as a line, and the lines of every block of a text box', () => {
    assert.deepEqual(alignLines(first<ListNode>('<ul><li>a<br>b</li><li>c</li></ul>'), 'right', [1, 1]).lineLooks, [null, { align: 'end' }]);
    const box = first<TextBoxNode>('<div data-text><p>a<br>b</p><ul><li>c</li></ul></div>');
    assert.deepEqual(alignLines(box, 'center', [2, 2]).lineLooks, [null, null, { align: 'center' }]);
  });

  it('stores the side a line starts on, whichever way the writing goes', () => {
    assert.deepEqual(alignLines(three, 'right', [1, 1], { rtl: true }).lineLooks, undefined);
    assert.deepEqual(alignLines(three, 'left', [1, 1], { rtl: true }).lineLooks, [null, { align: 'end' }, null]);
    assert.deepEqual(lineAligns(three, true), ['right', 'right', 'right']);
  });
});
