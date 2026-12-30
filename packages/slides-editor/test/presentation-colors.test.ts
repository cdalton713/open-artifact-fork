import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatRgba, toRgba } from '@openartifactsai/slides-core';
import { changeColor, type ColorChange } from '../src/import/presentation-colors.ts';

const after = (color: string, ...changes: ColorChange[]) => formatRgba(changeColor(toRgba(color)!, changes));

describe('the colors of a PowerPoint file', () => {
  it('makes the lighter and darker shades PowerPoint offers for a theme color', () => {
    assert.equal(after('#4472c4', ['lumMod', 0.2], ['lumOff', 0.8]), '#dae3f3');
    assert.equal(after('#4472c4', ['lumMod', 0.75]), '#2f5597');
    assert.equal(after('#ffffff', ['lumMod', 0.85]), '#d9d9d9');
    assert.equal(after('#000000', ['lumMod', 0.5], ['lumOff', 0.5]), '#808080');
  });

  it('counts a shade and a tint in light', () => {
    assert.equal(after('#4472c4', ['shade', 0.5]), '#2f528f');
    assert.equal(after('#4472c4', ['tint', 0.4]), '#cfd5ea');
  });

  it('changes saturation, hue and how far a color can be seen through', () => {
    assert.equal(after('#ed7d31', ['satMod', 0.5]), '#be8660');
    assert.equal(after('#4472c4', ['hueOff', 1 / 3]), '#c44472');
    assert.equal(after('#4472c4', ['alpha', 0.4]), 'rgba(68, 114, 196, 0.4)');
    assert.equal(after('#4472c4', ['alpha', 0.4], ['alphaMod', 0.5]), 'rgba(68, 114, 196, 0.2)');
  });

  it('stays within what a color can be and leaves changes it does not know', () => {
    assert.equal(after('#4472c4', ['lumMod', 3]), '#ffffff');
    assert.equal(after('#ed7d31', ['satMod', 4]), after('#ed7d31', ['sat', 1]));
    assert.equal(after('#4472c4', ['legacySpreadsheetColorIndex', 0.4]), '#4472c4');
  });
});
