import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type SlideNode } from '@openartifactsai/slides-core';
import { keepSpaces, linesMarkup, linesOfNode, listItemNumber, readyToCopy } from '../src/lib/copy-words.ts';
import { linesAsText } from '../src/lib/paste-lines.ts';
import { runsForCopy } from '../src/lib/raised-digits.ts';
import { copyMarkup, copyText } from '../src/lib/table-paste.ts';

const nodes = (html: string): SlideNode[] => compileSlide(`<section id="a">${html}</section>`).slide.children;
const node = (html: string): SlideNode => nodes(html)[0]!;
const markup = (html: string): string => copyMarkup(nodes(html), false);

describe('text copied out of a slide', () => {
  it('raises a number over a number, and leaves a unit as it is', () => {
    const raised = (before: string, digits: string): string => runsForCopy([{ text: before }, { text: digits, marks: { sup: true } }]).map((run) => run.text).join('');
    assert.equal(raised('10', '5'), '10\u2075');
    assert.equal(raised('10', '\u22123'), '10\u207b\u00b3');
    assert.equal(raised('10', '1, 2'), '10\u00b9, \u00b2');
    assert.equal(raised('m', '2'), 'm2');
    assert.equal(raised('10', 'th'), '10th');
    assert.equal(raised('', '5'), '5');
  });

  it('writes the numbers a list shows and an item on one line', () => {
    assert.equal(copyText(node('<ol start="5" reversed><li>a<br>b</li><li>c 10<sup>5</sup></li></ol>')), '5. a b\n4. c 10\u2075');
    assert.equal(copyText(node('<ol reversed><li>a</li><li>b</li><li>c</li></ol>')), '3. a\n2. b\n1. c');
    assert.equal(copyText(node('<ul><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ul>')), '\u2022 a\n  1. b\n  2. c\n\u2022 d');
    assert.equal(copyText(node('<div data-text style="position:absolute;left:0;top:0;width:400px"><h2>T</h2><ol><li>a</li></ol><p>x<br>y</p></div>')), 'T\n1. a\nx\ny');
  });

  it('raises numbers in table cells', () => {
    assert.equal(copyText(node('<table><tr><td>10<sup>5</sup></td><td>m<sup>2</sup></td></tr></table>')), '10\u2075\tm2');
    assert.match(markup('<table><tr><td>10<sup>5</sup></td><td>m<sup>2</sup></td></tr></table>'), /10\u2075<[\s\S]*m<sup>2<\/sup>/);
  });

  it('keeps lines, headings, nested lists and marks in markup', () => {
    assert.equal(markup('<p>x<br>y</p>'), '<p>x</p><p>y</p>');
    assert.equal(markup('<ol start="4"><li>a<ul><li><b>b</b></li></ul></li><li>c</li></ol>'), '<ol start="4"><li>a<ul><li><b>b</b></li></ul></li><li>c</li></ol>');
    assert.equal(markup('<ol reversed><li>a</li><li>b</li></ol>'), '<ol start="2"><li>a</li><li value="1">b</li></ol>');
    assert.equal(
      markup('<p><a href="https://example.org/?a=1&amp;b=2">one <i>two</i></a> H<sub>2</sub>O &lt;</p>'),
      '<p><a href="https://example.org/?a=1&amp;b=2">one <i>two</i></a> H<sub>2</sub>O &lt;</p>',
    );
    assert.equal(markup('<p><span data-words style="text-decoration-line:line-through">old</span> new</p>'), '<p><s>old</s> new</p>');
  });

  it('keeps blank lines only between words', () => {
    const lines = ['', 'a', '', 'b', ''].map((text) => ({ runs: text ? [{ text }] : [] }));
    assert.equal(linesMarkup(lines), '<p>a</p><p><br></p><p>b</p>');
    assert.equal(linesAsText(lines), '\na\n\nb\n');
  });

  it('keeps every space, in tables too', () => {
    assert.equal(keepSpaces('<p>a   b</p>'), '<p>a &nbsp;&nbsp;b</p>');
    assert.equal(keepSpaces('<p>a b</p>'), '<p>a b</p>');
    const spaced: SlideNode[] = [
      { kind: 'text', tag: 'h2', style: {}, runs: [{ text: 'a   b' }] },
      { kind: 'table', style: {}, rows: [{ style: {}, cells: [{ tag: 'td', runs: [{ text: 'c   d' }], style: {} }, { tag: 'td', runs: [{ text: 'e' }], style: {} }] }] },
    ];
    assert.match(copyMarkup(spaced, false), /^<h2>a &nbsp;&nbsp;b<\/h2><table[\s\S]*<td>c &nbsp;&nbsp;d<\/td>/);
  });

  it('puts the words between tables in lines of their own', () => {
    const mixed = markup('<h1>T</h1><table><tr><td>a</td><td>b</td></tr></table><p>x<br>y</p>');
    assert.match(mixed, /^<h1>T<\/h1><table[\s\S]*<\/table>\s*<p>x<\/p><p>y<\/p>$/);
  });

  it('reads a shape by its label', () => {
    const shape = node('<x-shape kind="ellipse" style="width:500px;height:300px"><p>10<sup>5</sup></p></x-shape>');
    assert.equal(linesAsText(readyToCopy(linesOfNode(shape) ?? [])), '10\u2075');
  });
});

describe('the number of a list item', () => {
  const item = (value?: number): Element => ({ tagName: 'LI', hasAttribute: () => value !== undefined, getAttribute: () => (value === undefined ? null : String(value)) }) as Partial<Element> as Element;
  const list = (items: Element[], attributes: Record<string, string>): Element =>
    ({ children: items as unknown as HTMLCollection, hasAttribute: (name: string) => name in attributes, getAttribute: (name: string) => attributes[name] ?? null }) as Partial<Element> as Element;

  it('counts on from the start', () => {
    const items = [item(), item(), item(), item()];
    assert.equal(listItemNumber(list(items, { start: '3' }), items[2]!), 5);
    assert.equal(listItemNumber(list(items, {}), items[3]!), 4);
  });

  it('counts on from the last item that names its own', () => {
    const items = [item(), item(10), item(), item()];
    assert.equal(listItemNumber(list(items, { start: '3' }), items[3]!), 12);
    assert.equal(listItemNumber(list(items, { start: '3' }), items[0]!), 3);
  });

  it('counts down in a reversed list', () => {
    const items = [item(), item(), item()];
    assert.equal(listItemNumber(list(items, { reversed: '' }), items[1]!), 2);
    assert.equal(listItemNumber(list(items, { reversed: '', start: '9' }), items[1]!), 8);
  });
});
