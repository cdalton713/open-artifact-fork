import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, readSteps, type BoxNode, type ConnectorNode, type DiagramSetting, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { diagramAt, diagramSetting, stepChoices, stepSaidAt, withoutStepAt, type DiagramSpot } from '../src/lib/diagram-steps.ts';

const slideOf = (html: string): Slide => compileSlide(`<section id="s">${html}</section>`, { id: 's' }).slide;

const step = (n: number, words: string, left: number): string =>
  `<x-shape id="step-${n}" kind="rounded" data-item="${n}" style="position:absolute;left:${left}px;top:200px;width:300px;height:160px;background:#1d4ed8"><p>${words}</p></x-shape>`;
const arrow = (from: number, to: number, x1: number, x2: number): string =>
  `<x-connector data-item="${from}~" from="step-${from}" to="step-${to}" x1="${x1}" y1="280" x2="${x2}" y2="280"></x-connector>`;
const process = (inside: string): string => `<div id="d" data-group data-diagram="steps" style="position:absolute;left:100px;top:100px;width:1500px;height:560px">${inside}</div>`;
const THREE = process(step(1, 'One', 0) + step(2, 'Two', 600) + step(3, 'Three', 1200) + arrow(1, 2, 300, 600) + arrow(2, 3, 900, 1200));

const settingFor = (slide: Slide) => (spot: DiagramSpot): DiagramSetting => diagramSetting(slide, spot, { accent: '#2563eb', starter: 'Text' });
function without(slide: Slide, path: NodePath) {
  const spot = stepSaidAt(slide, path);
  return spot && withoutStepAt(slide, path, spot, settingFor(slide)(spot));
}
const words = (diagram: BoxNode): string[] => readSteps(diagram).map((one) => one.words);
const linesOf = (nodes: BoxNode['children']): string[] => nodes.flatMap((node) => (node.kind === 'connector' ? [`${(node as ConnectorNode).startTarget?.id}>${(node as ConnectorNode).endTarget?.id}`] : []));

describe('the diagram a selected element is in', () => {
  it('is found with the step the element belongs to', () => {
    const slide = slideOf(THREE);
    assert.equal(diagramAt(slide, [0])?.step, null);
    assert.deepEqual(diagramAt(slide, [0, 1])?.step, [1]);
    assert.deepEqual(diagramAt(slide, [0, 3])?.step, [0]);
    assert.deepEqual(diagramAt(slide, [0, 1])?.path, [0]);
    assert.equal(diagramAt(slideOf('<p>One</p>'), [0]), null);
  });

  it('keeps clear of the ids on the rest of the slide', () => {
    const slide = slideOf(`${THREE}<p id="other">Else</p>`);
    assert.deepEqual([...settingFor(slide)(diagramAt(slide, [0])!).taken].sort(), ['d', 'other']);
  });
});

describe('deleting a step', () => {
  it('closes the others up and takes the lines that led to it from outside', () => {
    const slide = slideOf(`${THREE}<p id="note" style="position:absolute;left:100px;top:800px;width:300px">Note</p>
      <x-connector from="note" to="step-2" x1="250" y1="800" x2="850" y2="460"></x-connector>
      <x-connector from="note" to="step-3" x1="250" y1="800" x2="1450" y2="460"></x-connector>
      <x-connector data-locked from="note" to="step-2" x1="250" y1="800" x2="850" y2="460"></x-connector>`);
    const next = without(slide, [0, 1]);
    assert.ok(next);
    const diagram = next.slide.children[0] as BoxNode;
    assert.deepEqual(words(diagram), ['One', 'Three']);
    assert.deepEqual(linesOf(diagram.children), ['step-1>step-3']);
    assert.deepEqual(linesOf(next.slide.children), ['note>step-3', 'note>step-2']);
    assert.equal(next.touchesLocked, false);
    assert.equal(slide.children.length, 5);
  });

  it('is left to ordinary deletion for the last step, an arrow, and the diagram itself', () => {
    const slide = slideOf(THREE);
    assert.equal(without(slide, [0]), null);
    assert.equal(without(slide, [0, 3]), null);
    assert.equal(nodeAt(slide, [0, 3])?.kind, 'connector');
    assert.equal(without(slideOf(process(step(1, 'One', 0))), [0, 0]), null);
  });

  it('is left to ordinary deletion where a step cannot be added', () => {
    const bare = (n: number, left: number, top: number): string => `<p data-item="${n}" style="position:absolute;left:${left}px;top:${top}px;width:${200 + n * 90}px;height:80px">Word ${n}</p>`;
    const slide = slideOf(`<div id="d" data-group data-diagram="row" style="position:absolute;left:100px;top:100px;width:1500px;height:560px">${bare(1, 0, 0)}${bare(2, 900, 380)}${bare(3, 60, 420)}</div>`);
    const spot = diagramAt(slide, [0])!;
    assert.equal(stepChoices(spot.diagram, settingFor(slide)(spot)).grows, false);
    assert.equal(without(slide, [0, 0]), null);
  });
});
