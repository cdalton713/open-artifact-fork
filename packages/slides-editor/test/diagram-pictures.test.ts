import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DIAGRAM_KINDS } from '@openartifactsai/slides-core';
import { DIAGRAM_PICTURE, diagramPicture } from '../src/lib/diagram-pictures.ts';

describe('the pictures of the diagram types', () => {
  it('differ, and stay in their frame', () => {
    const drawn = DIAGRAM_KINDS.map(diagramPicture);
    assert.equal(new Set(drawn.map((picture) => JSON.stringify(picture))).size, DIAGRAM_KINDS.length);
    for (const { viewBox, cells } of drawn) {
      const [, , width, height] = viewBox.split(' ').map(Number) as [number, number, number, number];
      assert.equal(width / height, DIAGRAM_PICTURE.width / DIAGRAM_PICTURE.height);
      assert.ok(cells.length >= 3);
      for (const { x, y, w, h } of cells) assert.ok(x >= -0.5 && y >= -0.5 && x + w <= width + 0.5 && y + h <= height + 0.5);
    }
  });

  it('join the steps the way the type does', () => {
    assert.ok(diagramPicture('steps').cells.every((cell) => cell.outline?.startsWith('M')));
    assert.equal(diagramPicture('cycle').lines.length, 4);
    assert.equal(diagramPicture('hub').lines.length, 5);
    assert.equal(diagramPicture('tree').lines.length, 3);
    assert.equal(diagramPicture('venn').lines.length, 0);
  });
});
