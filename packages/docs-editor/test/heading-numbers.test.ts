import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EditorState } from 'prosemirror-state';
import { DecorationSet } from 'prosemirror-view';
import { computeHeadingNumbers, headingNumbersPlugin } from '../src/editor/heading-numbers.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes } = schema;
const h = (level: number, text: string, numbered = 1) =>
  nodes.paragraph!.create({ heading: level, ...(numbered ? { numbered } : {}) }, schema.text(text));
const p = (text: string) => nodes.paragraph!.create(null, schema.text(text));

describe('hierarchical heading numbering', () => {
  it('numbers headings hierarchically and resets deeper levels', () => {
    const doc = nodes.doc!.create(null, [
      h(1, 'Intro'),
      h(2, 'Goals'),
      h(2, 'Scope'),
      h(3, 'In scope'),
      h(1, 'Design'),
      h(2, 'Architecture'),
    ]);
    const labels = [...computeHeadingNumbers(doc).values()].map(entry => entry.label);
    assert.deepEqual(labels, ['1.', '1.1', '1.2', '1.2.1', '2.', '2.1']);
  });

  it('skips unnumbered headings and starts from shallowest numbered level', () => {
    const doc = nodes.doc!.create(null, [
      h(1, 'Title (unnumbered)', 0),
      h(2, 'First numbered section', 1),
      p('Body paragraph'),
      h(2, 'Second numbered section', 1),
      h(3, 'Detail', 0),
    ]);
    const labels = [...computeHeadingNumbers(doc).values()].map(entry => entry.label);
    assert.deepEqual(labels, ['1.', '2.']);
  });

  it('attaches data-heading-number decorations via headingNumbersPlugin', () => {
    const doc = nodes.doc!.create(null, [h(1, 'One', 1), h(2, 'Sub', 1)]);
    const state = EditorState.create({ doc, plugins: [headingNumbersPlugin()] });
    const plugin = state.plugins[0]!;
    const decos = plugin.props.decorations?.call(plugin, state);
    assert.ok(decos instanceof DecorationSet);
    assert.equal(decos.find().length, 2);
  });
});
