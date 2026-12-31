import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeHistory, redoDepth, undoDepth } from 'prosemirror-history';
import { EditorState, type Transaction } from 'prosemirror-state';
import { editHistory, HISTORY_WORDS, redo, undo } from '../src/editor/edit-history.ts';
import { schema } from '../src/editor/schema.ts';

function setup() {
  const notices: string[] = [];
  const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create({ bid: 'b' }, schema.text('Plan')));
  let state = EditorState.create({ doc, plugins: editHistory(text => notices.push(text)) });
  function dispatch(tr: Transaction) { state = state.apply(tr); }
  return {
    notices,
    get text() { return state.doc.textContent; },
    get depths() { return [undoDepth(state), redoDepth(state)]; },
    write(at: number, text: string, size = 0) { dispatch(closeHistory(state.tr).insertText(text, at + 1, at + size + 1)); },
    type(text: string) { for (const ch of text) dispatch(state.tr.insertText(ch, state.doc.content.size - 1)); },
    remote(at: number, size: number, text: string) {
      dispatch(state.tr.insertText(text, at + 1, at + size + 1).setMeta('docSynced', true).setMeta('addToHistory', false));
    },
    undo() { return undo(state, dispatch); },
    redo() { return redo(state, dispatch); },
  };
}

test('a rewrite inside a typing group survives undo and is never offered as a redo', () => {
  const page = setup();
  page.type(' Firm.');
  page.remote(5, 4, 'Solid');
  assert.ok(page.undo());
  assert.equal(page.text, 'Plan Solid.');
  assert.deepEqual(page.depths, [0, 0]);
  assert.deepEqual(page.notices, [HISTORY_WORDS.rewritten]);
  assert.equal(page.redo(), false);
});

test('skipping a rewritten step keeps maps for earlier typing and its redo', () => {
  const page = setup();
  page.write(4, ' Friday');
  page.write(0, 'New ');
  page.remote(1, 2, 'EXT YEAR');
  page.undo();
  assert.equal(page.text, 'NEXT YEAR Plan');
  assert.deepEqual(page.notices, [HISTORY_WORDS.skipped]);
  assert.deepEqual(page.depths, [0, 1]);
  page.redo();
  assert.equal(page.text, 'NEXT YEAR Plan Friday');
  page.undo();
  assert.equal(page.text, 'NEXT YEAR Plan');
});

test('remote words outside the typing remain in place through undo and redo', () => {
  const page = setup();
  page.type(' ✨!');
  page.remote(0, 0, 'New ');
  page.undo();
  assert.equal(page.text, 'New Plan');
  page.redo();
  assert.equal(page.text, 'New Plan ✨!');
  assert.deepEqual(page.notices, []);
});

test('redo leaves a replacement of restored words alone', () => {
  const page = setup();
  page.write(0, 'Draft', 4);
  page.undo();
  page.remote(1, 2, 'ick');
  page.redo();
  assert.equal(page.text, 'Pickn');
  assert.deepEqual(page.depths, [0, 0]);
  assert.deepEqual(page.notices, [HISTORY_WORDS.redo]);
});

function setupBlocks(...texts: string[]) {
  const notices: string[] = [];
  const { doc, paragraph } = schema.nodes;
  let state = EditorState.create({ doc: doc!.create(null, texts.map((text, n) => paragraph!.create({ bid: `b${n}` }, schema.text(text)))), plugins: editHistory(text => notices.push(text)) });
  const start = (index: number) => {
    let at = 0;
    for (let n = 0; n < index; n++) at += state.doc.child(n).nodeSize;
    return at;
  };
  const dispatch = (tr: Transaction) => { state = state.apply(tr); };
  /** Moves a block before another, with the id a drop gives it. */
  const moved = (from: number, to: number, bid: string) => {
    const block = state.doc.child(from);
    const tr = state.tr.delete(start(from), start(from + 1));
    return tr.insert(tr.mapping.map(start(to)), paragraph!.create({ bid }, block.content));
  };
  return {
    notices,
    get texts() { return state.doc.children.map(block => block.textContent); },
    move(from: number, to: number) { dispatch(moved(from, to, 'mine')); },
    remoteMove(from: number, to: number) { dispatch(moved(from, to, 'theirs').setMeta('addToHistory', false)); },
    remoteType(index: number, text: string) { dispatch(state.tr.insertText(text, start(index) + 1).setMeta('addToHistory', false)); },
    undo() { return undo(state, dispatch); },
    redo() { return redo(state, dispatch); },
  };
}

test('undo puts a moved block back once, around what was typed elsewhere', () => {
  const page = setupBlocks('One', 'Two', 'Three');
  page.move(0, 3);
  page.remoteType(0, 'New ');
  assert.deepEqual(page.texts, ['New Two', 'Three', 'One']);
  assert.ok(page.undo());
  assert.deepEqual(page.texts, ['One', 'New Two', 'Three']);
  assert.ok(page.redo());
  assert.deepEqual(page.texts, ['New Two', 'Three', 'One']);
  assert.deepEqual(page.notices, []);
});

test('a moved block that someone moved on stays where they put it, once', () => {
  const page = setupBlocks('One', 'Two', 'Three');
  page.move(0, 3);
  page.remoteMove(2, 1);
  assert.ok(page.undo());
  assert.deepEqual(page.texts, ['Two', 'One', 'Three']);
  assert.deepEqual(page.notices, [HISTORY_WORDS.rewritten]);
  assert.equal(page.redo(), false);
});
