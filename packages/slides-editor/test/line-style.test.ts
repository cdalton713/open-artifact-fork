import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, serializeSlide, type ConnectorNode } from '@openartifactsai/slides-core';
import { lineStyle, sharedLineStyle, withLineStyle } from '../src/lib/line-style.ts';

function connector(attributes: string): ConnectorNode {
  const node = compileSlide(`<section id="s"><x-connector x1="100" y1="100" x2="400" y2="300" ${attributes}></x-connector></section>`).slide.children[0]!;
  assert.equal(node.kind, 'connector');
  return node as ConnectorNode;
}

describe('the style of a connector', () => {
  it('reads solid, dashed and dotted, a pattern of its own being dashed', () => {
    assert.equal(lineStyle(connector('')), 'solid');
    assert.equal(lineStyle(connector('style="border:2px dashed #336699"')), 'dashed');
    assert.equal(lineStyle(connector('style="border:2px dotted #336699"')), 'dotted');
    assert.equal(lineStyle(connector('dash="12 4"')), 'dashed');
  });

  it('is shared by lines of the same dash pattern only', () => {
    const plain = connector('');
    const dashed = connector('style="border:2px dashed #336699"');
    const own = connector('dash="8 4"');
    assert.equal(sharedLineStyle([plain, plain]), 'solid');
    assert.equal(sharedLineStyle([dashed, plain]), null);
    assert.equal(sharedLineStyle([own, connector('dash="8 4"')]), 'dashed');
    assert.equal(sharedLineStyle([own, connector('dash="2 2"')]), null);
    assert.equal(sharedLineStyle([own, dashed]), null);
  });

  it('writes the style and drops the pattern, and the rest of the line stays', () => {
    const own = connector('dash="12 4" style="border:5px dashed #336699"');
    const dotted = withLineStyle(own, 'dotted');
    assert.equal(lineStyle(dotted), 'dotted');
    assert.equal(dotted.dash, undefined);
    assert.equal(dotted.style['border-width'], '5px');
    const { slide } = compileSlide('<section id="s"></section>');
    const saved = serializeSlide({ ...slide, children: [dotted] });
    assert.match(saved, /dotted/);
    const reopened = compileSlide(saved).slide.children[0]!;
    assert.equal(reopened.kind === 'connector' && lineStyle(reopened), 'dotted');
    assert.equal(withLineStyle(dotted, 'solid').style['border-style'], undefined);
  });
});
