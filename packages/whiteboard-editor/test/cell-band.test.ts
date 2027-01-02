import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shapeFillForColor, tableFillPaint, type FillColor } from '@openartifactsai/whiteboard-core';
import { cellBandColor } from '../src/elements/cell-band.ts';

describe('the band of a tinted cell in forced colors', () => {
  it('shows a named fill at full strength, not the tint drawn', () => {
    const { fill: drawn } = tableFillPaint('green', 'light');
    assert.equal(cellBandColor(drawn, 'green'), shapeFillForColor('green'));
    assert.notEqual(cellBandColor(drawn, 'green'), drawn);
  });

  it('shows a hex fill as it is', () => {
    const orange: FillColor = '#ff8800';
    assert.equal(cellBandColor(tableFillPaint(orange, 'light').fill, orange), orange);
  });

  it('shows the shade drawn for a heat map', () => {
    assert.equal(cellBandColor('#d6e4ff', undefined), '#d6e4ff');
  });
});
