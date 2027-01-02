import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePathKey } from '@openartifactsai/slides-core';
import { paintOrder } from '../src/lib/paint-order.ts';

/** Painted order of path keys written in document order; the ones ending in `-` are beneath. */
const painted = (written: string): string =>
  paintOrder(written.split(' ').map((key) => ({ key, path: parsePathKey(key.replace('-', '')), beneath: key.endsWith('-') }))).map(({ key }) => key).join(' ');

describe('the order objects are painted in', () => {
  it('is the document\u2019s when nothing lies beneath', () => {
    assert.equal(painted('0 1 1.0 1.0.0 1.1 2'), '0 1 1.0 1.0.0 1.1 2');
  });

  it('puts what lies beneath first in its own container, in the order written', () => {
    assert.equal(painted('0 1- 2 3-'), '1- 3- 0 2');
    assert.equal(painted('0 1 1.0 1.1- 1.2 1.3- 2'), '0 1 1.1- 1.3- 1.0 1.2 2');
  });

  it('takes everything an object holds along with it', () => {
    assert.equal(painted('0 0.0 1- 1.0 1.0.0 1.1- 2'), '1- 1.1- 1.0 1.0.0 0 0.0 2');
  });

  it('passes over containers that are not drawn themselves', () => {
    assert.equal(painted('0.0 0.1- 1'), '0.1- 0.0 1');
  });
});
