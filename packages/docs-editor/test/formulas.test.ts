import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { toggleCode } from '../src/editor/commands.ts';
import { schema } from '../src/editor/schema.ts';
import { findMatches } from '../src/find/search.ts';
import { type FormulaKey, formulaKeyEdit, lineEndKey, outOfFormulas, readKey } from '../src/formula/caret.ts';
import { takesFormula, turn, turnAtCaret, turnsIn } from '../src/formula/dollars.ts';
import { type Span, clipAtFormulas, closedFormulas, drawnFormulas, formulaKey, marksAtCaret, nextOpen, openFormula, setOpen, startedFormula, wholeCommands } from '../src/formula/formulas.ts';
import { countDoc } from '../src/topbar/word-count.ts';

const { nodes, marks } = schema;
const latex = marks.code!.create({ language: 'latex' });
const text = (words: string, ...on: Mark[]) => schema.text(words, on);
const math = (tex: string, ...on: Mark[]) => schema.text(tex, [latex, ...on]);
const para = (...content: PMNode[]) => nodes.paragraph!.create(null, content);
const title = (...content: PMNode[]) => nodes.paragraph!.create({ heading: 1 }, content);
const doc = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);
const ins = (id: string) => marks.suggestIns!.create({ suggestId: id });
const del = (id: string) => marks.suggestDel!.create({ suggestId: id });

/** The plugin's state alone: what a page keeps of the open formula. */
const keeping = () => new Plugin({ key: formulaKey, state: { init: (): Span | null => null, apply: (tr, open: Span | null, _before, state) => nextOpen(tr, open, state) } });
const stateOf = (of: PMNode, from = 1, to = from) => EditorState.create({ doc: of, selection: TextSelection.create(of, from, to), plugins: [keeping()] });
const spans = (list: readonly { from: number; to: number; tex: string }[]) => list.map(({ from, to, tex }) => [from, to, tex]);
const where = (tr: Transaction | null) => tr && [tr.selection.anchor, tr.selection.head];

describe('the formulas of a doc', () => {
  it('are the stretches of LaTeX, whatever else is on their words', () => {
    assert.deepEqual(spans(drawnFormulas(doc(para(text('a '), math('x'), math('+1', marks.bold!.create()), text(' b')), para(math('y'))))), [[3, 6, 'x+1'], [10, 11, 'y']]);
  });

  it('leave what is code, too long or holds unseen characters as it is', () => {
    assert.deepEqual(drawnFormulas(doc(para(text('x', marks.code!.create())), para(math('x'.repeat(2049))), para(math('x\u200by')))), []);
  });

  it('are not drawn where a suggestion changes a part of one, and drawn both where it replaces the whole', () => {
    assert.deepEqual(drawnFormulas(doc(para(math('x'), math('+1', ins('sg_1'))))), []);
    assert.deepEqual(spans(drawnFormulas(doc(para(math('x', del('sg_1')), math('y', ins('sg_1')))))), [[1, 2, 'x'], [2, 3, 'y']]);
    assert.deepEqual(drawnFormulas(doc(para(math('x', del('sg_1')), math('y', ins('sg_2'))))), []);
    assert.deepEqual(spans(drawnFormulas(doc(para(math('x', ins('sg_1')))))), [[1, 2, 'x']]);
  });
});

describe('the open formula', () => {
  const page = doc(para(text('a '), math('x+1'), text(' b')));
  const opened = () => {
    const state = stateOf(page, 6);
    return state.apply(setOpen(state.tr, { from: 3, to: 6 }));
  };

  it('is the one not drawn, and takes in what is typed at its ends', () => {
    let state = opened();
    assert.deepEqual(closedFormulas(state), []);
    state = state.apply(state.tr.replaceWith(6, 6, math('+y')));
    assert.deepEqual(openFormula(state), { from: 3, to: 8, tex: 'x+1+y' });
  });

  it('closes once the caret leaves it', () => {
    const state = opened();
    assert.equal(openFormula(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))), null);
    assert.ok(openFormula(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))));
  });

  it('can be emptied and written anew, and is gone when it goes with the words beside it', () => {
    const state = opened();
    assert.equal(startedFormula(state.apply(state.tr.delete(3, 6))), 3);
    assert.equal(startedFormula(state.apply(state.tr.delete(2, 6))), null);
  });

  it('keeps what is typed in it LaTeX, and what is typed beside a drawn one text', () => {
    const isLatex = (list: readonly Mark[] | null) => list?.some(mark => mark.eq(latex)) ?? null;
    const state = opened();
    assert.equal(isLatex(marksAtCaret(state)), null);
    assert.equal(isLatex(marksAtCaret(stateOf(page, 6))), false);
    const started = stateOf(doc(para(text('a '))), 3);
    assert.equal(isLatex(marksAtCaret(started.apply(setOpen(started.tr, { from: 3, to: 3 })))), true);
  });
});

describe('keys around a formula', () => {
  const page = doc(para(text('a '), math('x+1'), text(' b')));
  const press = (state: EditorState, key: FormulaKey, on = { editable: true, suggesting: false }) => formulaKeyEdit(state, key, on);
  const move = (way: -1 | 1, extend = false): FormulaKey => ({ kind: 'move', way, extend });

  it('selects it whole before anything goes into it or takes it out', () => {
    assert.deepEqual(where(press(stateOf(page, 3), move(1))), [3, 6]);
    assert.deepEqual(where(press(stateOf(page, 6), move(-1))), [6, 3]);
    assert.deepEqual(where(press(stateOf(page, 6), { kind: 'delete', way: -1 })), [6, 3]);
    assert.deepEqual(where(press(stateOf(page, 3), { kind: 'delete', way: 1 })), [3, 6]);
    assert.equal(press(stateOf(page, 2), move(1)), null);
    assert.equal(press(stateOf(page, 3, 6), { kind: 'delete', way: -1 }), null);
  });

  it('goes on past a selected one, and takes it whole into a longer selection', () => {
    assert.deepEqual(where(press(stateOf(page, 3, 6), move(1))), [6, 6]);
    assert.deepEqual(where(press(stateOf(page, 3, 6), move(-1))), [3, 3]);
    assert.deepEqual(where(press(stateOf(page, 1, 3), move(1, true))), [1, 6]);
  });

  it('opens a selected one at its end with Enter, and leaves it with Enter, Escape or an arrow', () => {
    const state = stateOf(page, 3, 6);
    const open = state.apply(press(state, { kind: 'enter' })!);
    assert.deepEqual([openFormula(open)?.tex, open.selection.head], ['x+1', 6]);
    for (const [key, selection] of [[{ kind: 'enter' }, [6, 6]], [{ kind: 'escape' }, [3, 6]], [move(1), [6, 6]]] as Array<[FormulaKey, number[]]>) {
      const edit = press(open, key)!;
      assert.deepEqual(where(edit), selection);
      assert.equal(openFormula(open.apply(edit)), null);
    }
    assert.equal(press(open, move(-1)), null);
    assert.equal(press(stateOf(page, 3, 6), { kind: 'enter' }, { editable: false, suggesting: false }), null);
  });

  it('goes to the next block from one at the end of its own', () => {
    assert.deepEqual(where(press(stateOf(doc(para(math('x')), para(text('b'))), 2), move(1))), [4, 4]);
  });

  it('passes over one suggested to go, while suggesting', () => {
    const struck = doc(para(text('a '), math('x+1', del('sg_1')), text(' b')));
    assert.deepEqual(where(press(stateOf(struck, 6), { kind: 'delete', way: -1 }, { editable: true, suggesting: true })), [3, 3]);
    assert.deepEqual(where(press(stateOf(struck, 6), { kind: 'delete', way: -1 })), [6, 3]);
  });

  it('takes a word out only up to a formula, and back over spaces with it', () => {
    const after = (content: PMNode[], at: number, way: -1 | 1) => {
      const state = stateOf(doc(para(...content)), at);
      const edit = press(state, { kind: 'delete', way, word: true });
      return edit && state.apply(edit).doc.textContent;
    };
    assert.equal(after([text('a '), math('x'), text('bb')], 6, -1), 'a x');
    assert.equal(after([text('a '), math('x'), text('  ')], 6, -1), 'a ');
    assert.equal(after([text('a'), math('x'), text('  cc')], 1, 1), 'x  cc');
    assert.equal(after([text('  '), math('x'), text(' c')], 1, 1), 'x c');
    assert.equal(after([math('x'), text('bb cc')], 7, -1), null);
    assert.equal(after([text('bb cc'), math('x')], 1, 1), null);
  });

  it('reads the keys that go to the end of a line', () => {
    const read = (key: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey', boolean>>, apple: boolean, rightToLeft = false) =>
      lineEndKey({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...held }, { apple, rightToLeft: () => rightToLeft });
    assert.deepEqual([read('ArrowRight', { metaKey: true }, true), read('ArrowLeft', { metaKey: true }, true), read('ArrowLeft', { metaKey: true }, true, true)], [1, -1, 1]);
    assert.deepEqual([read('Home', {}, false), read('End', {}, false), read('End', { ctrlKey: true }, false), read('End', {}, true), read('ArrowLeft', {}, true)], [-1, 1, null, null, null]);
  });

  it('reads the keys of each system, and the arrows of a line from right to left', () => {
    const read = (key: string, held: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}, apple = true, rightToLeft = false) =>
      readKey({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...held }, { apple, rightToLeft: () => rightToLeft });
    assert.deepEqual(read('Backspace', { altKey: true }), { kind: 'delete', way: -1, word: true });
    assert.deepEqual(read('Backspace', { metaKey: true }), { kind: 'delete', way: -1 });
    assert.equal(read('Backspace', { ctrlKey: true }), null);
    assert.deepEqual(read('Backspace', { ctrlKey: true }, false), { kind: 'delete', way: -1, word: true });
    assert.deepEqual(read('d', { ctrlKey: true }), { kind: 'delete', way: 1 });
    assert.equal(read('d', { ctrlKey: true }, false), null);
    assert.equal(read('ArrowRight', { metaKey: true }), null);
    assert.deepEqual(read('ArrowRight', {}, true, true), { kind: 'move', way: -1, extend: false });
  });
});

describe('a selection that lands in a drawn formula', () => {
  const page = doc(para(text('a '), math('x+1'), text(' b')));
  const out = (state: EditorState, cameFrom: number, side: -1 | 1 | null = null) => {
    const selection = outOfFormulas(state, cameFrom, () => side);
    return selection && [selection.anchor, selection.head];
  };

  it('goes on the way it came, or to the side pressed', () => {
    assert.deepEqual(out(stateOf(page, 4), 1), [6, 6]);
    assert.deepEqual(out(stateOf(page, 5), 8), [3, 3]);
    assert.deepEqual(out(stateOf(page, 4), 1, -1), [3, 3]);
    assert.equal(out(stateOf(page, 3), 1), null);
  });

  it('takes the formulas at its ends whole', () => {
    assert.deepEqual(out(stateOf(page, 1, 4), 1), [1, 6]);
    assert.deepEqual(out(stateOf(page, 8, 4), 8), [8, 3]);
  });

  it('stops a deletion by word at the formula, or takes it whole past spaces', () => {
    assert.deepEqual(clipAtFormulas(stateOf(page, 8), { from: 1, to: 7 }, -1), { from: 3, to: 7 });
    assert.deepEqual(clipAtFormulas(stateOf(page, 8), { from: 1, to: 8 }, -1), { from: 6, to: 8 });
    assert.deepEqual(clipAtFormulas(stateOf(page, 1), { from: 1, to: 6 }, 1), { from: 1, to: 3 });
  });
});

describe('dollar signs that turn into a formula', () => {
  const caretEnd = (...content: PMNode[]) => {
    const page = doc(para(...content));
    return stateOf(page, page.content.size - 1);
  };
  const typed = (state: EditorState, next = ' ') => turnAtCaret(state, next, null);

  it('turn once something is typed after them, without the signs or any other look', () => {
    const state = caretEnd(text('let $x+1$', marks.bold!.create()));
    const found = typed(state)!;
    assert.deepEqual([found.from, found.to, found.tex], [5, 10, 'x+1']);
    const after = turn(state.tr, found).doc;
    assert.deepEqual(after.toJSON().content[0].content.map((node: { text: string; marks?: Array<{ type: string }> }) => [node.text, node.marks?.map(mark => mark.type)]), [['let ', ['bold']], ['x+1', ['code']]]);
  });

  it('stay for money, in code, after an open backquote, in two looks and beside a formula', () => {
    assert.equal(typed(caretEnd(text('from $5 to 10$'))), null);
    assert.equal(typed(caretEnd(text('$x+1$', marks.code!.create()))), null);
    assert.equal(typed(caretEnd(text('`$x+1$'))), null);
    assert.equal(typed(caretEnd(text('$x'), text('+1$', marks.bold!.create()))), null);
    assert.equal(typed(caretEnd(math('y'), text('$x+1$'))), null);
    assert.equal(typed(caretEnd(text('$x+1$', ins('sg_1')))), null);
  });

  it('stay in the title, not in a later heading', () => {
    const page = doc(title(text('$x+1$')), title(text('$x+1$')));
    assert.equal(typed(stateOf(page, 6)), null);
    assert.ok(typed(stateOf(page, 13)));
    assert.equal(takesFormula(stateOf(page, 1), { from: 1, to: 1 }), false);
  });

  it('are the person\u2019s own or saved while they suggest, never someone else\u2019s', () => {
    const mine = (id: string) => id === 'sg_me';
    const standing = (...on: Mark[]) => turnAtCaret(caretEnd(text('$x+1$', ...on)), ' ', mine)?.standing ?? null;
    assert.deepEqual([standing(), standing(ins('sg_me')), standing(ins('sg_them')), standing(del('sg_me'))], ['saved', 'own', null, null]);
    // The doc's words with a sign the person adds: a suggestion over the doc's, once their sign is out of the way.
    const closed = turnAtCaret(caretEnd(text('$x+1'), text('$', ins('sg_me'))), ' ', mine)!;
    assert.deepEqual([closed.standing, closed.added], ['saved', [{ from: 5, to: 6, text: '$' }]]);
    assert.equal(turnAtCaret(caretEnd(text('$x', ins('sg_them')), text('+1$', ins('sg_me'))), ' ', mine), null);
  });

  it('turn in what was pasted only, from the last to the first', () => {
    const state = stateOf(doc(para(text('$a+1$ and $b+1$ and $c+1$'))));
    assert.deepEqual(turnsIn(state, { from: 5, to: 26 }, null).map(each => each.tex), ['c+1', 'b+1']);
  });
});

describe('a formula and the rest of the page', () => {
  const page = doc(para(text('alpha '), math('alpha'), text(' beta')));

  it('is not found in, nor counted', () => {
    assert.deepEqual(findMatches(page, 'alpha', false).map(match => match.from), [1]);
    assert.deepEqual(countDoc(page, [], () => null).tab, { words: 2, punctuation: 0, segmented: 2, characters: 11 });
  });

  it('stays while the code button turns the words beside it to code, then turns to text with them, or on its own', () => {
    const presses = (from: number, to: number, times: number) => {
      let state = stateOf(doc(para(text('a '), math('x+1'), text(' b'))), from, to);
      return Array.from({ length: times }, () => {
        toggleCode(state, tr => (state = state.apply(tr)));
        const looks: string[] = [];
        state.doc.firstChild!.forEach(node => looks.push(node.marks.some(mark => mark.attrs.language) ? `$${node.text}$` : node.marks.length ? `\`${node.text}\`` : node.text!));
        return looks.join('');
      });
    };
    assert.deepEqual(presses(1, 8, 3), ['`a `$x+1$` b`', 'a x+1 b', '`a x+1 b`']);
    assert.deepEqual(presses(3, 6, 2), ['a x+1 b', 'a `x+1` b']);
  });

  it('takes a command cut in two whole for a comment on it', () => {
    assert.deepEqual(wholeCommands('a+\\alpha b', { from: 4, to: 6 }), { from: 2, to: 8 });
    assert.deepEqual(wholeCommands('a+b', { from: 0, to: 1 }), { from: 0, to: 1 });
  });
});
