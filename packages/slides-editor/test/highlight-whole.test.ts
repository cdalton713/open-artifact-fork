import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allRuns, compileSlide, toRgba, type SlideNode } from '@openartifactsai/slides-core';
import { highlightWhole, isHighlightedAll, type TextPlace } from '../src/lib/highlight-whole.ts';

const first = (html: string): SlideNode => compileSlide(`<section id="a">${html}</section>`, { id: 'a' }).slide.children[0]!;
const light: TextPlace = { ink: '#ffffff', ground: toRgba('#101828') };
const dark: TextPlace = { ink: '#111111', ground: toRgba('#ffffff') };
const looks = (node: SlideNode) => allRuns(node).map(({ marks }) => [marks?.color, marks?.look?.background]);

describe('highlighting whole texts', () => {
  it('goes on when only some of the words have it, and off again without a trace', () => {
    const plain = first('<p>one <b>two</b></p>');
    const on = highlightWhole({ node: plain, scope: null }, true, light);
    assert.deepEqual(looks(on), [['#ffffff', '#6b5900'], ['#ffffff', '#6b5900']]);
    assert.equal(isHighlightedAll([{ node: on, scope: null }]), true);
    assert.equal(isHighlightedAll([{ node: on, scope: null }, { node: plain, scope: null }]), false);
    assert.deepEqual(highlightWhole({ node: on, scope: null }, false, light), plain);
  });

  it('picks by the color each paragraph of a text box has', () => {
    const box: SlideNode = {
      kind: 'textbox',
      style: {},
      blocks: [
        { kind: 'text', tag: 'p', style: {}, runs: [{ text: 'dark' }] },
        { kind: 'text', tag: 'p', style: { color: '#ffffff' }, runs: [{ text: 'light' }] },
      ],
    };
    assert.deepEqual(looks(highlightWhole({ node: box, scope: null }, true, dark)), [['#111111', '#ffec99'], ['#ffffff', '#6b5900']]);
  });

  it('does the picked cells of a table, and what else is picked with them, the same way', () => {
    const table = first('<table data-cells><tr style="background:#101828"><td style="color:#ffffff">Name</td></tr><tr><td>Ada</td></tr></table>');
    const header = { node: table, scope: { axis: 'row' as const, lines: [0] } };
    const on = highlightWhole(header, true, dark);
    assert.deepEqual(looks(on), [['#ffffff', '#6b5900'], [undefined, undefined]]);
    assert.equal(isHighlightedAll([{ ...header, node: on }]), true);
    assert.equal(isHighlightedAll([{ node: on, scope: null }]), false);
    assert.deepEqual(looks(highlightWhole({ ...header, node: on }, true, dark)), looks(on));
    assert.deepEqual(highlightWhole({ ...header, node: on }, false, dark), table);
  });

  it('has nothing to say about texts without words', () => {
    assert.equal(isHighlightedAll([]), false);
    assert.equal(isHighlightedAll([{ node: { kind: 'text', tag: 'p', style: {}, runs: [{ text: ' ' }] }, scope: null }]), false);
  });
});
