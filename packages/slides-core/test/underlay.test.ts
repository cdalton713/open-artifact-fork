import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileSlide,
  createSourceDeck,
  groupNodes,
  inPaintOrder,
  isUnder,
  patchSourceSlide,
  readSourceSlide,
  reorderNode,
  serializeSlide,
  ungroupNode,
  updateNodeAt,
  type BoxNode,
  type Slide,
  type SlideNode,
} from '../src/index.ts';

const place = (color: string, more = ''): string => `<div style="position:absolute;left:0px;top:0px;width:100px;height:100px;background:${color}${more}"></div>`;
const host = (body: string): string => `<div style="position:relative;width:600px;height:300px">${body}</div>`;
const read = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false });
const fills = (nodes: readonly SlideNode[]): string[] => nodes.map((node) => `${isUnder(node) ? 'under ' : ''}${node.style.background ?? node.kind}`);
const inside = (slide: Slide): SlideNode[] => (slide.children[0] as BoxNode).children;

describe('an element painted beneath the rest of its container', () => {
  it('is read from any negative whole z-index and written first, as -1, in an isolated container', () => {
    const { slide, diagnostics } = read(host(`<p>Hi</p>${place('#00ff00')}${place('#ff0000', ';z-index:-3')}${place('#0000ff', ';z-index:-9')}`));
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(fills(inside(slide)), ['under #ff0000', 'under #0000ff', 'text', '#00ff00']);
    assert.equal(inside(slide)[0]!.style['z-index' as never], undefined);
    const html = serializeSlide(slide);
    assert.match(html, /<div style="position:relative;width:600px;height:300px;isolation:isolate">/);
    assert.deepEqual(html.match(/z-index:-\d+/g), ['z-index:-1', 'z-index:-1']);
    const again = compileSlide(html, { id: 's' });
    assert.deepEqual(again.diagnostics.filter(({ message }) => /z-index|isolation/.test(message)), []);
    assert.equal(serializeSlide(again.slide), html);
  });

  it('keeps its container when it is all the container holds, and works right on the slide', () => {
    assert.deepEqual(fills(inside(read(host(place('#ff0000', ';z-index:-1'))).slide)), ['under #ff0000']);
    const { slide, diagnostics } = read(`<p>Hi</p>${place('#ff0000', ';z-index:-1')}`);
    assert.deepEqual([fills(slide.children), diagnostics.length], [['under #ff0000', 'text'], 0]);
    assert.match(serializeSlide(slide), /^<section id="s" style="isolation:isolate">/);
  });

  it('is nothing else: other numbers and elements in the flow are still reported', () => {
    for (const body of [place('#ff0000', ';z-index:2'), place('#ff0000', ';z-index:0'), place('#ff0000', ';z-index:-1.5'), '<p style="z-index:-1">x</p>']) {
      const { slide, diagnostics } = read(host(body));
      assert.equal(diagnostics.filter(({ message }) => message.includes('z-index is not supported')).length, 1, body);
      assert.equal(inside(slide).some(isUnder), false);
    }
  });

  it('holds for a connector', () => {
    const { slide } = read(host('<p>x</p><x-connector x1="0" y1="0" x2="50" y2="50" style="z-index:-2"></x-connector>'));
    assert.deepEqual(fills(inside(slide)), ['under connector', 'text']);
  });
});

describe('the order of what lies beneath', () => {
  const slide = read(`${place('#111111', ';z-index:-1')}${place('#222222', ';z-index:-1')}${place('#333333')}${place('#444444')}`).slide;

  it('changes among itself, below everything else', () => {
    assert.deepEqual(fills(reorderNode(slide, [0], 'front').slide.children), ['under #222222', 'under #111111', '#333333', '#444444']);
    assert.equal(reorderNode(slide, [1], 'forward').slide, slide);
    assert.deepEqual(reorderNode(slide, [3], 'back').path, [2]);
    assert.equal(reorderNode(slide, [2], 'backward').slide, slide);
  });

  it('is kept by a group of it and given back to its members', () => {
    const grouped = groupNodes(slide, [[0], [1]], { group: true })!;
    assert.deepEqual(grouped.slide.children.map(isUnder), [true, false, false]);
    assert.deepEqual(fills((grouped.slide.children[0] as BoxNode).children), ['#111111', '#222222']);
    assert.deepEqual(fills(ungroupNode(grouped.slide, grouped.path).slide.children), fills(slide.children));
    assert.equal(groupNodes(slide, [[1], [2]])!.slide.children.filter(isUnder).length, 1);
  });

  it('is what is painted first wherever it stands', () => {
    const last = { ...slide, children: [slide.children[2]!, slide.children[0]!] };
    assert.deepEqual(inPaintOrder(last.children).map(({ index }) => index), [1, 0]);
    assert.ok(serializeSlide(last).indexOf('#111111') < serializeSlide(last).indexOf('#333333'));
  });
});

it('reads the layer from a stylesheet and writes an edit beside it', () => {
  const deck = createSourceDeck('.host{position:relative;width:600px;height:300px;isolation:isolate}.pad{position:absolute;left:0;top:0;width:200px;height:200px;background:#ff0000;z-index:-5}');
  const source = '<section id="s">\n  <div class="host">\n    <p>Hi</p>\n    <div class="pad"></div>\n  </div>\n</section>\n';
  const { slide, diagnostics } = readSourceSlide(source, deck, { id: 's', lints: false });
  assert.deepEqual([fills(inside(slide)), diagnostics.length], [['under #ff0000', 'text'], 0]);
  const moved = updateNodeAt(slide, [0, 0], (node) => ({ ...node, style: { ...node.style, left: '40px' } }) as SlideNode);
  assert.equal(patchSourceSlide(source, slide, moved, deck, { id: 's' }), source.replace('class="pad"', 'class="pad" style="left:40px"'));
  const raised = updateNodeAt(slide, [0], (node) => {
    const [{ under: _, ...pad }, words] = (node as BoxNode).children as [SlideNode, SlideNode];
    return { ...(node as BoxNode), children: [words, pad] };
  });
  assert.match(patchSourceSlide(source, slide, raised, deck, { id: 's' }) ?? '', /class="pad" style="z-index:auto"/);
  const lowered = patchSourceSlide(source, slide, { ...slide, children: [{ ...slide.children[0]!, style: { ...slide.children[0]!.style, position: 'absolute', left: '0', top: '0' }, under: true } as SlideNode] }, deck, { id: 's' });
  assert.match(lowered ?? '', /class="host" style="[^"]*z-index:-1/);
});
