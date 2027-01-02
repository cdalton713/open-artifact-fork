import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { attributeValue, parseTemplate, styleMap, type HtmlElement } from '@openartifactsai/dc';
import { boldWeights, cardTexts, MAX_CARD_TEXTS, sizerOf, textEdits, type StyleOf } from '../src/lib/card-texts.ts';

const styles: StyleOf = (element) => styleMap(attributeValue(element, 'style') ?? '');

function read(markup: string): { root: HtmlElement; named(id: string): HtmlElement } {
  const model = parseTemplate(markup);
  return { root: model.elements[0]!, named: (id) => model.elements.find((element) => attributeValue(element, 'id') === id)! };
}

const ids = (elements: readonly HtmlElement[]) => elements.map((element) => attributeValue(element, 'id'));

describe('texts inside a selected box', () => {
  it('reaches titles and body text through nested boxes', () => {
    const { root } = read('<div><h2 id="a">Plan</h2><div><p id="b">Body <b>words</b></p></div></div>');
    assert.deepEqual(ids(cardTexts([root], styles)!.texts), ['a', 'b']);
  });

  it('leaves icon fonts, pictures, emoji and scripted styles alone', () => {
    const { root } = read(
      '<div><i id="a" class="material-icons">home</i><span id="b" style="font-family: Font Awesome">x</span><p id="c">\u{1F680} \u2728</p>' +
        '<p id="d" style="font-size: {{size}}">Scaled</p><p id="e" class="{{tone}}">Toned</p><svg><text id="f">Chart</text></svg><p id="g">Kept</p></div>',
    );
    assert.deepEqual(ids(cardTexts([root], styles)!.texts), ['g']);
  });

  it('lists flex items and the box’s own words', () => {
    const { root } = read('<div id="box" style="display: flex">Total<span id="a">12</span></div>');
    assert.deepEqual(ids(cardTexts([root], styles)!.texts), ['box', 'a']);
  });

  it('has nothing for icons alone, a plain text, or a box that is its only text', () => {
    assert.equal(cardTexts([read('<div><i class="icon">x</i></div>').root], styles), null);
    assert.equal(cardTexts([read('<p>Words</p>').root], styles), null);
    assert.equal(cardTexts([read('<div style="display: flex">Buy</div>').root], styles), null);
  });

  it('needs every selected element to be a box', () => {
    const { named } = read('<div><div id="card"><p>A</p></div><p id="loose">B</p></div>');
    assert.equal(cardTexts([named('card'), named('loose')], styles), null);
  });

  it('skips a struck-through box that has no words of its own', () => {
    const { root } = read('<div style="text-decoration-line: line-through"><p>A</p></div>');
    assert.equal(cardTexts([root], styles), null);
  });

  it('stops at the cap', () => {
    const { root } = read(`<div>${'<p>A</p>'.repeat(MAX_CARD_TEXTS + 3)}</div>`);
    const found = cardTexts([root], styles)!;
    assert.equal(found.texts.length, MAX_CARD_TEXTS);
    assert.equal(found.over, true);
  });

  it('writes alignment on the box and on wrappers that set their own', () => {
    const { root, named } = read('<div id="box"><div id="wrap" style="text-align: center"><p id="a">A</p></div></div>');
    const found = cardTexts([root], styles)!;
    const texts = found.texts.map((element) => ({ element, sizer: null, clipped: false }));
    const edits = textEdits({ 'text-align': 'right', color: 'red' }, texts, found.aligned);
    assert.deepEqual(edits.map((edit) => [attributeValue(edit.element, 'id'), Object.keys(edit.patch)]), [
      ['a', ['text-align', 'color']],
      ['box', ['text-align']],
      ['wrap', ['text-align']],
    ]);
    assert.ok(named('wrap'));
  });

  it('keeps color off text filled by its background', () => {
    const { root } = read('<div><p>A</p><p>B</p></div>');
    const [a, b] = cardTexts([root], styles)!.texts as [HtmlElement, HtmlElement];
    const edits = textEdits({ color: 'red' }, [{ element: a, sizer: null, clipped: true }, { element: b, sizer: null, clipped: false }], []);
    assert.deepEqual(edits.map((edit) => edit.element), [b]);
  });
});

describe('a size set by an inner wrapper', () => {
  it('is read and written on the wrapper', () => {
    const { root, named } = read('<div><span id="in" style="font-size: 48px">Big</span></div>');
    const sizer = sizerOf(root);
    assert.equal(sizer, named('in'));
    const edits = textEdits({ 'font-size': '56px', color: 'red' }, [{ element: root, sizer, clipped: false }], []);
    assert.deepEqual(edits.map((edit) => [edit.element.tag, edit.patch]), [['span', { 'font-size': '56px' }], ['div', { color: 'red' }]]);
  });

  it('is the element’s own when it has words of its own', () => {
    assert.equal(sizerOf(read('<p>Some <span style="font-size: 48px">big</span></p>').root), null);
  });
});

describe('Bold over several texts', () => {
  it('bolds what is not bold, then unbolds all', () => {
    assert.deepEqual(boldWeights(['700', '400']), [null, '700']);
    assert.deepEqual(boldWeights(['700', 'bold']), ['400', '400']);
  });

});
