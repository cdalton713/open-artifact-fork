import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Fragment, type Node, Slice } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { schema } from '../src/editor/schema.ts';
import { betweenLines, landed, lineAfterTable } from '../src/paste/landing.ts';
import { markdownSlice } from '../src/paste/paste.ts';
import { type Block, caret, code, h, li, ol, p, quote, shown, table, ul } from './press.ts';

const { nodes } = schema;
const docOf = (blocks: Block[]) => nodes.doc!.create(null, blocks.map(block => p(block)));
const copied = (...blocks: Block[]) => Slice.maxOpen(Fragment.from(blocks.map(block => p(block))));

/** The doc after `slice` was pasted at `line` (`tw|o`, or `one|-tw|o` over a selection). */
function after(slice: Slice | string, blocks: Block[], line: string): EditorState {
  const doc = docOf(blocks);
  const [from, to = from] = line.split(/(?<=\|.*)-(?=.*\|)/).map(place => {
    let pos = -1;
    doc.descendants((node, at) => {
      if (pos < 0 && node.isTextblock && node.textContent === place.replace('|', '')) pos = at + 1 + place.indexOf('|');
    });
    return pos;
  });
  const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, from!, to) });
  return state.apply(state.tr.replaceSelection(landed(typeof slice === 'string' ? markdownSlice(slice)! : slice, state.selection)));
}
const paste = (...args: Parameters<typeof after>) => {
  const state = after(...args);
  return `${state.doc.children.map(shown).join(' ')} at ${caret(state)}`;
};

describe('a paste that starts with a heading', () => {
  it('takes the place of an empty line', () => {
    assert.equal(paste('## T', ['a', '', 'b'], '|'), 'a #T b at T|');
    assert.equal(paste('## T\n\nbody', ['a', '', 'b'], '|'), 'a #T body b at body|');
    assert.equal(paste('# T\n\n- x\n- y', [''], '|'), '#T ul[x, y] at y|');
    assert.equal(paste('## T\n\nbody', [ul('one', '')], '|'), 'ul[one, #T body] at body|');
    assert.equal(paste('## T\n\n### U', [quote('one', '')], '|'), 'quote[one #T #U] at U|');
  });

  it('takes the place of the lines selected whole', () => {
    assert.equal(paste('## T', ['abc', 'def'], '|abc-abc|'), '#T def at T|');
    assert.equal(paste('## T\n\nbody', ['abc', 'def'], '|abc-def|'), '#T body at body|');
    assert.equal(paste(copied(h('it')), [ol('one', 'two')], '|one-one|'), 'ol[#it, two] at it|');
  });

  it('is words over several items, which no one line of theirs could hold', () => {
    assert.equal(paste('## T\n\nbody', [ul('one', 'two')], '|one-two|'), 'ul[T body] at body|');
  });

  it('joins the words it lands beside', () => {
    assert.equal(paste('## T', ['abc'], '|abc'), 'Tabc at T|abc');
    assert.equal(paste('## T', ['abc'], 'a|bc'), 'aTbc at aT|bc');
    assert.equal(paste('## T\n\n### U', ['abc'], 'abc|'), 'abcT #U at U|');
    assert.equal(paste('## T', [ul('one')], 'one|'), 'ul[oneT] at oneT|');
    assert.equal(paste('## T\n\nbody', ['abc', 'def'], '|abc-d|ef'), 'T bodyef at body|ef');
  });
});

describe('the line a paste ends in', () => {
  it('is drawn as the words after it were', () => {
    assert.equal(paste('## T\n\n### U', ['abc'], 'a|bc'), 'aT Ubc at U|bc');
    assert.equal(paste('## T\n\nbody', [h('abc')], 'a|bc'), '#aT #bodybc at body|bc');
    assert.equal(paste('x\n\n## T\n\ny', ['abc'], '|abc'), 'x #T yabc at y|abc');
    assert.equal(paste('## T\n\n- x\n- y', ['abc'], '|abc'), 'T ul[x, yabc] at y|abc');
  });
});

describe('a line pasted over a whole one', () => {
  it('is drawn as it was copied', () => {
    assert.equal(paste(copied('q'), [h('abc')], '|abc-abc|'), 'q at q|');
    const centred = p('abc', { align: 'center' });
    assert.equal(after(copied('q'), [centred], '|abc-abc|').doc.firstChild!.attrs.align, null);
    assert.equal(after(copied('q'), [centred], 'a|bc').doc.firstChild!.attrs.align, 'center');
  });

  it('is still the same line, of the same suggestion or footnote', () => {
    const old = (attrs: Node['attrs']) => after(copied(h('T')), [p('abc', attrs)], '|abc-abc|').doc.firstChild!.attrs;
    assert.equal(old({ bid: 'b1' }).bid, 'b1');
    assert.deepEqual([old({ suggestId: 's1', suggestOp: 'ins' }).suggestId, old({ suggestId: 's1', suggestOp: 'ins' }).heading], ['s1', 2]);
    assert.deepEqual([old({ footnote: 'n1' }).footnote, old({ footnote: 'n1' }).heading], ['n1', null]);
  });
});

describe('code pasted beside words', () => {
  const fence = '```\nq\n```';

  it('stands on its own', () => {
    assert.equal(paste(fence, ['abc'], '|abc'), 'code:q abc at |abc');
    assert.equal(paste(fence, ['abc'], 'a|bc'), 'a code:q bc at |bc');
    assert.equal(paste(fence, ['abc'], 'abc|'), 'abc code:q at q|');
    assert.equal(paste(fence, [ul('one')], 'one|'), 'ul[one code:q] at q|');
  });

  it('takes the place of an empty line', () => {
    assert.equal(paste(fence, ['a', '', 'b'], '|'), 'a code:q b at q|');
    assert.equal(paste(fence, [ul('one', '')], '|'), 'ul[one, _ code:q] at q|');
  });

  it('is plain text in a cell', () => {
    assert.equal(paste(fence, [table('a', 'b')], 'a|'), 'table[aq, b] at aq|');
  });
});

describe('a heading pasted where there are none', () => {
  it('is plain text in a cell', () => {
    assert.equal(paste('## T\n\n### U', [table('', 'b')], '|'), 'table[T U, b] at U|');
    assert.equal(paste('## T\n\n### U', [table('a', 'b')], 'a|'), 'table[aT U, b] at U|');
  });

  it('is code in a code block', () => {
    assert.equal(paste(copied(h('T')), [code('a')], 'a|'), 'code:aT at aT|');
  });

  it('is a list item where one is free', () => {
    assert.equal(paste(copied(h('T')), [ol('one', li(''))], '|'), 'ol[one, #T] at T|');
  });
});

describe('lines pasted into an item', () => {
  const lines = copied('x', 'y');
  it('between its words make the last of them an item of its own', () => {
    assert.equal(paste(lines, [ul('here', 'next')], 'he|re'), 'ul[hex, yre, next] at y|re');
    assert.equal(paste(copied('x', 'y', 'z'), [ul('here')], 'he|re'), 'ul[hex y, zre] at z|re');
  });

  it('stay in it at either end of them, and in a later line', () => {
    assert.equal(paste(lines, [ul('here', 'next')], '|here'), 'ul[x yhere, next] at y|here');
    assert.equal(paste(lines, [ul('here', 'next')], 'here|'), 'ul[herex y, next] at y|');
    assert.equal(paste(lines, [ul(li('top', 'here'))], 'he|re'), 'ul[top hex yre] at y|re');
  });

  it('over a part of two lines leave the rest of the second on a line of its own', () => {
    const over = (blocks: Block[], line: string) => {
      const doc = docOf(blocks);
      const [from, to] = line.split('-').map(place => {
        let pos = -1;
        doc.descendants((node, at) => void (node.isTextblock && node.textContent === place.replace('|', '') && (pos = at + 1 + place.indexOf('|'))));
        return pos;
      });
      const state = EditorState.create({ doc, selection: TextSelection.create(doc, from!, to) });
      const tr = betweenLines(state, lines);
      return tr && state.apply(tr).doc.children.map(shown).join(' ');
    };
    assert.equal(over(['here', 'there'], 'he|re-th|ere'), 'hex y ere');
    assert.equal(over([ul('here', 'there')], 'he|re-th|ere'), 'ul[hex y, ere]');
    assert.equal(over(['here', 'there'], 'he|re-there|'), null);
    assert.equal(over(['here', 'there'], 'he|re-her|e'), null);
  });
});

describe('a table pasted after a line', () => {
  const under = (blocks: Block[], line: string) => {
    const state = after(copied('x'), blocks, line);
    return lineAfterTable(new Slice(Fragment.from(table('1', '2')), 0, 0), state.selection).content.content.map(shown).join(' ');
  };
  it('has an empty line under it to write on', () => {
    assert.equal(under([''], '|'), 'table[1, 2] _');
    assert.equal(under(['a', 'b'], 'a|'), 'table[1, 2] _');
  });

  it('unless there is one, or something else stands between', () => {
    assert.equal(under(['a', ''], 'a|'), 'table[1, 2]');
    assert.equal(under(['a', nodes.horizontalRule!.create()], 'a|'), 'table[1, 2]');
    assert.equal(under(['ab'], 'a|b'), 'table[1, 2]');
    assert.equal(under([ul('a')], 'a|'), 'table[1, 2]');
  });
});
