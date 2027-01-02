import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { decimalPoint, nextStop, tabWidth } from '../src/render/tab-stops.ts';
import { runsToHtml } from '../src/lib/richtext.ts';

const near = (value: number, expected: number): void => assert.ok(Math.abs(value - expected) < 0.01, `${value} is not ${expected}`);

describe('tab stops', () => {
  const stops = [{ at: 300 }, { at: 600, to: 'r' as const }];

  it('go one after another along a line', () => {
    assert.equal(nextStop(50, -Infinity, stops, 32).at, 300);
    assert.equal(nextStop(320, 300, stops, 32).at, 600);
    assert.equal(nextStop(200, 300, stops, 32).at, 600);
    assert.equal(nextStop(300, -Infinity, stops, 32).at, 600);
    assert.deepEqual(nextStop(620, 600, stops, 32), { at: 652 });
  });

  it('set the words after a tab to their left, right, middle or decimal mark', () => {
    near(tabWidth(100, { at: 300 }, { width: 50 }, 1000), 199.8);
    near(tabWidth(100, { at: 300, to: 'r' }, { width: 50 }, 1000), 149.8);
    near(tabWidth(100, { at: 300, to: 'c' }, { width: 50 }, 1000), 174.8);
    near(tabWidth(100, { at: 300, to: 'd' }, { width: 50, point: 30 }, 1000), 169.8);
    near(tabWidth(100, { at: 300, to: 'd' }, { width: 50 }, 1000), 149.8);
    near(tabWidth(100, { at: 300, to: 'r' }, { width: 50 }, 240), 89.8);
    assert.equal(tabWidth(290, { at: 300, to: 'r' }, { width: 50 }, 1000), 0);
  });

  it('find the decimal mark of the language', () => {
    assert.equal(decimalPoint('1,234.5'), 5);
    assert.equal(decimalPoint('1.234,5', 'de'), 5);
    assert.equal(decimalPoint('Fig. 2.5'), 6);
    assert.equal(decimalPoint('12'), -1);
  });

  it('are drawn in the editable text as spans', () => {
    assert.equal(runsToHtml([{ text: 'a\tb' }]), 'a<span data-open-artifacts-tab>\t</span>b');
  });
});
