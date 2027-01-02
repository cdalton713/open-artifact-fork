import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { paperFor, paperStyles } from '../src/lib/print-papers.ts';

describe('printing on a sheet of paper', () => {
  it('takes the sheet that suits the shape of the deck', () => {
    const sheet = (width: number, height: number) => Object.values(paperFor(width, height)).slice(0, 2);
    assert.deepEqual(sheet(1920, 1080), [2024, 1564]);
    assert.deepEqual(sheet(1441, 1080), [2024, 1564]);
    assert.deepEqual(sheet(1440, 1080), [1518, 1173]);
    assert.deepEqual(sheet(1080, 1080), [867, 1122]);
    assert.deepEqual(sheet(1080, 1920), [867, 1122]);
  });

  it('makes the slide as large as the ink area lets it be', () => {
    const scale = (width: number, height: number) => Number(/scale:([\d.]+)/.exec(paperStyles(width, height, '.page'))![1]);
    assert.equal(scale(1920, 1080), 1);
    assert.equal(scale(1440, 1080), 1);
    assert.equal(scale(1080, 1920), 0.55);
    assert.equal(scale(1080, 1080), 816 / 1080);
  });

  it('applies on that sheet only', () => {
    assert.match(paperStyles(1920, 1080, '.page'), /^@media print and \(min-width:2014px\) and \(max-width:2034px\) and \(min-height:1554px\)\{\.page\{/);
  });
});
