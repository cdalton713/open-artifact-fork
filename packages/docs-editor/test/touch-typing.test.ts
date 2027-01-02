import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeHistory, history, undo } from 'prosemirror-history';
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { SYNCED } from '../src/editor/binding.ts';
import { splitsItem } from '../src/editor/browser-split.ts';
import { schema } from '../src/editor/schema.ts';
import { cellWithWord, inCode, isAppleTouch, isMacSafari, picks, picksMarks, rewrites, touchKeyboard } from '../src/editor/touch-keyboard.ts';
import { insertMenusPlugin } from '../src/insert/plugin.ts';
import { markDecidedHere } from '../src/suggest/focused-card.ts';

const { nodes } = schema;
type Block = string | PMNode;
const p = (text: Block, attrs: Record<string, unknown> | null = null): PMNode => (typeof text === 'string' ? nodes.paragraph!.create(attrs, text ? schema.text(text) : null) : text);
const code = (text: string) => nodes.codeBlock!.create(null, schema.text(text));
const table = (...cells: Block[]) => nodes.table!.create(null, nodes.tableRow!.create(null, cells.map(cell => nodes.cell!.create(null, p(cell)))));
const li = (...blocks: Block[]) => nodes.listItem!.create(null, blocks.map(block => p(block)));
const ul = (...items: PMNode[]) => nodes.list!.create({ kind: 'bullet' }, items);

/** A state with the selection at `|`, or between two of them, in lines written once in the doc. */
function stateAt(blocks: Block[], from: string, to = from, plugins: Plugin[] = []): EditorState {
  const doc = nodes.doc!.create(null, blocks.map(block => p(block)));
  const find = (place: string) => {
    let pos = -1;
    doc.descendants((node, at) => {
      if (pos < 0 && node.isTextblock && node.textContent === place.replace('|', '')) pos = at + 1 + place.indexOf('|');
    });
    assert.ok(pos >= 0, `no line ${place}`);
    return pos;
  };
  return EditorState.create({ doc, plugins, selection: TextSelection.create(doc, find(from), find(to)) });
}

const device = (platform: string, vendor: string, maxTouchPoints: number) => ({ platform, vendor, maxTouchPoints });
const IPHONE = device('iPhone', 'Apple Computer, Inc.', 5);
const IPAD = device('MacIntel', 'Apple Computer, Inc.', 5);
const SAFARI = device('MacIntel', 'Apple Computer, Inc.', 0);
const OTHERS = [device('MacIntel', 'Google Inc.', 0), device('Win32', 'Google Inc.', 10), device('Linux armv81', 'Google Inc.', 5), device('Linux x86_64', '', 0)];

describe('the devices whose keyboards need help', () => {
  it('are iPhones and iPads, also one that says it is a Mac', () => {
    assert.deepEqual([IPHONE, IPAD, device('iPad', 'Apple Computer, Inc.', 5)].map(isAppleTouch), [true, true, true]);
    assert.deepEqual([SAFARI, ...OTHERS].map(isAppleTouch), [false, false, false, false, false]);
  });

  it('are Macs in Safari, for a word being composed', () => {
    assert.deepEqual([SAFARI, IPHONE, IPAD, ...OTHERS].map(isMacSafari), [true, false, false, false, false, false, false]);
  });

  it('and no other gets any of it', () => {
    for (const other of OTHERS) assert.deepEqual(touchKeyboard(other), []);
  });
});

describe('the keyboard for code', () => {
  /** The attributes the editor has with the selection there. */
  const keyboard = (from: string, to = from) => {
    const state = stateAt(['Words', code('let a = 1'), code('let b = 2')], from, to, touchKeyboard(IPHONE));
    return Object.assign({}, ...state.plugins.map(({ props: { attributes } }) => (typeof attributes === 'function' ? attributes(state) : attributes))) as Record<string, string>;
  };

  it('neither corrects nor capitalizes while the caret is in code', () => {
    assert.deepEqual(keyboard('let| a = 1'), { autocorrect: 'off', autocapitalize: 'none' });
    assert.deepEqual(keyboard('|let a = 1', 'let b| = 2'), { autocorrect: 'off', autocapitalize: 'none' });
  });

  it('is the usual one in text, and where a selection leaves the code', () => {
    assert.deepEqual(keyboard('Wo|rds'), {});
    assert.deepEqual(keyboard('Wo|rds', 'let| a = 1'), {});
    assert.equal(inCode(stateAt(['Words'], 'Wo|rds').selection), false);
  });
});

describe('a Korean word at the end of its cell', () => {
  const cell = (line: string) => {
    const state = stateAt(['가나', table('다라', '마 b', 'ㅏ', '漢字')], line);
    return cellWithWord(state) !== null;
  };

  it('is one the keyboard would go on with in the next cell', () => {
    assert.equal(cell('다라|'), true);
    assert.equal(cell('다|라'), true);
    assert.equal(cell('ㅏ|'), true);
  });

  it('is not there after a letter that joins nothing, at the start, or outside a table', () => {
    assert.equal(cell('마 b|'), false);
    assert.equal(cell('漢字|'), false);
    assert.equal(cell('|다라'), false);
    assert.equal(cell('가나|'), false);
  });
});

describe('a choice made in a menu', () => {
  const state = () => {
    const before = stateAt(['Say :smi'], 'Say :sm|i', undefined, [insertMenusPlugin()]);
    return before.apply(before.tr.insertText('i', before.selection.from, before.selection.from + 1));
  };
  const word = (before: EditorState) => ({ from: before.selection.from - 4, to: before.selection.from });

  it('writes in place of what opened the menu', () => {
    const before = state();
    const { from, to } = word(before);
    assert.equal(picks(before.tr.insertText('😄', from, to), before), true);
    assert.equal(picks(before.tr.replaceWith(from, to, nodes.date!.create()), before), true);
  });

  it('is not made by typing on, by deleting, or by the word being composed', () => {
    const before = state();
    const { from, to } = word(before);
    assert.equal(picks(before.tr.insertText('l'), before), false);
    assert.equal(picks(before.tr.delete(from, to), before), false);
    assert.equal(picks(before.tr.insertText('😄', from, to).setMeta('composition', 1), before), false);
    const plain = stateAt(['Say smi'], 'Say smi|', undefined, [insertMenusPlugin()]);
    assert.equal(picks(plain.tr.insertText('😄', plain.selection.from - 3, plain.selection.from), plain), false);
  });
});

describe('a Korean word the keyboard must not go on with', () => {
  const suggested = (text: string, id = 's1') => p('a', null).copy(Fragment.from([schema.text('a'), schema.text(text, [schema.marks.suggestIns!.create({ suggestId: id })])]));
  const synced = (tr: Transaction) => tr.setMeta(SYNCED, true);

  it('is one Undo or Redo wrote over', () => {
    let state = stateAt(['가'], '가|', undefined, [history()]);
    state = state.apply(state.tr.insertText('나'));
    let undone: Transaction | null = null;
    undo(state, tr => (undone = tr));
    assert.equal(rewrites(undone!, state), true);
    assert.equal(rewrites(state.tr.insertText('다'), state), false);
    const latin = stateAt(['ab'], 'ab|', undefined, [history()]);
    const typed = latin.apply(latin.tr.insertText('c'));
    undo(typed, tr => (undone = tr));
    assert.equal(rewrites(undone!, typed), false);
  });

  it('is one of a suggestion this page just decided', () => {
    const state = stateAt([suggested('가나')], 'a가나|');
    const accept = () => synced(state.tr.removeMark(2, 4, schema.marks.suggestIns!));
    assert.equal(rewrites(accept(), state), false);
    markDecidedHere(['s1']);
    assert.equal(rewrites(accept(), state), true);
    assert.equal(rewrites(synced(state.tr.insertText('b', 1)), state), false);
  });

  it('is one before letters that are to be bold', () => {
    const state = stateAt(['가나', 'ab'], '가나|');
    const bold = [schema.marks.bold!.create()];
    assert.equal(picksMarks(state.tr.setStoredMarks(bold), state), true);
    assert.equal(picksMarks(state.tr.setStoredMarks(null), state), false);
    assert.equal(picksMarks(state.tr.setStoredMarks(bold).insertText('b'), state), false);
    const latin = stateAt(['가나', 'ab'], 'ab|');
    assert.equal(picksMarks(latin.tr.setStoredMarks(bold), latin), false);
  });
});

describe('a list item the browser splits itself', () => {
  const below = ul(li('Below'));
  const state = (line = 'one|two', ...rest: PMNode[]) => stateAt([ul(li('onetwo', ...(rest.length ? rest : [below])), li('Next'))], line);

  /** What Safari makes of Enter at the caret: all of the item but the end of its line stays with the first half. */
  const browser = (before: EditorState, { after = 'two', keeps = true, atEnd = false } = {}): Transaction => {
    const { $from } = before.selection;
    const rest = keeps ? $from.node(-1).children.slice(1) : [];
    const halves = Fragment.from([li('', ...rest), li(after)]);
    return before.tr.step(
      before.tr.replace($from.pos, atEnd ? $from.end(-1) : $from.after(-1), new Slice(halves, 2, atEnd ? 1 : 0)).steps[0]!,
    );
  };

  it('is told by what is left where', () => {
    const before = state();
    for (const atEnd of [false, true]) {
      const tr = browser(before, { atEnd });
      assert.equal(tr.doc.toString(), 'doc(list(listItem(paragraph("one"), list(listItem(paragraph("Below")))), listItem(paragraph("two")), listItem(paragraph("Next"))))');
      assert.equal(splitsItem(tr, before), true);
      assert.equal(splitsItem(closeHistory(tr).setMeta('composition', 3), before), true);
    }
  });

  it('is told at both ends of the line', () => {
    assert.equal(splitsItem(browser(state('onetwo|'), { after: '' }), state('onetwo|')), true);
    assert.equal(splitsItem(browser(state('|onetwo'), { after: 'onetwo' }), state('|onetwo')), true);
  });

  it('is none of the changes made any other way', () => {
    const before = state();
    assert.equal(splitsItem(browser(before, { after: 'tw' }), before), false, 'a letter is lost');
    assert.equal(splitsItem(browser(before, { keeps: false }), before), false, 'what is below is lost');
    assert.equal(splitsItem(before.tr.split(before.selection.from, 2), before), false, 'the editor’s own Enter');
    assert.equal(splitsItem(browser(before).setMeta('paste', true), before), false);
    assert.equal(splitsItem(browser(before).setMeta('addToHistory', false), before), false);
    const plain = stateAt([ul(li('onetwo'), li('Next'))], 'one|two');
    assert.equal(splitsItem(browser(plain), plain), false, 'an item with nothing below its line');
  });
});
