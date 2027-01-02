import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { growText, textGrowth, textPercent, type TextRoot } from '../src/text-size.ts';

function page() {
  const set = new Map<string, string>();
  const root: TextRoot = {
    setAttribute: (name, value) => void set.set(name, value),
    style: { setProperty: (name, value) => void set.set(name, value) },
  };
  return { root, set };
}

describe('following a larger system text size', () => {
  it('grows by the system body size, up to 135%', () => {
    assert.equal(textPercent(17), null);
    assert.equal(textPercent(15), null);
    assert.equal(textPercent(20), 118);
    assert.equal(textPercent(30), 135);
    assert.equal(textPercent(NaN), null);
  });

  it('tells a browser that grows lines from one that grows only text', () => {
    assert.equal(textGrowth({ fontSize: 20, lineHeight: 30 }), null);
    assert.equal(textGrowth({ fontSize: 40, lineHeight: 30 }), 'all');
    assert.equal(textGrowth({ fontSize: 40, lineHeight: 60 }), 'popups');
  });

  it('marks the page only when the size is larger and the browser scales', () => {
    const grown = { fontSize: 40, lineHeight: 30 };
    const still = { fontSize: 20, lineHeight: 30 };
    const same = page();
    growText(same.root, { bodySize: () => 17, probe: () => grown });
    assert.equal(same.set.size, 0);
    const desktop = page();
    growText(desktop.root, { bodySize: () => 20, probe: () => still });
    assert.equal(desktop.set.size, 0);
    const larger = page();
    growText(larger.root, { bodySize: () => 20, probe: () => grown });
    assert.deepEqual(Object.fromEntries(larger.set), { 'data-larger-text': 'all', '--ui-text-size': '118%', '--ui-icon-scale': '1.18' });
  });
});
