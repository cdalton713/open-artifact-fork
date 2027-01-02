import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, pathKey, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { textTargets } from '../src/lib/text-targets.ts';

const slideOf = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { faces: new Set(), lints: false }).slide;
const found = (slide: Slide, ...selection: NodePath[]): { paths: string[]; inBoxes: boolean } => {
  const { paths, inBoxes } = textTargets(slide, selection);
  return { paths: paths.map(pathKey), inBoxes };
};
const TABLE = '<table><tr><td>Cell</td></tr></table>';
const CARD = `<div style="display:flex; flex-direction:column">
  <h2>Title</h2>
  <div style="display:grid"><ul><li>One</li></ul><x-shape kind="rect" style="width:200px; height:80px"><p>In a shape</p></x-shape><x-shape kind="rect" style="width:200px; height:80px"></x-shape></div>
  ${TABLE}
</div>`;

describe('text targets', () => {
  it('are the selected texts and tables themselves', () => {
    const slide = slideOf(`<p>One</p>${TABLE}<hr><x-shape kind="rect" style="width:200px; height:80px"><p>Two</p></x-shape>`);
    assert.deepEqual(found(slide, [0], [1], [2], [3], [9]), { paths: ['0', '1', '3'], inBoxes: false });
    assert.deepEqual(found(slide), { paths: [], inBoxes: false });
  });

  it('are every text inside selected containers, at any depth, but not their tables', () => {
    const slide = slideOf(CARD);
    assert.deepEqual(found(slide, [0]), { paths: ['0.0', '0.1.0', '0.1.1'], inBoxes: true });
    assert.deepEqual(found(slide, [0], [0, 1]), { paths: ['0.0', '0.1.0', '0.1.1'], inBoxes: true });
  });

  it('stay out of containers when something else is selected too', () => {
    const slide = slideOf(`${CARD}<p>Beside</p>`);
    assert.deepEqual(found(slide, [0], [1]), { paths: ['1'], inBoxes: false });
  });

  it('leave out what is drawn for a container and what a linked artifact shows', () => {
    const slide = slideOf(CARD);
    const [card] = slide.children;
    assert.ok(card?.kind === 'box');
    const drawn = (node: SlideNode): SlideNode => ({ ...node, origin: -1 });
    const generated: Slide = { ...slide, children: [{ ...card, children: [drawn(card.children[0]!), ...card.children.slice(1)] }] };
    assert.deepEqual(found(generated, [0]).paths, ['0.1.0', '0.1.1']);
    const linked: Slide = { ...slide, children: [{ ...card, artifact: { href: 'https://example.com/a' } }] };
    assert.deepEqual(found(linked, [0]), { paths: [], inBoxes: true });
    const inside: Slide = { ...slide, children: [{ ...card, children: [card.children[0]!, { ...card, artifact: { href: 'https://example.com/a' } }] }] };
    assert.deepEqual(found(inside, [0]).paths, ['0.0']);
  });
});
