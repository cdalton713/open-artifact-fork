import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, serializeSlide } from '@openartifactsai/slides-core';
import { floorStrength, withFloor } from '../src/lib/picture-floor.ts';

const { slide } = compileSlide(
  '<section id="s"><img src="a.png" alt="A" data-reflection="20" style="width:200px;height:100px"><img src="b.png" alt="B" style="width:200px;height:100px"><p>Text</p></section>',
);
const nodes = (from = slide) => [nodeAt(from, [0])!, nodeAt(from, [1])!];

describe('what pictures cast on the ground', () => {
  it('reads the strength they share', () => {
    assert.equal(floorStrength(nodes(), 'contactShadow'), undefined);
    assert.equal(floorStrength(nodes(), 'reflection'), null);
    assert.equal(floorStrength([nodes()[0]!], 'reflection'), 20);
  });

  it('sets it on all of them, as the file keeps it', () => {
    const next = withFloor(slide, [[0], [1]], 'reflection', 60);
    assert.equal(floorStrength(nodes(next), 'reflection'), 60);
    assert.equal(serializeSlide(next).match(/data-reflection="60"/g)?.length, 2);
  });

  it('takes it off, leaves the other effect, and leaves text alone', () => {
    const both = withFloor(slide, [[0]], 'contactShadow', 45);
    const next = withFloor(both, [[0], [1], [2]], 'reflection', undefined);
    assert.equal(floorStrength(nodes(next), 'reflection'), undefined);
    assert.equal(floorStrength([nodes(next)[0]!], 'contactShadow'), 45);
    assert.equal(nodeAt(next, [2]), nodeAt(both, [2]));
    assert.doesNotMatch(serializeSlide(next), /data-reflection/);
  });
});
