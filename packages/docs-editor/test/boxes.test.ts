import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { schema } from '../src/editor/schema.ts';
import { withBoxes } from '../src/paste/boxes.ts';
import { pastePlugin } from '../src/paste/paste.ts';
import { check, done, li, ol, p, shown, ul } from './press.ts';

const look = (slice: Slice) => slice.content.content.map(shown).join(' ');
const boxed = (...blocks: PMNode[]) => look(withBoxes(new Slice(Fragment.from(blocks), 0, 0)));

/** The blocks a paste of plain text is read as, over `[from, to]` of `here`, and whether the page it comes from had its own look. */
function read(text: string, { over = [1, 1], suggesting = false, plain = false, html = '' }: { over?: [number, number]; suggesting?: boolean; plain?: boolean; html?: string } = {}): string | null {
  const doc = schema.nodes.doc!.create(null, over[0] === over[1] ? p('') : p('here'));
  const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, ...over) });
  const { props } = pastePlugin(
    () => {},
    () => suggesting,
  );
  const view = { state } as EditorView;
  const data = { getData: (type: string) => (type === 'text/html' ? html : text) };
  props.handleDOMEvents!.drop!.call(props as never, view, { dataTransfer: data } as DragEvent);
  const slice = props.clipboardTextParser!.call(props as never, text, state.selection.$from, plain, view) as Slice | null;
  return slice && look(slice);
}

describe('boxes at the start of pasted items', () => {
  it('make the list a checklist, whichever item has one', () => {
    assert.equal(boxed(ul('[ ] a', '[x] b')), 'check[a, +b]');
    assert.equal(boxed(ul('a', '[X] b')), 'check[a, +b]');
    assert.equal(boxed(ul('[] a', 'b')), 'check[a, b]');
    assert.equal(boxed(ul('[ ] [x] a', 'b')), 'check[[x] a, b]', 'one box to an item');
    assert.equal(boxed(check(done('[ ] a'), '[x] b', 'c')), 'check[+[ ] a, +b, c]', 'beside one that is drawn');
  });

  it('only that list, not the one around it', () => {
    assert.equal(boxed(ul(li('a', ul('[x] b')), 'c')), 'ul[a check[+b], c]');
  });

  it('are words in a numbered list, or where no word follows them', () => {
    assert.equal(boxed(ol('[ ] a', '[x] b')), 'ol[[ ] a, [x] b]');
    assert.equal(boxed(ul('[x]a', '[note] b', '[ ]')), 'ul[[x]a, [note] b, [ ]]');
    assert.equal(boxed(p('[x] a')), '[x] a');
  });

  it('keep the look of the words after them', () => {
    const line = schema.nodes.paragraph!.create(null, [schema.text('[x] '), schema.text('b', [schema.marks.bold!.create()])]);
    const item = withBoxes(new Slice(Fragment.from(ul(li(line))), 0, 0)).content.firstChild!.firstChild!;
    assert.equal(item.firstChild!.firstChild!.marks[0]!.type.name, 'bold');
    assert.equal(shown(item), '+b');
  });
});

describe('pasted text with boxes', () => {
  it('is a checklist where its signs are Markdown’s', () => {
    assert.equal(read('- a\n- [x] b'), 'check[a, +b]');
    assert.equal(read('- [ ] a\n- [] b\n- [ ] [x] c'), 'check[a, b, [x] c]');
    assert.equal(read('1. [ ] a\n2. [x] b'), 'ol[[ ] a, [x] b]');
    assert.equal(read('• [ ] a\n• b'), 'ul[[ ] a, b]');
  });

  it('keeps them as words when a page’s own look is left behind', () => {
    assert.equal(read('- [ ] a\n- [x] b', { plain: true, html: '<ul><li>a</li></ul>' }), 'ul[[ ] a, [x] b]');
    assert.equal(read('- [ ] a\n- [x] b', { plain: true }), 'check[a, +b]');
  });
});

describe('Markdown pasted over words', () => {
  it('is read as such while editing', () => {
    assert.equal(read('# T\n\nbody', { over: [1, 5] }), '#T body');
    assert.equal(read('> a\n\nb', { over: [1, 5] }), 'quote[a] b');
  });

  it('while suggesting, only its lists are, or all of it where a list ends it', () => {
    const over = { over: [1, 5] as [number, number], suggesting: true };
    assert.equal(read('# T\n\nbody', over), null);
    assert.equal(read('```\na\n```', over), null);
    assert.equal(read('| a |\n| --- |\n| b |', over), null);
    assert.equal(read('# T\n\n- a\n- [x] b\n\nend', over), '# T check[a, +b] end');
    assert.equal(read('# T\n\n- a\n- [x] b', over), '#T check[a, +b]');
    assert.equal(read('# T\n\nbody', { suggesting: true }), '#T body', 'at a caret, all of it is');
  });
});
