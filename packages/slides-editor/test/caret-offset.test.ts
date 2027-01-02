import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { placeOf, positionAt, type TextTree } from '../src/lib/caret-offset.ts';

const text = (value: string): TextTree => ({ nodeName: '#text', nodeValue: value, childNodes: [] });
const el = (nodeName: string, ...childNodes: TextTree[]): TextTree => ({ nodeName, nodeValue: null, childNodes });
const br = () => el('BR');

describe('places in edited text', () => {
  it('counts a line break, so the start of the second line is not the end of the first', () => {
    const [one, two] = [text('one'), text('two')];
    const root = el('DIV', one, br(), two);
    assert.equal(placeOf(root, one, 3), 3);
    assert.equal(placeOf(root, two, 0), 4);
    assert.deepEqual(positionAt(root, 3), { node: one, offset: 3 });
    assert.deepEqual(positionAt(root, 4), { node: two, offset: 0 });
  });

  it('counts a new item like a line break: turning lines into items keeps the place', () => {
    const [one, two] = [text('one'), text('two')];
    const list = el('UL', el('LI', one), el('LI', two));
    assert.equal(placeOf(list, two, 1), 5);
    assert.deepEqual(positionAt(list, 4), { node: two, offset: 0 });
    assert.deepEqual(positionAt(list, 3), { node: one, offset: 3 });
  });

  it('keeps a break inside an item apart from the next item', () => {
    const [first, second, next] = [text('charlie'), text('delta'), text('echo')];
    const list = el('UL', el('LI', first, br(), second), el('LI', next));
    assert.equal(placeOf(list, second, 0), 8);
    assert.equal(placeOf(list, next, 0), 14);
    assert.deepEqual(positionAt(list, 8), { node: second, offset: 0 });
  });

  it('stands on empty lines', () => {
    const [a, b] = [text('a'), text('b')];
    const hollow = br();
    const typed = el('P', a, br(), hollow, b);
    assert.equal(placeOf(typed, typed, 2), 2);
    assert.deepEqual(positionAt(typed, 2), { node: typed, offset: 2 });
    assert.deepEqual(positionAt(typed, 3), { node: b, offset: 0 });

    const empty = el('LI', br());
    const list = el('UL', el('LI', a), empty, el('LI', b));
    assert.equal(placeOf(list, empty, 0), 2);
    assert.deepEqual(positionAt(list, 2), { node: empty, offset: 0 });
    assert.deepEqual(positionAt(list, 3), { node: b, offset: 0 });
  });

  it('counts nothing for a list or a wrapper around the same line', () => {
    const [a, b] = [text('a'), text('b')];
    const box = el('DIV', el('H2', a), el('UL', el('LI', el('P', b))));
    assert.equal(placeOf(box, b, 0), 2);
    const bold = text('xy');
    const line = el('P', a, el('B', bold));
    assert.equal(placeOf(line, bold, 1), 2);
    assert.deepEqual(positionAt(line, 1), { node: a, offset: 1 });
  });

  it('has nothing past the end or outside', () => {
    const root = el('P', text('ab'));
    assert.equal(positionAt(root, 3), null);
    assert.equal(placeOf(root, text('ab'), 0), null);
  });
});
