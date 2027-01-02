import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Fragment, Slice } from 'prosemirror-model';
import { schema } from '../src/editor/schema.ts';
import { linesApart, withoutSpacers } from '../src/paste/broken-lines.ts';
import { drawSigns } from '../src/paste/signs-around.ts';
import { readWords } from '../src/paste/words.ts';
import { code, h, p, shown, ul } from './press.ts';

const { nodes, marks } = schema;

/** The words of one pasted line, those with a look in `<name:…>`. */
function drawn(text: string, read = drawSigns): string {
  const line = read(new Slice(Fragment.from(p(text)), 1, 1)).content.firstChild!;
  return line.children.map(node => (node.marks.length ? `<${node.marks.map(mark => mark.type.name).join('+')}:${node.text}>` : node.text)).join('');
}

describe('signs around pasted words', () => {
  it('are drawn', () => {
    assert.equal(drawn('a **b** c'), 'a <bold:b> c');
    assert.equal(drawn('*a* and _b_, then ~~c~~ and `d`'), '<italic:a> and <italic:b>, then <strike:c> and <code:d>');
    assert.equal(drawn('**a b** __c__'), '<bold:a b> <bold:c>');
  });

  it('after a blank only, and close to their words', () => {
    for (const line of ['2*3*4', 'file_name_here', 'a**b**', '* a *', '** a **', '**a', 'x*y* z']) assert.equal(drawn(line), line);
  });

  it('are not the underscores of code', () => {
    for (const line of ['if x == "__main__":', 'os.path.dirname(__file__)', 'obj.__class__.__name__', '__init__(self)', '_:_ y']) assert.equal(drawn(line), line);
  });

  it('nor in a formula, or in code', () => {
    assert.equal(drawn('$a *b* c$ d'), '$a *b* c$ d');
    const boxed = drawSigns(new Slice(Fragment.from(code('**a**')), 0, 0));
    assert.equal(shown(boxed.content.firstChild!), 'code:**a**');
  });

  it('beside a web address, which is a link', () => {
    assert.equal(drawn('**b** https://a.com', slice => readWords(slice, false)), '<bold:b> <link:https://a.com>');
  });
});

const lineBreak = () => nodes.hardBreak!.create();
const line = (...words: string[]) => nodes.paragraph!.create(null, words.flatMap((word, at) => [...(at ? [lineBreak()] : []), ...(word ? [schema.text(word)] : [])]));
const look = ({ content }: Slice) => content.content.map(node => shown(node).replaceAll('\n', '/')).join(' ');

describe('lines broken inside a pasted paragraph', () => {
  it('are paragraphs, the blank ones left out', () => {
    assert.equal(look(linesApart(Slice.maxOpen(Fragment.from(line('one', '', 'two', ' '))), null)), 'one two');
    const bare = linesApart(new Slice(line('one', 'two').content, 0, 0), h('here'));
    assert.deepEqual([look(bare), bare.openStart, bare.openEnd], ['#one two', 1, 1]);
  });

  it('stay in a heading and in a list', () => {
    const heading = nodes.paragraph!.create({ heading: 2 }, line('one', 'two').content);
    for (const slice of [Slice.maxOpen(Fragment.from(heading)), Slice.maxOpen(Fragment.from(ul(line('one', 'two'))))]) assert.equal(linesApart(slice, null), slice);
  });

  it('keep a blank a mark shows on', () => {
    const struck = nodes.paragraph!.create(null, [schema.text('a'), lineBreak(), schema.text(' ', [marks.strike!.create()])]);
    assert.equal(linesApart(Slice.maxOpen(Fragment.from(struck)), null).content.childCount, 2);
  });
});

describe('blanks a page spaces its text with', () => {
  it('stay behind: empty lines between, and breaks around the words', () => {
    assert.equal(look(withoutSpacers(new Slice(Fragment.from([p('a'), p(' '), line(''), p('b')]), 0, 0))), 'a b');
    const ends = withoutSpacers(new Slice(Fragment.from([line('', 'a', 'b', '')]), 0, 0)).content.firstChild!;
    assert.deepEqual([ends.childCount, ends.firstChild!.text, ends.lastChild!.text], [3, 'a', 'b']);
  });

  it('but the first and the last line are kept', () => {
    assert.equal(look(withoutSpacers(new Slice(Fragment.from([p(''), p('a'), p('')]), 0, 0))), '_ a _');
  });
});
