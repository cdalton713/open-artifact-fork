import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { useAnnouncer } from '@openartifactsai/editor-kit';
import type { Node } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { docInputRules } from '../src/editor/input-rules.ts';
import { schema } from '../src/editor/schema.ts';
import { check, done, li, ol, p, press, quote, table, ul } from './press.ts';

/** Types `text` one key at a time into an empty paragraph, or at `pos` in this one, as the editor would, and answers the doc. */
function typed(text: string, block?: Node, pos = 1): Node {
  const plugin = docInputRules();
  let state = EditorState.create({ schema, plugins: [plugin], doc: block && schema.nodes.doc!.create(null, block) });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch(tr: EditorState['tr']) {
      state = state.apply(tr);
    },
  } as unknown as EditorView;
  for (const key of text) {
    const { from, to } = state.selection;
    const insert = () => state.tr.insertText(key, from, to);
    if (!plugin.props.handleTextInput?.call(plugin, view, from, to, key, insert)) view.dispatch(insert());
  }
  return state.doc;
}

const first = (doc: Node) => doc.firstChild!;
const marksOf = (doc: Node) => {
  const out: string[] = [];
  doc.descendants(node => {
    if (node.isText) out.push(`${node.text}:${node.marks.map(mark => mark.type.name).join('+')}`);
  });
  return out;
};

describe('input rules', () => {
  it('# to ###### start headings', () => {
    for (let level = 1; level <= 6; level++) {
      const node = first(typed(`${'#'.repeat(level)} Title`));
      assert.equal(node.type.name, 'paragraph');
      assert.equal(node.attrs.heading, level);
      assert.equal(node.textContent, 'Title');
    }
  });

  it('- + * 1. [] [x] > start lists, checks and quotes', () => {
    for (const sign of ['-', '+', '*']) assert.equal(first(typed(`${sign} a`)).attrs.kind, 'bullet');
    assert.equal(first(typed('1. a')).attrs.kind, 'ordered');
    assert.equal(first(typed('3. a')).attrs.start, 3);
    for (const [sign, checked] of [['[] a', false], ['[ ] a', false], ['[x] a', true]] as const) {
      const list = first(typed(sign));
      assert.equal(list.attrs.kind, 'check');
      assert.equal(list.firstChild!.attrs.checked, checked);
      assert.equal(list.textContent, 'a');
    }
    assert.equal(first(typed('> a')).type.name, 'blockquote');
  });

  it('--- ___ *** draw a divider, ```lang starts a code block', () => {
    for (const rule of ['---', '___ ', '*** ']) assert.equal(first(typed(rule)).type.name, 'horizontalRule', rule);
    for (const signs of ['___', '***']) assert.equal(first(typed(signs)).type.name, 'paragraph', signs);
    const code = first(typed('```ts '));
    assert.equal(code.type.name, 'codeBlock');
    assert.equal(code.attrs.language, 'ts');
  });

  it('**b** *i* _i_ ~~s~~ `c` mark their words', () => {
    assert.deepEqual(marksOf(typed('x **b**')), ['x :', 'b:bold']);
    assert.deepEqual(marksOf(typed('x *i*')), ['x :', 'i:italic']);
    assert.deepEqual(marksOf(typed('x _i_')), ['x :', 'i:italic']);
    assert.deepEqual(marksOf(typed('x ~~s~~')), ['x :', 's:strike']);
    assert.deepEqual(marksOf(typed('x `c`')), ['x :', 'c:code']);
  });

  it('__b__ marks its words too, a name out of code as well; signs alone stay signs', () => {
    assert.deepEqual(marksOf(typed('x __b__')), ['x :', 'b:bold']);
    assert.deepEqual(marksOf(typed('call __init__')), ['call :', 'init:bold']);
    assert.deepEqual(marksOf(typed('a__b__')), ['a__b__:']);
    assert.deepEqual(marksOf(typed('x _:_ y')), ['x _:_ y:']);
    assert.deepEqual(marksOf(typed('$a__b__')), ['$a__b__:']);
  });

  it('in code, or once a ` has begun some, signs stand for themselves', () => {
    for (const line of ['`a --> b', '`a :smile: b', '`a **b** c', 'it`s <-- c', 'a `b` `c __d__']) {
      const shown = marksOf(typed(line)).map(run => run.slice(0, run.lastIndexOf(':'))).join('');
      assert.equal(shown, line.replace('`b`', 'b'), line);
    }
    const code = () => schema.nodes.paragraph!.create(null, schema.text('code', [schema.marks.code!.create()]));
    for (const signs of [':smile:', '-->', '**b**', '~~b~~']) assert.deepEqual(marksOf(typed(signs, code(), 3)), [`co${signs}de:code`], signs);
    assert.deepEqual(marksOf(typed('x `a` --> ')), ['x :', 'a:code', ' → :']);
  });

  it('arrows and :emoji: names become their signs', () => {
    assert.equal(typed('a --> b').textContent, 'a → b');
    assert.equal(typed('a <-- b').textContent, 'a ← b');
    assert.equal(typed('a <-> b').textContent, 'a ↔ b');
    assert.equal(typed('--> b').textContent, '→ b');
    for (const line of ['a-->b', 'A--> b', 'a -->', 'a -->b', 'x---> y']) assert.equal(typed(line).textContent, line);
    assert.equal(typed('hi :smile:').textContent, 'hi 😄');
    assert.equal(typed('你好:smile:').textContent, '你好😄');
    assert.equal(typed('(:smile::+1:').textContent, '(😄👍');
    assert.equal(typed('at 10:100:').textContent, 'at 10💯');
    assert.equal(typed('abc:smile:').textContent, 'abc😄');
    assert.equal(typed('ok :thinking_face: :nosuch:').textContent, 'ok 🤔 :nosuch:');
  });
});

describe('what a screen reader says of a sign that changed', () => {
  it('names both for arrows and emoji, and nothing for bold words', () => {
    const said = () => useAnnouncer.getState().message;
    typed('a --> b');
    assert.match(said(), /^Corrected --> to →\. Press Backspace to undo\./);
    typed('hi :smile:');
    assert.match(said(), /^Corrected :smile: to 😄\. Press Backspace to undo\./);
    const before = useAnnouncer.getState();
    typed('a **b** c');
    assert.equal(useAnnouncer.getState(), before);
  });
});

describe('--- in other blocks', () => {
  it('goes under an empty line in a list item, and stands by itself in a quote', () => {
    assert.equal(press([ul('')], '|', 'type --- x'), 'ul[_ rule  x] at  x|');
    assert.equal(press([quote('')], '|', 'type --- x'), 'quote[rule  x] at  x|');
  });

  it('stays as typed in a cell', () => {
    assert.equal(press([table('', 'b')], '|', 'type --- x'), 'table[--- x, b] at --- x|');
  });
});

describe('[ ] and [x] at the start of an item', () => {
  const three = () => [ul('aa', 'bb', 'cc')];
  const rows: [name: string, blocks: Parameters<typeof press>[0], line: string, keys: string[], now: string][] = [
    ['make the whole list one to tick', three(), '|bb', ['type [x] '], 'check[aa, +bb, cc] at |bb'],
    ['one Undo gives the signs back', three(), '|aa', ['type [ ] ', 'Mod-z'], 'ul[[ ] aa, bb, cc] at [ ] |aa'],
    ['so does Backspace', three(), '|aa', ['type [x] ', 'Backspace'], 'ul[[x] aa, bb, cc] at [x] |aa'],
    ['right after a list sign', [p('')], '|', ['type - [ ] milk'], 'check[milk] at milk|'],
    ['right after a number', [p('')], '|', ['type 1. [x] milk'], 'check[+milk] at milk|'],
    ['tick an item, or clear it', [check('aa', done('bb'))], '|bb', ['type [ ] '], 'check[aa, bb] at |bb'],
    ['stay signs where they would change nothing', [check('aa', done('bb'))], '|bb', ['type [x] '], 'check[aa, +[x] bb] at [x] |bb'],
    ['stay signs in a numbered list', [ol('aa', 'bb')], '|aa', ['type [x] '], 'ol[[x] aa, bb] at [x] |aa'],
    ['on the empty last item begin a list of their own', [ul('aa', '')], '|', ['type [x] y'], 'ul[aa] check[+y] at y|'],
    ['only the list they are typed in', [ul(li('aa', ul('dd', 'ee')), 'cc')], '|dd', ['type [ ] '], 'ul[aa check[dd, ee], cc] at |dd'],
  ];
  for (const [name, blocks, line, keys, now] of rows) it(name, () => assert.equal(press(blocks, line, ...keys), now));
});
