import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, NodeSelection, Plugin, TextSelection } from 'prosemirror-state';
import { clearsFirst } from '../src/editor/compose-over.ts';
import { schema } from '../src/editor/schema.ts';
import { formulaKey } from '../src/formula/formulas.ts';

const { nodes, marks } = schema;
const link = marks.link!.create({ href: 'https://a.co/x' });
const bold = marks.bold!.create();
const words = (text: string, ...styles: (typeof link)[]) => schema.text(text, styles);
const date = () => nodes.date!.create({ date: '2026-03-05' });
const line = (...content: PMNode[]) => nodes.paragraph!.create(null, content);

/** Formulas drawn, none of them open. */
const formulas = new Plugin<null>({ key: formulaKey, state: { init: () => null, apply: () => null } });

/** Whether the words from one letter of the first line to another go first, in Chrome and elsewhere. */
function goes(blocks: PMNode[], from: number, to: number): string {
  const doc = nodes.doc!.create(null, blocks);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1 + from, 1 + to), plugins: [formulas] });
  return `${clearsFirst(state, true)} ${clearsFirst(state, false)}`;
}

describe('composing a word over a selection', () => {
  it('takes a link that ends with the words out first, in Chrome', () => {
    const row = [line(words('Go to '), words('linked words', link), words(' now.'))];
    assert.equal(goes(row, 6, 18), 'true false');
    assert.equal(goes(row, 12, 18), 'true false', 'its end');
    assert.equal(goes([line(words('See '), words('a link', link))], 4, 10), 'true false', 'at the end of the line');
  });

  it('leaves words inside a link, and words that reach out of it', () => {
    const row = [line(words('Go to '), words('linked words', link), words(' now.'))];
    assert.equal(goes(row, 6, 12), 'false false');
    assert.equal(goes(row, 6, 20), 'false false');
    assert.equal(goes(row, 2, 18), 'false false');
  });

  it('takes a styled start of a line out first when plain words of it go too, in Chrome', () => {
    const row = [line(words('Bold start', bold), words(' then plain words.'))];
    assert.equal(goes(row, 0, 15), 'true false');
    assert.equal(goes(row, 0, 10), 'false false', 'the styled words alone');
    assert.equal(goes(row, 2, 15), 'false false', 'not from the start');
    assert.equal(goes(row, 0, 28), 'false false', 'the whole line');
  });

  it('takes a chip out first in every browser', () => {
    const row = [line(words('Due '), date(), words(' at noon'))];
    assert.equal(goes(row, 4, 5), 'true true');
    assert.equal(goes(row, 2, 8), 'true true');
    const doc = nodes.doc!.create(null, row);
    assert.equal(clearsFirst(EditorState.create({ doc, selection: NodeSelection.create(doc, 5) }), false), true);
  });

  it('takes a drawn formula out first in every browser, also with words around it or a line before it', () => {
    const formula = words('x^2', marks.code!.create({ language: 'latex' }));
    const row = [line(words('Sum '), formula, words(' of all'))];
    assert.equal(goes(row, 4, 7), 'true true');
    assert.equal(goes(row, 2, 9), 'true true');
    assert.equal(goes([line(words('Above')), ...row], 2, 14), 'true true');
    assert.equal(goes(row, 7, 10), 'false false', 'beside it');
    assert.equal(goes([line(words('Sum '), words('x^2', marks.code!.create()), words(' of all'))], 4, 7), 'false false', 'code that is no formula');
  });

  it('leaves plain words, a line break, a caret and words of two lines', () => {
    const row = [line(words('Plain words'), nodes.hardBreak!.create(), words('here')), line(words('More'), date())];
    assert.equal(goes(row, 0, 5), 'false false');
    assert.equal(goes(row, 6, 14), 'false false');
    assert.equal(goes(row, 3, 3), 'false false');
    assert.equal(goes(row, 3, 23), 'false false');
  });

  it('leaves words that wait on a decision', () => {
    const added = marks.suggestIns!.create({ suggestId: 's1' });
    assert.equal(goes([line(words('Go to '), words('linked', link, added))], 6, 12), 'false false');
  });
});
