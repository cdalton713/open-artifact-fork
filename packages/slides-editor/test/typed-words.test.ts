import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide, type ListNode, type TextBoxNode, type TextNode } from '@openartifactsai/slides-core';
import { addressAtEnd, endsWord } from '../src/lib/auto-link.ts';
import { formulaEnd } from '../src/lib/formula-ends.ts';
import { handList, keepsLines, lineAsList, listStarted, withHandList } from '../src/lib/hand-list.ts';
import { mayDropLooks, shiftOf } from '../src/lib/keep-looks.ts';
import { afterControl } from '../src/lib/popup-focus.ts';
import { linkedBreaks } from '../src/lib/richtext.ts';
import { scriptOf, scriptStyle } from '../src/lib/script-text.ts';
import { holdEndSpaces, setsOwnBreaks } from '../src/lib/typed-breaks.ts';

const node = (html: string) => compileSlide(`<section id="s">${html}</section>`, { id: 's', lints: false }).slide.children[0]!;
const words = (list: ListNode): string[] => list.items.map((item) => item.runs.map((run) => run.text).join(''));

describe('lines typed as a list', () => {
  it('are one when all are dashed, or count up from 1', () => {
    assert.equal(handList(['- a', '- b']), 'ul');
    assert.equal(handList(['1. a', '2. b']), 'ol');
    assert.equal(handList(['1) a', '', '3) c']), 'ol');
    for (const lines of [['- a'], ['2. a', '3. b'], ['2024. a', '2025. b'], ['1. a', '- b'], ['01. a', '02. b'], ['1.a', '2.b'], ['- a', 'b']]) assert.equal(handList(lines), null, lines.join('|'));
  });

  it('become a real list without what was typed before the words', () => {
    const typed = withHandList(node('<p>1. one<br>2. <b>two</b></p>'));
    assert.equal(typed.kind, 'list');
    assert.equal((typed as ListNode).tag, 'ol');
    assert.deepEqual(words(typed as ListNode), ['one', 'two']);
    assert.equal((typed as ListNode).items[1]!.runs[0]!.marks?.b, true);
    const plain = node('<p>1. one<br>3. two</p>');
    assert.equal(withHandList(plain), plain);
  });

  it('start with a mark and a space', () => {
    assert.equal(listStarted('- ', null, false), 'ul');
    assert.equal(listStarted('*\u00a0', null, false), 'ul');
    assert.equal(listStarted('1. ', null, false), 'ol');
    assert.equal(listStarted('1. ', 'ul', false), null);
    assert.equal(listStarted('1. ', null, true), null);
    assert.equal(listStarted('- ', null, true), 'ul');
    for (const typed of ['-', '2. ', '1) ', 'a- ', '--  ']) assert.equal(listStarted(typed, null, false), null, typed);
  });

  it('stay as typed in a heading of several lines or between numbers', () => {
    assert.equal(keepsLines(['1. ', ''], false), false);
    assert.equal(keepsLines(['1. a', '1. '], false), true);
    assert.equal(keepsLines(['a', '- '], false), false);
    assert.equal(keepsLines(['a', '- '], true), true);
  });

  it('put one line of a text in a list between the others', () => {
    const text = node('<p>one<br>- two<br>three</p>') as TextNode;
    const box = lineAsList(text, 1, 'ul', false) as TextBoxNode;
    assert.deepEqual(box.blocks.map((block) => block.kind), ['text', 'list', 'text']);
    assert.deepEqual(words(box.blocks[1] as ListNode), ['two']);
    assert.equal(lineAsList(text, 1, 'ul', true), null);
    assert.equal(lineAsList(text, 3, 'ul', false), null);
    assert.equal(lineAsList(node('<p>1. one</p>') as TextNode, 0, 'ol', true)?.kind, 'list');
  });
});

describe('a web address that was typed', () => {
  it('is found where the words end', () => {
    assert.deepEqual(addressAtEnd('see https://site.co/a'), { start: 4, address: 'https://site.co/a' });
    assert.deepEqual(addressAtEnd('(https://site.co).'), { start: 1, address: 'https://site.co' });
    assert.deepEqual(addressAtEnd('請看https://site.co'), { start: 2, address: 'https://site.co' });
    assert.deepEqual(addressAtEnd('HTTP://site.co'), { start: 0, address: 'HTTP://site.co' });
    for (const text of ['', 'site.co', 'https://', 'https:///a', 'https://site.co now', 'xhttps://site.co', '見るhttps://例え.jp', 'ann@site.co']) assert.equal(addressAtEnd(text), null, text);
  });

  it('is left alone while the word goes on', () => {
    for (const rest of ['', ' b', ').', '” b', '。b']) assert.equal(endsWord(rest), true, rest);
    for (const rest of ['b', ').b']) assert.equal(endsWord(rest), false, rest);
  });
});

describe('typing after a formula', () => {
  it('goes on in it until a space is typed', () => {
    assert.equal(formulaEnd('x^2', 'a', false), null);
    assert.equal(formulaEnd('x^2', ' ', false), 'leave');
    assert.equal(formulaEnd('x^2', ' ', true), null);
    assert.equal(formulaEnd('x^2 ', ' ', true), 'replace-space');
    assert.equal(formulaEnd('', null, false), 'plain');
  });
});

describe('words with a look of their own', () => {
  it('are found again after typing before or after them', () => {
    assert.equal(shiftOf('one two', 'one two!', 0, 3), 0);
    assert.equal(shiftOf('one two', 'a one two', 2, 5), -2);
    assert.equal(shiftOf('one two', 'one xx two', 4, 6), null);
  });

  it('may lose it to some edits only', () => {
    const edit = { inputType: 'insertText', selecting: false, inItem: true, atEdge: false };
    assert.equal(mayDropLooks(edit), false);
    assert.equal(mayDropLooks({ ...edit, selecting: true }), true);
    assert.equal(mayDropLooks({ ...edit, inputType: 'deleteContentBackward', atEdge: true }), true);
    assert.equal(mayDropLooks({ ...edit, inputType: 'deleteContentBackward', atEdge: true, inItem: false }), false);
    assert.equal(mayDropLooks({ ...edit, inputType: 'insertParagraph', selecting: true, inItem: false }), true);
    assert.equal(mayDropLooks({ ...edit, inputType: 'historyRedo', inItem: false }), true);
  });

  it('are 65% as a script, raised by what the words around them measure', () => {
    assert.deepEqual(scriptStyle('sup', '40px'), { fontSize: '26px', verticalAlign: '0.513em' });
    assert.deepEqual(scriptStyle('sub', '30px'), { fontSize: '19.5px', verticalAlign: '-0.308em' });
    assert.equal(scriptStyle('sup', '1.2em').fontSize, 'calc(1.2em * 0.65)');
    assert.deepEqual([scriptOf({ sup: true }), scriptOf({ sub: true }), scriptOf({}), scriptOf(undefined)], ['sup', 'sub', null, null]);
  });
});

describe('lines broken by hand', () => {
  it('are kept in text that would balance its own', () => {
    const pretty = 'style="text-wrap:pretty"';
    assert.equal(setsOwnBreaks(node(`<h1 ${pretty}>one<br>two</h1>`) as TextNode), true);
    assert.equal(setsOwnBreaks(node(`<h1 ${pretty}>one two</h1>`) as TextNode), false);
    assert.equal(setsOwnBreaks(node('<h1>one<br>two</h1>') as TextNode), false);
    assert.equal(setsOwnBreaks(node(`<ul ${pretty}><li>one</li><li>two</li></ul>`) as ListNode), false);
    assert.equal(setsOwnBreaks(node(`<ul ${pretty}><li>one<br>more</li></ul>`) as ListNode), true);
  });

  it('hold the space they end with', () => {
    assert.equal(holdEndSpaces('- '), '-&nbsp;');
    assert.equal(holdEndSpaces('<b>a </b>'), '<b>a&nbsp;</b>');
    assert.equal(holdEndSpaces('a <br>b c'), 'a&nbsp;<br>b c');
    assert.equal(holdEndSpaces('a <b>b</b> c'), 'a <b>b</b> c');
  });

  it('stay inside a link that goes on after them', () => {
    const link = { marks: { href: 'https://site.co' } };
    assert.deepEqual(linkedBreaks([{ text: 'a', ...link }, { text: '\n' }, { text: 'b', ...link }]), [{ text: 'a\nb', ...link }]);
    const apart = [{ text: 'a', ...link }, { text: '\n' }, { text: 'b' }];
    assert.equal(linkedBreaks(apart)[0]!.text, 'a');
  });
});

describe('focus after a toolbar control', () => {
  it('goes back to the text, unless something else took it', () => {
    assert.equal(afterControl({ inWindow: false, nowhere: true }), 'end');
    assert.equal(afterControl({ inWindow: true, nowhere: true }), 'return');
    assert.equal(afterControl({ inWindow: true, nowhere: false }), null);
  });
});
