import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Fragment, Slice } from 'prosemirror-model';
import { EditorState, type Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { useDocs } from '../src/app/store.ts';
import { SYNCED } from '../src/editor/binding.ts';
import { editHistory, undo } from '../src/editor/edit-history.ts';
import { schema } from '../src/editor/schema.ts';
import { closeOffer, markdownOffers, maybeMarkdown, offerIn, overWholeLines, takeOffer } from '../src/paste/offer.ts';
import { useSuggestMode } from '../src/suggest/mode.ts';
import { type Block, caret, li, p, shown, table, ul } from './press.ts';

const { nodes } = schema;
const TEXT = '# Title\nbody text';

/** An editor over `blocks` with the caret at `line` (`tw|o`, or `one|-tw|o` over a selection), where text can be pasted. */
function open(blocks: Block[], line: string) {
  const plugin: Plugin = markdownOffers();
  const doc = nodes.doc!.create(null, blocks.map(block => p(block)));
  const [from, to = from] = line.split(/(?<=\|.*)-(?=.*\|)/).map(place => {
    let pos = -1;
    doc.descendants((node, at) => void (pos < 0 && node.isTextblock && node.textContent === place.replace('|', '') && (pos = at + 1 + place.indexOf('|'))));
    return pos;
  });
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, from!, to), plugins: [plugin, ...editHistory(() => {})] });
  const view = {
    get state() {
      return state;
    },
    editable: true,
    dispatch: (tr: Transaction) => (state = state.apply(tr)),
    focus: () => {},
  } as object as EditorView;
  const props = plugin.props as Record<string, (...args: unknown[]) => unknown> & { handleDOMEvents: Record<string, (...args: unknown[]) => unknown> };
  return {
    view,
    paste(text: string) {
      const event = { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') } };
      const slice = Slice.maxOpen(Fragment.from(text.split('\n').map(words => p(words))));
      props.handleDOMEvents.paste!.call(plugin, view, event);
      props.transformPasted!.call(plugin, slice, view, true);
      props.handlePaste!.call(plugin, view, event, slice);
      view.dispatch(state.tr.replaceSelection(slice).setMeta('paste', true));
      return this;
    },
    edit(change: (tr: Transaction) => Transaction, theirs = false) {
      const tr = change(state.tr);
      view.dispatch(theirs ? tr.setMeta(SYNCED, true) : tr);
      return this;
    },
    key(key: string) {
      props.handleKeyDown!.call(plugin, view, { key });
      return this;
    },
    asks: () => offerIn(state)?.shown ?? null,
    now: () => `${state.doc.children.map(shown).join(' ')} at ${caret(state)}`,
  };
}

const { writable } = useDocs.getState();
beforeEach(() => useDocs.setState({ writable: true }));
afterEach(() => {
  useSuggestMode.setState({ suggesting: false });
  useDocs.setState({ writable });
});

describe('the question about pasted words that may be Markdown', () => {
  it('comes with words on a line of their own', () => {
    assert.equal(open(['a', '', 'b'], '|').paste(TEXT).asks(), TEXT);
    assert.equal(open(['a', 'old', 'b'], '|old-old|').paste('- one').asks(), '- one');
    assert.equal(open([ul('one', '')], '|').paste(TEXT).asks(), TEXT);
  });

  it('not inside other words, nor with nothing to ask about', () => {
    assert.equal(open(['abc'], 'a|bc').paste(TEXT).asks(), null);
    assert.equal(open(['abc'], 'abc|').paste(TEXT).asks(), null);
    assert.equal(open([''], '|').paste('just a sentence').asks(), null);
    assert.equal(open([''], '|').paste('see **this**').asks(), null);
  });

  it('in a cell, about lists only', () => {
    assert.equal(open([table('', 'b')], '|').paste('- one').asks(), '- one');
    assert.equal(open([table('', 'b')], '|').paste(TEXT).asks(), null);
  });

  it('not in Suggesting, nor for someone who only reads', () => {
    useSuggestMode.setState({ suggesting: true });
    assert.equal(open([''], '|').paste(TEXT).asks(), null);
    useSuggestMode.setState({ suggesting: false });
    useDocs.setState({ writable: false });
    assert.equal(open([''], '|').paste(TEXT).asks(), null);
  });

  it('goes when the person goes on with something else', () => {
    const asked = () => open(['a', ''], '|').paste(TEXT);
    assert.equal(asked().edit(tr => tr.insertText('x')).asks(), null);
    assert.equal(asked().edit(tr => tr.setSelection(TextSelection.create(tr.doc, 1))).asks(), null);
    assert.equal(asked().key('Escape').asks(), null);
    assert.equal(asked().key('a').asks(), TEXT);
    const undone = asked();
    undo(undone.view.state, undone.view.dispatch);
    assert.deepEqual([undone.asks(), undone.now()], [null, 'a _ at |']);
  });

  it('stays with its words while somebody else writes around them, and goes when they write in them', () => {
    const around = open(['a', '', 'b'], '|').paste(TEXT).edit(tr => tr.insertText('more ', 1), true);
    assert.equal(around.asks(), TEXT);
    const { from, to } = offerIn(around.view.state)!;
    assert.equal(around.view.state.doc.textBetween(from, to, '\n'), TEXT);
    assert.equal(around.edit(tr => tr.insertText('x', from + 3), true).asks(), null);
    const inside = open([''], '|').paste(TEXT);
    assert.equal(inside.edit(tr => tr.setNodeAttribute(0, 'bid', 'b1'), true).asks(), TEXT);
    assert.equal(inside.edit(tr => tr.setNodeAttribute(0, 'heading', 1), true).asks(), null);
  });
});

describe('the answer', () => {
  it('Apply puts the words in as Markdown, and one Undo brings them back', () => {
    const page = open(['a', '', 'b'], '|').paste(TEXT);
    takeOffer(page.view);
    assert.deepEqual([page.now(), page.asks()], ['a #Title body text b at body text|', null]);
    undo(page.view.state, page.view.dispatch);
    assert.deepEqual([page.now(), page.asks()], ['a # Title body text b at body text|', null]);
  });

  it('goes on with the list it is asked about in, and makes one in a cell', () => {
    const item = open([ul('one', '')], '|').paste('- two\nmore');
    takeOffer(item.view);
    assert.equal(item.now(), 'ul[one, two] more at more|');
    const cell = open([table('', 'b')], '|').paste('- one');
    takeOffer(cell.view);
    assert.equal(cell.now(), 'table[ul[one], b] at one|');
  });

  it('Dismiss leaves the words as they are', () => {
    const page = open([''], '|').paste(TEXT);
    const before = page.now();
    closeOffer(page.view);
    assert.deepEqual([page.asks(), page.now()], [null, before]);
  });

  it('nothing changes once the page is read only', () => {
    const page = open([''], '|').paste(TEXT);
    useDocs.setState({ writable: false });
    takeOffer(page.view);
    assert.match(page.now(), /^# Title body text/);
  });
});

describe('what is asked about', () => {
  it('is text that did not come in as Markdown', () => {
    assert.equal(maybeMarkdown('', TEXT, false), TEXT);
    assert.equal(maybeMarkdown('', '- one\n- two', false), null);
    assert.equal(maybeMarkdown('', '  ', false), null);
  });

  it('over whole lines, as deep as each other', () => {
    const whole = (blocks: Block[], line: string) => overWholeLines(open(blocks, line).view.state);
    assert.equal(whole(['one', 'two', 'three'], '|one-two|'), true);
    assert.equal(whole(['one', 'two', 'three'], '|one-|three'), true);
    assert.equal(whole(['one', 'two'], 'o|ne-two|'), false);
    assert.equal(whole(['one', 'two'], '|one-tw|o'), false);
    assert.equal(whole([ul(li('one', 'more'), 'two')], '|one-two|'), false);
    assert.equal(whole(['one'], 'one|'), false);
  });
});
