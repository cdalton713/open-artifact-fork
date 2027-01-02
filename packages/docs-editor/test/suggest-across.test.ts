import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyOps, proposalIds } from '@openartifactsai/docs-core';
import { type EditorState, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { schema } from '../src/editor/schema.ts';
import { planAcross } from '../src/suggest/strike-across.ts';
import { planDeleteChar, planEnter, planInsert, REFUSALS, textContent } from '../src/suggest/typing.ts';
import { all, placeOf, sit, type Typist } from './typist.ts';

// Suggesting mode: words struck over several blocks or cells are proposed to go where they stand.

const GRID = 'above\n\n| aa | bb |\n| --- | --- |\n| cc | dd |\n\nbelow';

const caretIn = (typist: Typist) => {
  const { parent, parentOffset } = typist.state.doc.resolve(typist.caret);
  return `${parent.textContent.slice(0, parentOffset)}|${parent.textContent.slice(parentOffset)}`;
};

/** What stands once the selection is struck (or `words` typed over it), with the caret's line, and what each answer leaves. */
function struck(typist: Typist, selection: (state: EditorState) => TextSelection | CellSelection, words = '', dir: -1 | 1 = -1) {
  const plan = typist.run(planAcross(typist.ctx, selection(typist.state), dir, words ? (ctx, at) => planInsert(ctx, at, at, textContent(words)) : undefined));
  assert.equal(plan?.kind, 'write');
  const ids = proposalIds(typist.shadow.blocks);
  assert.equal(ids.length, 1, 'one suggestion');
  const answered = (verdict: string) => all(applyOps(typist.shadow, [{ op: 'decide', suggestId: ids[0], verdict }], { sess: 'you', next: 1 }).doc);
  return { stands: `${all(typist.shadow)} at ${caretIn(typist)}`, accepted: answered('accept'), rejected: answered('reject') };
}

const words = (typist: Typist, from: string, to: string) => (state: EditorState) => TextSelection.create(state.doc, placeOf(typist, from), placeOf(typist, to));
const cells = (first: number, last: number) => (state: EditorState) => {
  const at: number[] = [];
  state.doc.descendants((node, pos) => void (node.type === schema.nodes.cell && at.push(pos)));
  return CellSelection.create(state.doc, at[first]!, at[last]!);
};

describe('words struck from the text into a table in Suggesting', () => {
  it('go cell by cell, and the table stays', () => {
    const typist = sit(GRID);
    const { stands, accepted, rejected } = struck(typist, words(typist, 'ab|ove', 'c|c'));
    assert.match(stands, /^ab\{ove\} table\(.*\{aa\}.*\{bb\}.*\{c\}c.*dd.*\) below at ab\|ove$/);
    assert.match(accepted, /^ab table\(.*\) below$/);
    assert.doesNotMatch(accepted, /aa|bb/);
    assert.equal(rejected, all(sit(GRID).shadow));
  });

  it('take what is typed over them where they begin', () => {
    const typist = sit(GRID);
    const { stands, accepted } = struck(typist, words(typist, 'ab|ove', 'c|c'), 'X');
    assert.match(stands, /^ab\[X\]\{ove\} table\(.*\{c\}c.* at abX\|ove$/);
    assert.match(accepted, /^abX table\(/);
  });

  it('go from every cell picked, the caret in the first', () => {
    const typist = sit(GRID);
    const { stands, rejected } = struck(typist, cells(0, 3));
    assert.match(stands, /\{aa\}.*\{bb\}.*\{cc\}.*\{dd\}.* at \|aa$/);
    assert.equal(rejected, all(sit(GRID).shadow));
  });

  it('are refused over someone else’s suggestion', () => {
    const typist = sit(GRID);
    typist.run(planDeleteChar(typist.ctx, placeOf(typist, 'aa|'), -1));
    typist.started.clear();
    assert.deepEqual(planAcross(typist.ctx, words(typist, 'ab|ove', 'c|c')(typist.state), -1), { kind: 'refuse', why: REFUSALS.peer });
  });
});

describe('words struck over several lines in Suggesting', () => {
  it('leave a list its items', () => {
    const typist = sit('one\n\n- two\n- three');
    const { stands, rejected } = struck(typist, words(typist, 'on|e', 'th|ree'));
    assert.equal(stands, 'on{e} list(-(-{two}) ({th}ree)) at on|e');
    assert.equal(rejected, 'one list((two) (three))');
  });

  it('are nothing of its own in one line', () => {
    const typist = sit('one two');
    assert.equal(planAcross(typist.ctx, words(typist, 'o|ne two', 'one t|wo')(typist.state), -1), null);
  });
});

describe('Backspace under a table in Suggesting', () => {
  it('puts the caret in the last cell and suggests nothing', () => {
    const typist = sit(GRID);
    const plan = typist.run(planDeleteChar(typist.ctx, placeOf(typist, '|below'), -1));
    assert.equal(plan?.kind, 'move');
    assert.equal(caretIn(typist), 'dd|');
    assert.deepEqual(proposalIds(typist.shadow.blocks), []);
  });

  it('is not done by Delete at the end of a cell', () => {
    const typist = sit(GRID);
    for (const line of ['bb|', 'dd|']) assert.equal(planDeleteChar(typist.ctx, placeOf(typist, line), 1), null, line);
  });

  it('takes an empty line of one’s own there out', () => {
    const typist = sit(GRID);
    typist.run(planEnter(typist.ctx, placeOf(typist, 'below|')));
    typist.run(planDeleteChar(typist.ctx, typist.caret, -1));
    assert.equal(all(typist.shadow), all(sit(GRID).shadow));
  });
});
