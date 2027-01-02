import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loops, seconds, writtenHref } from '../src/svg-motion.ts';

const SVG = 'http://www.w3.org/2000/svg';

/** Animations of one drawing that can find each other by id. */
function drawing(...list: (Record<string, string> & { tag?: string })[]): Element[] {
  const nodes = list.map(({ tag = 'animate', ...attributes }) => ({
    localName: tag,
    namespaceURI: SVG,
    id: attributes.id ?? '',
    matches: () => true,
    getAttribute: (name: string) => attributes[name] ?? null,
    getRootNode: () => ({ getElementById: (id: string): unknown => nodes.find((node) => node.id === id) ?? null }),
  }));
  return nodes as never;
}
const loopsAlone = (attributes: Record<string, string> & { tag?: string }): boolean => loops(drawing(attributes)[0]!);

describe('which SVG animations never end', () => {
  it('reads clock values', () => {
    for (const [text, value] of [['2', 2], ['250ms', 0.25], ['1.5min', 90], ['01:02', 62], ['1:00:00', 3600], ['+3s', 3]] as const) assert.equal(seconds(text), value);
    for (const text of ['indefinite', 'bar.end', '', null]) assert.equal(seconds(text), undefined);
  });

  it('wants an indefinite repeat without a finite limit', () => {
    assert.equal(loopsAlone({ repeatCount: 'indefinite', dur: '1s' }), true);
    assert.equal(loopsAlone({ repeatDur: 'indefinite', dur: '1s' }), true);
    assert.equal(loopsAlone({ repeatCount: '3', dur: '1s' }), false);
    assert.equal(loopsAlone({ repeatCount: 'indefinite', repeatDur: '10s', dur: '1s' }), false);
    assert.equal(loopsAlone({ repeatDur: 'indefinite', repeatCount: '4', dur: '1s' }), false);
    assert.equal(loopsAlone({ repeatCount: 'indefinite', dur: '1s', max: '5s' }), false);
    assert.equal(loopsAlone({ repeatCount: 'indefinite', dur: '1s', end: '8s' }), false);
    assert.equal(loopsAlone({ repeatCount: 'indefinite', dur: '1s', end: 'indefinite' }), true);
  });

  it('counts a loop that a click starts, but not a set that stays', () => {
    assert.equal(loopsAlone({ repeatCount: 'indefinite', dur: '1s', begin: 'go.click' }), true);
    assert.equal(loopsAlone({ dur: '1s', begin: 'go.click' }), false);
    assert.equal(loopsAlone({ tag: 'set', repeatCount: 'indefinite' }), false);
  });

  it('follows animations that start each other', () => {
    const [first, second] = drawing({ id: 'a', begin: '0s;b.end', dur: '1s' }, { id: 'b', begin: 'a.end', dur: '1s' });
    assert.equal(loops(first!), true);
    assert.equal(loops(second!), true);
    const [once] = drawing({ id: 'a', begin: '0s;b.end', dur: '1s', restart: 'never' }, { id: 'b', begin: 'a.end', dur: '1s' });
    assert.equal(loops(once!), false);
    const [stopped] = drawing({ repeatCount: 'indefinite', dur: '1s', end: 'intro.end' }, { id: 'intro', dur: '3s' });
    assert.equal(loops(stopped!), false);
  });
});

describe('the href of a held animation', () => {
  const read = (href: string | null): string | null => writtenHref({ getAttribute: () => href });

  it('is the one it was written with', () => {
    assert.equal(read('#oa-inactive-smil'), null);
    assert.equal(read('#oa-inactive-smil:#dot'), '#dot');
    assert.equal(read('#dot'), '#dot');
    assert.equal(read(null), null);
  });
});
