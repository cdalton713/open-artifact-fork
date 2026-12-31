import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { type Command, EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { widestLine } from '../src/code/code-width.ts';
import { type Edit, enterInCode, indentCode, indentStep, moveLines, newIndentedLine, outdentCode } from '../src/code/indent.ts';
import { renameLanguages, storedLanguage } from '../src/code/language-name.ts';
import { drawnName } from '../src/code/languages.ts';
import { nextItem } from '@openartifactsai/docs-core';
import { codeSelected } from '../src/code/selected-code.ts';
import { caretInDropped } from '../src/editor/block-drag.ts';
import { emptyCodeToText, setBlockStyle, toggleCodeBlock } from '../src/editor/commands.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes, marks } = schema;
const para = (text = '') => nodes.paragraph!.create(null, text ? schema.text(text) : null);
const code = (text = '', language: string | null = null) => nodes.codeBlock!.create({ language }, text ? schema.text(text) : null);
const doc = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);
const at = (of: PMNode, from: number, to = from) => EditorState.create({ doc: of, selection: TextSelection.create(of, from, to) });
const run = (state: EditorState, command: Command): EditorState | null => {
  let next: EditorState | null = null;
  return command(state, tr => (next = state.apply(tr))) ? (next ?? state) : null;
};
const applied = (text: string, edits: readonly Edit[]) => edits.toReversed().reduce((now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to), text);

describe('moving lines of code in and out', () => {
  it('goes by the first indented line: a tab, two spaces, or else four', () => {
    assert.equal(indentStep('a\n\tb\n  c'), '\t');
    assert.equal(indentStep('a\n  b'), '  ');
    assert.equal(indentStep('a\n    b\n  c'), '    ');
    assert.equal(indentStep('a\n   b'), '    ');
    assert.equal(indentStep('a\nb'), '    ');
    assert.equal(indentStep(''), '    ');
  });

  it('puts one step in at the cursor, and moves every line of a selection', () => {
    assert.equal(applied('ab', moveLines('ab', 1, 1, false)), 'a    b');
    const text = 'a\n  b\n\nc';
    assert.equal(applied(text, moveLines(text, 0, text.length, false)), '  a\n    b\n\n  c', 'a blank line stays blank');
    assert.equal(applied(text, moveLines(text, 0, 2, false)), '  a\n  b\n\nc', 'a line only reached by its start stays');
  });

  it('takes out up to one step, whatever is there', () => {
    const text = '    a\n  b\n\tc\nd';
    assert.equal(applied(text, moveLines(text, 0, text.length, true)), 'a\nb\nc\nd');
    assert.deepEqual(moveLines('a\nb', 0, 3, true), []);
  });

  it('starts a new line as far in as this one, and clears a line with nothing on it', () => {
    assert.deepEqual(newIndentedLine('  ab', 4, 4, false), { from: 4, to: 4, insert: '\n  ' });
    assert.deepEqual(newIndentedLine('  ab', 3, 4, false), { from: 3, to: 4, insert: '\n  ' });
    assert.deepEqual(newIndentedLine('a\n  ', 4, 4, false), { from: 2, to: 4, insert: '\n' });
    assert.equal(newIndentedLine('ab', 2, 2, false), null);
    assert.equal(newIndentedLine('  - ab', 6, 6, true), null, 'a Markdown list goes on by its own rule');
    assert.deepEqual(newIndentedLine('  - ab', 6, 6, false), { from: 6, to: 6, insert: '\n  ' });
  });

  it('works on the block the selection is in', () => {
    const page = doc(para('x'), code('a\n  b'));
    const indented = run(at(page, 4, 9), indentCode)!;
    assert.equal(indented.doc.child(1).textContent, '  a\n    b');
    assert.equal(run(indented, outdentCode)!.doc.child(1).textContent, 'a\n  b');
    assert.equal(run(at(page, 9), enterInCode)!.doc.child(1).textContent, 'a\n  b\n  ');
    assert.equal(run(at(page, 1), indentCode), null, 'a paragraph has its own Tab');
    assert.equal(run(at(page, 1, 6), indentCode), null);
  });

  it('keeps the key without a change where nothing can move, and leaves suggested code alone', () => {
    const page = doc(code('ab'));
    const state = at(page, 1);
    assert.equal(run(state, outdentCode), state);
    const suggested = doc(nodes.codeBlock!.create(null, [schema.text('a'), schema.text('b', [marks.suggestIns!.create({ suggestId: 's' })])]));
    assert.equal(run(at(suggested, 1), indentCode), null);
  });
});

describe('code to text and back', () => {
  const broken = (attrs?: PMNode['attrs']) => nodes.paragraph!.create(attrs ?? null, [schema.text('a'), nodes.hardBreak!.create(), schema.text('b')]);
  const kinds = (state: EditorState | null) => state!.doc.children.map(node => `${node.type.name}(${node.content.content.map(child => child.text ?? child.type.name).join(',')})`);

  it('keeps its lines apart', () => {
    assert.deepEqual(kinds(run(at(doc(broken()), 1), toggleCodeBlock)), ['codeBlock(a\nb)']);
    assert.deepEqual(kinds(run(at(doc(code('a\nb')), 1), toggleCodeBlock)), ['paragraph(a,hardBreak,b)']);
    assert.deepEqual(kinds(run(at(doc(code('a\nb')), 1), setBlockStyle('h2'))), ['paragraph(a,hardBreak,b)']);
    assert.deepEqual(kinds(run(at(doc(broken({ heading: 1 })), 1), setBlockStyle('code'))), ['codeBlock(a\nb)']);
    assert.deepEqual(kinds(run(run(at(doc(code('a\n\n  b')), 1), toggleCodeBlock)!, toggleCodeBlock)), ['codeBlock(a\n\n  b)']);
  });
});

describe('Enter and Backspace in code', () => {
  it('goes on with a Markdown list: the same bullet, the next number, a task not done', () => {
    assert.equal(nextItem('- a'), '- ');
    assert.equal(nextItem('  * [x] a'), '  * [ ] ');
    assert.equal(nextItem('9) a'), '10) ');
    assert.equal(nextItem('- '), null);
    assert.equal(nextItem('- [ ] '), null);
    assert.equal(nextItem('a'), null);
  });

  it('turns an empty block into a paragraph, one level out', () => {
    const empty = run(at(doc(para('x'), code()), 4), emptyCodeToText)!;
    assert.equal(empty.doc.toString(), 'doc(paragraph("x"), paragraph)');
    const quoted = run(at(doc(nodes.blockquote!.create(null, [code()]), para('x')), 2), emptyCodeToText)!;
    assert.equal(quoted.doc.toString(), 'doc(paragraph, paragraph("x"))');
    assert.equal(run(at(doc(code('a')), 1), emptyCodeToText)!.doc.toString(), 'doc(paragraph("a"))', 'at the very start of the text');
    assert.equal(run(at(doc(para('x'), code('a')), 4), emptyCodeToText), null);
  });

  it('leaves an empty block in a list item to go like any empty line there', () => {
    const item = nodes.listItem!.create(null, [para('x'), code()]);
    const list = doc(nodes.list!.create(null, [item]));
    assert.equal(run(at(list, 6), emptyCodeToText), null);
  });
});

describe('the language of a block someone writes', () => {
  it('is kept by the name the page has for it', () => {
    assert.equal(storedLanguage('js'), 'javascript');
    assert.equal(storedLanguage('mermaid'), 'mermaid');
    assert.equal(storedLanguage('klingon'), null);
    assert.equal(storedLanguage(null), null);
  });

  it('is renamed in the blocks an edit touched, and only there', () => {
    const state = at(doc(para('x'), code('a', 'js'), code('b', 'py')), 1);
    const typed = state.tr.insertText('c', 4);
    const renamed = renameLanguages([typed], state.apply(typed), false)!;
    assert.deepEqual([renamed.doc.child(1).attrs.language, renamed.doc.child(2).attrs.language], ['javascript', 'py']);
    assert.equal(renameLanguages([typed], state.apply(typed), true), null, 'while suggesting, a block that was there keeps its settings');
    const put = state.tr.insert(3, code('n', 'sh'));
    assert.equal(renameLanguages([put], state.apply(put), true)!.doc.child(1).attrs.language, 'bash');
  });
});

describe('a code block selected whole', () => {
  it('is named by what it draws', () => {
    assert.equal(drawnName('mermaid'), 'Mermaid diagram');
    assert.equal(drawnName('tex'), 'LaTeX block');
    assert.equal(drawnName('python'), null);
    assert.equal(drawnName(null), null);
  });

  it('says how to reach its Source button and its actions', () => {
    assert.equal(codeSelected('mermaid', true, '⌘F6'), 'Diagram selected, press Enter to reach its Source button, or ⌘F6 to reach its actions');
    assert.equal(codeSelected('mermaid', true, null), 'Diagram selected, press Enter to reach its Source button');
    assert.equal(codeSelected('mermaid', false, null), 'Diagram selected');
    assert.equal(codeSelected('csv', true, '⌘F6'), 'CSV block selected, press Enter to reach its Source button, or ⌘F6 to reach its actions');
    assert.equal(codeSelected('markdown', false, '⌘F6'), 'Markdown block selected, press ⌘F6 to reach its actions');
    assert.equal(codeSelected('python', false, '⌘F6'), 'Code block selected, press ⌘F6 to reach its actions');
    assert.equal(codeSelected(null, false, null), 'Code block selected');
  });
});

describe('the width plain code asks for', () => {
  const eight = (text: string) => text.length * 8;

  it('is its widest line, a tab counted as two spaces', () => {
    assert.equal(widestLine('ab\nabcd\na', eight), 33);
    assert.equal(widestLine('\tab', eight), 33);
    assert.equal(widestLine('', eight), 0);
  });

  it('measures only the start of a long line, and no more than a page could have room for', () => {
    let longest = 0;
    const measure = (text: string) => {
      longest = Math.max(longest, text.length);
      return text.length;
    };
    assert.equal(widestLine('x'.repeat(4000), measure), Math.ceil(4000 + 4000 / 64));
    assert.equal(longest, 2000);
    assert.equal(widestLine('x'.repeat(4000), eight), 8192);
  });
});

describe('the caret after a drop', () => {
  const dropped = (block: PMNode, event = 'drop') => {
    const state = at(doc(para('One.')), 1);
    const tr = state.tr.insert(state.doc.content.size, block).setMeta('uiEvent', event);
    tr.setSelection(NodeSelection.create(tr.doc, state.doc.content.size));
    return caretInDropped([tr], state.apply(tr));
  };

  it('is at the end of the words of the block that was dropped', () => {
    const caret = dropped(code('let a;', 'javascript'));
    assert.deepEqual([caret?.from, caret?.to, caret?.$from.parent.textContent], [13, 13, 'let a;']);
    assert.equal(dropped(code('let a;'), 'paste'), null, 'only a drop moves it');
  });

  it('stays out of a block without words of its own', () => {
    assert.equal(dropped(nodes.horizontalRule!.create()), null);
  });
});
