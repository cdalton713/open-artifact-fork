import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { followsList, listsKeptApart } from '../src/elements/list-neighbors.ts';
import type { RichNode } from '../src/elements/rich-text.ts';

interface TreeNode extends RichNode {
  parentNode: TreeNode | null;
  childNodes: TreeNode[];
}

const text = (value: string): TreeNode => ({ nodeType: 3, nodeName: '#text', nodeValue: value, parentNode: null, childNodes: [] });

function node(name: string, children: ReadonlyArray<TreeNode | string>, start?: number): TreeNode {
  const made: TreeNode = {
    nodeType: 1,
    nodeName: name,
    nodeValue: null,
    parentNode: null,
    childNodes: children.map((child) => (typeof child === 'string' ? text(child) : child)),
    getAttribute: (attribute) => (attribute === 'start' && start !== undefined ? String(start) : null),
  };
  for (const child of made.childNodes) child.parentNode = made;
  return made;
}

const div = (...children: Array<TreeNode | string>) => node('DIV', children);
const br = () => node('BR', []);
/** A numbered list of `items` one-letter items, counted from `start`. */
const numbered = (items: number, start?: number) => node('OL', Array.from({ length: items }, () => node('LI', ['a'])), start);
const bullets = (...items: Array<TreeNode | string>) => node('UL', items.map((item) => node('LI', [item])));

/** What typing `number` on a line between these nodes keeps apart. */
function typed(number: number, above: readonly TreeNode[], below: readonly TreeNode[] = []) {
  const line = div(`${number}. `);
  return listsKeptApart(div(...above, line, ...below), line, number);
}

const joined = { above: false, below: false };

describe('listsKeptApart', () => {
  it('lets a number that comes next carry on the list above', () => {
    assert.deepEqual(typed(3, [numbered(2)]), joined);
    assert.deepEqual(typed(7, [numbered(2, 5)]), joined);
  });

  it('lets 1. carry on only a list counted from 1', () => {
    assert.deepEqual(typed(1, [numbered(2)]), joined);
    assert.deepEqual(typed(1, [numbered(2, 5)]), { above: true, below: false });
  });

  it('keeps the list above apart from any other number', () => {
    assert.deepEqual(typed(5, [numbered(2)]), { above: true, below: false });
    assert.deepEqual(typed(2, [numbered(2)]), { above: true, below: false });
    assert.deepEqual(typed(0, [numbered(2)]), { above: true, below: false });
  });

  it('joins the list below only when it starts at the typed number', () => {
    assert.deepEqual(typed(1, [], [numbered(2)]), joined);
    assert.deepEqual(typed(4, [], [numbered(2)]), { above: false, below: true });
    assert.deepEqual(typed(2, [], [numbered(1, 3)]), { above: false, below: true });
  });

  it('checks the list below against the one above once the line joins that', () => {
    assert.deepEqual(typed(3, [numbered(2)], [numbered(1, 3)]), joined);
    assert.deepEqual(typed(3, [numbered(2)], [numbered(1)]), joined);
    assert.deepEqual(typed(3, [numbered(2)], [numbered(1, 2)]), joined);
    assert.deepEqual(typed(3, [numbered(2)], [numbered(1, 9)]), { above: false, below: true });
    assert.deepEqual(typed(7, [numbered(2, 5)], [numbered(1, 5)]), joined);
    assert.deepEqual(typed(7, [numbered(2, 5)], [numbered(1, 6)]), { above: false, below: true });
  });

  it('checks the list below against the typed number when the one above stays apart', () => {
    assert.deepEqual(typed(9, [numbered(2)], [numbered(1, 9)]), { above: true, below: false });
    assert.deepEqual(typed(9, [numbered(2)], [numbered(1, 3)]), { above: true, below: true });
  });

  it('finds lists inside blocks, and from inside them', () => {
    assert.deepEqual(typed(5, [div(numbered(2))]), { above: true, below: false });
    assert.deepEqual(typed(5, [], [div(node('P', [numbered(2)]))]), { above: false, below: true });
    const line = div('5. ');
    assert.deepEqual(listsKeptApart(div(numbered(2), div(div(line))), line, 5), { above: true, below: false });
  });

  it('looks no further than the nearest line', () => {
    assert.deepEqual(typed(5, [numbered(2), div('x')], [div('x'), numbered(2)]), joined);
    assert.deepEqual(typed(5, [numbered(2), div(br())]), joined);
    assert.deepEqual(typed(5, [bullets('a')]), joined);
  });

  it('counts one line break below as the end of the line, and none above', () => {
    const line = text('5. ');
    assert.deepEqual(listsKeptApart(div(line, br(), numbered(2)), line, 5), { above: false, below: true });
    const twoBreaks = text('5. ');
    assert.deepEqual(listsKeptApart(div(twoBreaks, br(), br(), numbered(2)), twoBreaks, 5), joined);
    const afterBreak = text('5. ');
    assert.deepEqual(listsKeptApart(div(numbered(2), br(), afterBreak), afterBreak, 5), joined);
  });

  it('stays inside the editing surface', () => {
    const line = div('5. ');
    const root = div(line);
    div(numbered(2), root, numbered(2));
    assert.deepEqual(listsKeptApart(root, line, 5), joined);
    assert.deepEqual(listsKeptApart(root, root, 5), joined);
  });
});

describe('followsList', () => {
  const root = (...children: TreeNode[]) => div(...children);

  it('finds a list right before, also around the blocks the list opens', () => {
    const list = bullets('b');
    assert.equal(followsList(list, root(bullets('a'), list)), true);
    const wrapped = bullets('b');
    assert.equal(followsList(wrapped, root(numbered(1), div(div(wrapped)))), true);
  });

  it('ignores loose text between them', () => {
    const list = bullets('b');
    assert.equal(followsList(list, root(bullets('a'), text(' '), list)), true);
  });

  it('is false for the first list of the text, after words, and for the first nested list', () => {
    const first = bullets('a');
    assert.equal(followsList(first, root(first)), false);
    const after = bullets('b');
    assert.equal(followsList(after, root(bullets('a'), div('x'), after)), false);
    const inWords = bullets('b');
    assert.equal(followsList(inWords, root(bullets('a'), div(node('SPAN', ['x']), inWords))), false);
    const nested = bullets('b');
    assert.equal(followsList(nested, root(bullets('a'), node('UL', [nested]))), false);
  });
});
