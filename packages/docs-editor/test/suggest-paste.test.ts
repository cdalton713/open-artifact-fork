import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyOps, proposalIds } from '@openartifactsai/docs-core';
import { Fragment, Slice } from 'prosemirror-model';
import { type EditorState, type Selection, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { schema } from '../src/editor/schema.ts';
import { markdownSlice } from '../src/paste/paste.ts';
import { planFill } from '../src/suggest/fill-cells.ts';
import { planPaste } from '../src/suggest/paste-blocks.ts';
import { planEnter, planRemove, REFUSALS } from '../src/suggest/typing.ts';
import { type Block as Pasted, p, table, ul } from './press.ts';
import { all, placeOf, sit, type Typist } from './typist.ts';

// Suggesting mode: a paste of several lines is proposed as the blocks it is.

const copied = (...blocks: Pasted[]) => Slice.maxOpen(Fragment.from(blocks.map(block => p(block))));
const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |';
const sliceOf = (what: string | Slice) => (typeof what === 'string' ? markdownSlice(what)! : what);

/** `what` pasted at `line`, or over `line` to `end`: what stands, with the caret's line, and what each answer leaves. */
function paste(typist: Typist, what: string | Slice, line: string, end = line) {
  const plan = typist.run(planPaste(typist.ctx, placeOf(typist, line), placeOf(typist, end), sliceOf(what)));
  assert.equal(plan?.kind, 'write');
  const { shadow } = typist;
  const { parent, parentOffset } = typist.state.doc.resolve(typist.caret);
  const caret = `${parent.textContent.slice(0, parentOffset)}|${parent.textContent.slice(parentOffset)}`;
  const id = proposalIds(shadow.blocks);
  assert.equal(id.length, 1, 'one suggestion');
  const answered = (verdict: string) => all(applyOps(shadow, [{ op: 'decide', suggestId: id[0], verdict }], { sess: 'you', next: 1 }).doc);
  return { stands: `${all(shadow)} at ${caret}`, accepted: answered('accept'), rejected: answered('reject') };
}

/** The paste is left to go in as words of the one line. */
const asWords = (markdown: string, what: string | Slice, line: string, end = line) => {
  const typist = sit(markdown);
  assert.equal(planPaste(typist.ctx, placeOf(typist, line), placeOf(typist, end), sliceOf(what)), null);
};

describe('several lines pasted in Suggesting', () => {
  it('stand before the line they are to replace', () => {
    assert.deepEqual(paste(sit('one\n\nabc\n\ntwo'), '## T\n\nbody', '|abc', 'abc|'), {
      stands: 'one +#[T] +[body] -{abc} two at body|',
      accepted: 'one #T body two',
      rejected: 'one abc two',
    });
    assert.deepEqual(paste(sit('abc'), '- x\n- y', '|abc', 'abc|'), { stands: '+list(+(+[x]) +(+[y])) -{abc} at y|', accepted: 'list((x) (y))', rejected: 'abc' });
  });

  it('go on from the end of a line', () => {
    assert.deepEqual(paste(sit('abc'), '## T\n\nbody', 'abc|'), { stands: 'abc[T] +[body] at body|', accepted: 'abcT body', rejected: 'abc' });
    assert.deepEqual(paste(sit('abc'), '- x\n- y', 'abc|'), { stands: 'abc +list(+(+[x]) +(+[y])) at y|', accepted: 'abc list((x) (y))', rejected: 'abc' });
    assert.deepEqual(paste(sit('- one\n- two'), 'a\n\n## T', 'one|'), { stands: 'list((one[a] +#[T]) (two)) at T|', accepted: 'list((onea #T) (two))', rejected: 'list((one) (two))' });
  });

  it('part the words around the caret', () => {
    assert.deepEqual(paste(sit('abc def'), '## T\n\nbody', 'abc| def'), { stands: 'abc[T] +[body] def at body| def', accepted: 'abcT body def', rejected: 'abc def' });
    assert.deepEqual(paste(sit('abc def'), 'x\n\n---\n\ny', 'abc| def'), { stands: 'abc[x] +rule +[y] def at y| def', accepted: 'abcx rule y def', rejected: 'abc def' });
    assert.deepEqual(paste(sit('abc def'), 'x\n\n- l', 'abc| def'), { stands: 'abc[x] +list(+(+[l])) + def at l|', accepted: 'abcx list((l))  def', rejected: 'abc def' });
  });

  it('take the place of the words selected', () => {
    assert.deepEqual(paste(sit('abc def ghi'), 'x\n\ny', 'abc |def ghi', 'abc def| ghi'), { stands: 'abc [x]{def} +[y] ghi at y| ghi', accepted: 'abc x y ghi', rejected: 'abc def ghi' });
    assert.deepEqual(paste(sit('abc def'), '- x', '|abc def', 'abc| def'), { stands: '+list(+(+[x])) {abc} def at x|', accepted: 'list((x))  def', rejected: 'abc def' });
    assert.deepEqual(paste(sit('abc def'), '- x\n- y', 'abc| def', 'abc def|'), { stands: 'abc{ def} +list(+(+[x]) +(+[y])) at y|', accepted: 'abc list((x) (y))', rejected: 'abc def' });
  });

  it('keep a list item starting with a line', () => {
    assert.deepEqual(paste(sit('- one\n- two'), 'a\n\nb', '|two'), { stands: 'list((one) ([a] +[b]two)) at b|two', accepted: 'list((one) (a btwo))', rejected: 'list((one) (two))' });
    assert.deepEqual(paste(sit('- one'), 'a\n\nb', '|one', 'one|'), { stands: 'list(([a]{one} +[b])) at b|', accepted: 'list((a b))', rejected: 'list((one))' });
  });

  it('put a table in whole', () => {
    const grid = 'table(+(+(+[a]) +(+[b])) +(+(+[1]) +(+[2])))';
    const left = 'table(((a) (b)) ((1) (2)))';
    assert.deepEqual(paste(sit('abc'), TABLE, 'abc|'), { stands: `abc +${grid} at 2|`, accepted: `abc ${left}`, rejected: 'abc' });
    assert.deepEqual(paste(sit('abc def'), TABLE, 'abc| def'), { stands: `abc +${grid} + def at | def`, accepted: `abc ${left}  def`, rejected: 'abc def' });
    assert.deepEqual(paste(sit('- abc\n- d'), TABLE, 'abc|'), { stands: `list((abc +${grid}) (d)) at 2|`, accepted: `list((abc ${left}) (d))`, rejected: 'list((abc) (d))' });
    assert.deepEqual(paste(sit('| q | r |\n| --- | --- |'), `x\n\n${TABLE}`, 'q|'), { stands: 'table(((q[x] +[a] +[b] +[1] +[2]) (r))) at 2|', accepted: 'table(((qx a b 1 2) (r)))', rejected: 'table(((q) (r)))' });
  });

  it('go on as items of the list they are pasted at the end or the start of', () => {
    assert.deepEqual(paste(sit('- abc\n- d'), '- x\n- y', 'abc|'), { stands: 'list((abc[x]) +(+[y]) (d)) at y|', accepted: 'list((abcx) (y) (d))', rejected: 'list((abc) (d))' });
    assert.deepEqual(paste(sit('- abc\n- d'), '1. x\n2. y', '|abc', 'abc|'), { stands: 'list(([x]{abc}) +(+[y]) (d)) at y|', accepted: 'list((x) (y) (d))', rejected: 'list((abc) (d))' });
    assert.deepEqual(paste(sit('- abc\n- d'), '- x\n- y', '|d'), { stands: 'list((abc) +(+[x]) ([y]d)) at y|d', accepted: 'list((abc) (x) (yd))', rejected: 'list((abc) (d))' });
    assert.deepEqual(paste(sit('- [ ] abc'), '- [x] x\n- [x] y', 'abc|'), { stands: 'list((abc[x]) +(+[y])) at y|', accepted: 'list((abcx) (y))', rejected: 'list((abc))' });
    assert.deepEqual(paste(sit('- abc'), copied(ul('x')), 'abc|'), { stands: 'list((abc[x])) at abcx|', accepted: 'list((abcx))', rejected: 'list((abc))' });
  });

  it('stand in the item when the list has levels, or parts its words', () => {
    assert.deepEqual(paste(sit('- abc\n- d'), '- x\n  - y', 'abc|'), { stands: 'list((abc +list(+(+[x] +list(+(+[y]))))) (d)) at y|', accepted: 'list((abc list((x list((y))))) (d))', rejected: 'list((abc) (d))' });
    assert.deepEqual(paste(sit('- abc def'), '- x\n- y', 'abc| def'), { stands: 'list((abc +list(+(+[x]) +(+[y])) + def)) at y|', accepted: 'list((abc list((x) (y))  def))', rejected: 'list((abc def))' });
    assert.deepEqual(paste(sit('- abc\n  - in'), '- x\n- y', 'abc|'), { stands: 'list((abc +list(+(+[x]) +(+[y])) list((in)))) at y|', accepted: 'list((abc list((x) (y)) list((in))))', rejected: 'list((abc list((in))))' });
  });

  it('stand before the line whose start they are pasted at', () => {
    assert.deepEqual(paste(sit('abc'), '## T\n\nbody', '|abc'), { stands: '+#[T] [body]abc at body|abc', accepted: '#T bodyabc', rejected: 'abc' });
    assert.deepEqual(paste(sit('abc'), '## T\n\n- x', '|abc'), { stands: '+#[T] +list(+(+[x])) abc at x|', accepted: '#T list((x)) abc', rejected: 'abc' });
  });
});

describe('a block pasted on a line of the person’s own suggestion', () => {
  const added = (words = '') => {
    const typist = sit('abc\n\ndef');
    typist.run(planEnter(typist.ctx, placeOf(typist, 'abc|')));
    if (words) typist.type(words);
    return typist;
  };

  it('takes the place of the empty line, in the same suggestion', () => {
    assert.deepEqual(paste(added(), '## T', '|'), { stands: 'abc +#[T] def at T|', accepted: 'abc #T def', rejected: 'abc def' });
    assert.deepEqual(paste(added(), '## T\n\nbody', '|'), { stands: 'abc +#[T] +[body] def at body|', accepted: 'abc #T body def', rejected: 'abc def' });
    assert.deepEqual(paste(added(), '- x', '|'), { stands: 'abc +list(+(+[x])) def at x|', accepted: 'abc list((x)) def', rejected: 'abc def' });
    assert.deepEqual(paste(added('new'), 'x\n\ny', '|new', 'new|'), { stands: 'abc +[x] +[y] def at y|', accepted: 'abc x y def', rejected: 'abc def' });
  });

  it('goes on in it from the words there', () => {
    assert.deepEqual(paste(added('new'), 'x\n\ny', 'n|ew'), { stands: 'abc +[nx] +[yew] def at y|ew', accepted: 'abc nx yew def', rejected: 'abc def' });
  });

  it('fills a list item added empty', () => {
    const typist = sit('- one');
    typist.run(planEnter(typist.ctx, placeOf(typist, 'one|')));
    assert.deepEqual(paste(typist, '## T\n\nbody', '|'), { stands: 'list((one) +(+#[T] +[body])) at body|', accepted: 'list((one) (#T body))', rejected: 'list((one))' });
  });

  it('goes on from an item added empty as more items', () => {
    const typist = sit('- one');
    typist.run(planEnter(typist.ctx, placeOf(typist, 'one|')));
    assert.deepEqual(paste(typist, '- x\n- y', '|'), { stands: 'list((one) +(+[x]) +(+[y])) at y|', accepted: 'list((one) (x) (y))', rejected: 'list((one))' });
  });
});

describe('a paste in Suggesting that stays words of its line', () => {
  it('is one line for one with words, or a plain one for an empty one', () => {
    asWords('abc', '## T', '|abc', 'abc|');
    asWords('abc', '## T', 'a|bc');
    asWords('abc', copied('x'), 'a|bc');
  });

  it('goes where blocks can’t', () => {
    asWords('| abc | d |\n| --- | --- |', '- x\n\n---', 'abc|');
    asWords('```\nabc\n```', 'x\n\ny', 'abc|');
  });

  it('is refused over someone else’s suggestion', () => {
    const typist = sit('abc def');
    typist.run(planRemove(typist.ctx, placeOf(typist, '|abc def'), placeOf(typist, 'abc| def'), 1));
    typist.started.clear();
    assert.deepEqual(planPaste(typist.ctx, placeOf(typist, '|abc def'), placeOf(typist, 'abc def|'), sliceOf('x\n\ny')), { kind: 'refuse', why: REFUSALS.peer });
  });

  it('leaves the suggestions of where it was copied behind', () => {
    const { nodes, marks } = schema;
    const old = nodes.paragraph!.create({ suggestId: 'old', suggestOp: 'ins', bid: 'gone' }, schema.text('x', [marks.suggestIns!.create({ suggestId: 'old' })]));
    const { stands } = paste(sit('abc'), copied(old, 'y'), 'abc|');
    assert.equal(stands, 'abc[x] +[y] at y|');
  });
});

describe('a table pasted in a table in Suggesting', () => {
  const GRID = '| q | r |\n| --- | --- |\n| 5 | 6 |';
  const picked = (first: number, last: number) => (state: EditorState) => {
    const at: number[] = [];
    state.doc.descendants((node, pos) => void (node.type === schema.nodes.cell && at.push(pos)));
    return CellSelection.create(state.doc, at[first]!, at[last]!);
  };
  const caretAt = (typist: Typist, line: string) => (state: EditorState) => TextSelection.create(state.doc, placeOf(typist, line));
  const fill = (typist: Typist, what: string, select: (state: EditorState) => Selection) => {
    const before = typist.state;
    const state = before.apply(before.tr.setSelection(select(before)));
    return planFill({ ...typist.ctx, state }, state.selection, sliceOf(what));
  };

  it('fills the cells from the caret on, and strikes what was there', () => {
    const typist = sit(GRID);
    const plan = typist.run(fill(typist, TABLE, caretAt(typist, 'q|')));
    assert.equal(plan?.kind, 'write');
    assert.equal(all(typist.shadow), 'table((([a]{q}) ([b]{r})) (([1]{5}) ([2]{6})))');
    assert.equal(typist.state.doc.textBetween(typist.caret - 1, typist.caret), '2');
    assert.equal(proposalIds(typist.shadow.blocks).length, 1);
  });

  it('repeats, or is cut, over the cells picked', () => {
    const over = (what: string, last: number) => {
      const typist = sit(GRID);
      typist.run(fill(typist, what, picked(0, last)));
      return all(typist.shadow);
    };
    assert.equal(over('| x |\n| --- |\n| x |', 3), 'table((([x]{q}) ([x]{r})) (([x]{5}) ([x]{6})))');
    assert.equal(over(TABLE, 1), 'table((([a]{q}) ([b]{r})) ((5) (6)))');
  });

  it('is refused where the table has no room for it, and anything else is left to the other pastes', () => {
    const typist = sit(GRID);
    assert.deepEqual(fill(typist, TABLE, caretAt(typist, '6|')), { kind: 'refuse', why: REFUSALS.notYet });
    assert.equal(fill(typist, 'x\n\ny', caretAt(typist, 'q|')), null);
    const line = sit('abc');
    assert.equal(fill(line, TABLE, caretAt(line, 'abc|')), null);
  });
});
