import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coversWrite, createBoardMerger, type BoardMerge } from '../src/lib/merge-board.ts';

interface Rest {
  script?: string;
  props?: string;
  head?: string;
}

const file = (template: string, { script = 'class Component extends DCLogic {}', props, head = '' }: Rest = {}): string =>
  `<!DOCTYPE html>\n<html>\n<head>\n  <meta charset="utf-8">${head}\n</head>\n<body>\n<x-dc>\n${template}\n</x-dc>\n<script type="text/x-dc" data-dc-script${props === undefined ? '' : ` data-props='${props}'`}>\n${script}\n</script>\n</body>\n</html>\n`;

const edits = (base: string, mine: string, theirs: string): BoardMerge => createBoardMerger().edits(file(base), file(mine), file(theirs));
const elements = (base: string, mine: string, theirs: string): BoardMerge => createBoardMerger().elements(file(base), file(mine), file(theirs));

const REFUSED = { ok: false, wholeElements: false };

describe('changes inside elements that all versions have', () => {
  const merges: { name: string; base: string; mine: string; theirs: string; merged: string; contested?: boolean }[] = [
    {
      name: 'puts my words beside theirs',
      base: '<h1>Title</h1><p>Body</p>',
      mine: '<h1>My title</h1><p>Body</p>',
      theirs: '<h1>Title</h1><p>Their body</p>',
      merged: '<h1>My title</h1><p>Their body</p>',
    },
    {
      name: 'takes my words where both rewrote them, and says so',
      base: '<h1>Title</h1>',
      mine: '<h1>Mine</h1>',
      theirs: '<h1>Theirs</h1>',
      merged: '<h1>Mine</h1>',
      contested: true,
    },
    {
      name: 'merges one style declaration by declaration',
      base: '<div style="color: red; width: 10px; top: 1px">x</div>',
      mine: '<div style="color: blue; top: 1px">x</div>',
      theirs: '<div style="color: red; width: 10px; top: 5px; left: 2px">x</div>',
      merged: '<div style="color: blue; top: 5px; left: 2px">x</div>',
    },
    {
      name: 'keeps my style as written when theirs is untouched',
      base: '<div style="color:red">x</div>',
      mine: '<div style="color:blue;  top:1px">x</div>',
      theirs: '<div style="color:red" title="t">x</div>',
      merged: '<div style="color:blue;  top:1px" title="t">x</div>',
    },
    {
      name: 'tells a declaration made important from one that is not',
      base: '<div style="color: red; top: 1px">x</div>',
      mine: '<div style="color: red !important; top: 1px">x</div>',
      theirs: '<div style="color: red; top: 2px">x</div>',
      merged: '<div style="color: red !important; top: 2px">x</div>',
    },
    {
      name: 'adds, changes and removes attributes',
      base: '<img src="a.png" alt="A" title="T"><p>x</p>',
      mine: '<img src="b.png" alt="A" hidden><p>x</p>',
      theirs: '<img src="a.png" alt="Theirs" title="T"><p>y</p>',
      merged: '<img src="b.png" alt="Theirs" hidden><p>y</p>',
    },
    {
      name: 'merges the runs of words around a child each on their own',
      base: '<p>One <b>two</b> three</p>',
      mine: '<p>First <b>two</b> three</p>',
      theirs: '<p>One <b>two</b> third</p>',
      merged: '<p>First <b>two</b> third</p>',
    },
    {
      name: 'writes words where there were none',
      base: '<p><b>two</b></p><i>x</i>',
      mine: '<p>one <b>two</b> three</p><i>x</i>',
      theirs: '<p><b>two</b></p><i>y</i>',
      merged: '<p>one <b>two</b> three</p><i>y</i>',
    },
    {
      name: 'takes words away',
      base: '<p>one <b>two</b> three</p><i>x</i>',
      mine: '<p><b>two</b></p><i>x</i>',
      theirs: '<p>one <b>two</b> three</p><i>y</i>',
      merged: '<p><b>two</b></p><i>y</i>',
    },
    {
      name: 'keeps entities, holes and unusual markup as each side wrote them',
      base: '<p>A &amp; B</p><p>{{ label }}</p><br/><td>c</td>',
      mine: '<p>A &lt; B &nbsp;</p><p>{{ label }}</p><br/><td>c</td>',
      theirs: '<p>A &amp; B</p><p>{{ other }}</p><br/><td>d</td>',
      merged: '<p>A &lt; B &nbsp;</p><p>{{ other }}</p><br/><td>d</td>',
    },
    {
      name: 'takes a change both made once',
      base: '<h1>Title</h1><p>Body</p>',
      mine: '<h1>Same</h1><p>Body</p>',
      theirs: '<h1>Same</h1><p>Theirs</p>',
      merged: '<h1>Same</h1><p>Theirs</p>',
    },
    {
      name: 'keeps my loose words at the top level beside their change',
      base: 'Loose <p>x</p>',
      mine: 'My loose <p>x</p>',
      theirs: 'Loose <p>y</p>',
      merged: 'My loose <p>y</p>',
    },
    {
      name: 'reaches a column of a table',
      base: '<table><colgroup><col style="width: 10px"><col style="width: 20px"></colgroup><tr><td>a</td></tr></table>',
      mine: '<table><colgroup><col style="width: 30px"><col style="width: 20px"></colgroup><tr><td>a</td></tr></table>',
      theirs: '<table><colgroup><col style="width: 10px"><col style="width: 40px"></colgroup><tr><td>b</td></tr></table>',
      merged: '<table><colgroup><col style="width: 30px"><col style="width: 40px"></colgroup><tr><td>b</td></tr></table>',
    },
  ];
  for (const { name, base, mine, theirs, merged, contested = false } of merges) {
    it(name, () => {
      assert.deepEqual(edits(base, mine, theirs), { ok: true, source: file(merged), contested });
    });
  }

  it('refuses what it could only guess', () => {
    const cases: Record<string, [string, string, string]> = {
      'loose words both rewrote': ['Loose <p>x</p>', 'Mine <p>x</p>', 'Theirs <p>x</p>'],
      'a style sheet both rewrote': ['<style>a{}</style>', '<style>b{}</style>', '<style>c{}</style>'],
      'an element they added': ['<p>x</p>', '<p>y</p>', '<p>x</p><p>z</p>'],
      'an element they made another': ['<p>x</p>', '<p>y</p>', '<div>x</div>'],
      'an element they put inside its neighbour': ['<div></div><p>x</p>', '<div></div><p>y</p>', '<div><p>x</p></div>'],
      'a style that is an expression': ['<p style="{{ a }}">x</p>', '<p style="{{ b }}">x</p>', '<p style="{{ c }}">x</p>'],
    };
    for (const [name, [base, mine, theirs]] of Object.entries(cases)) assert.deepEqual(edits(base, mine, theirs), REFUSED, name);
  });

  it('says when only my added or removed elements stand in the way', () => {
    assert.deepEqual(edits('<p>x</p><i>1</i>', '<i>1</i>', '<p>x</p><i>2</i>'), { ok: false, wholeElements: true });
    assert.deepEqual(edits('<p>x</p><i>1</i>', '<i>1</i>', '<p>x</p><i>1</i><b>3</b>'), REFUSED);
  });
});

describe('elements they put in another order', () => {
  const card = (id: string, words: string, style = ''): string => `<div id="${id}"${style ? ` style="${style}"` : ''}><b>${words}</b></div>`;

  it('retains a single text edit on a reordered sibling in either direction, including line breaks', () => {
    const list = (a: string, b: string) => '<div>\n<p>' + a + '</p>\n<p>' + b + '</p>\n</div>';
    const base = list('A', 'B');
    const edited = list('Edited', 'B');
    const reordered = list('B', 'A');
    for (const [left, right] of [[edited, reordered], [reordered, edited]] as const) {
      assert.deepEqual(edits(base, left, right), { ok: true, source: file(list('B', 'Edited')), contested: true });
    }
    assert.deepEqual(edits(base, edited, list('Other', 'B')), { ok: true, source: file(edited), contested: true });
    assert.deepEqual(edits(base, reordered, list('X', 'Y')), { ok: true, source: file(reordered), contested: true });
  });

  it('takes my change along to where its element went', () => {
    const base = `<section>${card('a', 'One')}${card('b', 'Two')}${card('c', 'Three')}</section>`;
    const mine = `<section>${card('a', 'One', 'color: red')}${card('b', 'Two')}${card('c', 'Three')}</section>`;
    const theirs = `<section>${card('b', 'Two')}${card('a', 'One')}${card('c', 'Three')}</section>`;
    const merged = `<section>${card('b', 'Two')}${card('a', 'One', 'color: red')}${card('c', 'Three')}</section>`;
    assert.deepEqual(edits(base, mine, theirs), { ok: true, source: file(merged), contested: true });
  });

  it('takes along a change inside one, at the top level too', () => {
    const base = `${card('a', 'One')}${card('b', 'Two')}`;
    const mine = `<div id="a"><b title="t">One</b></div>${card('b', 'Two')}`;
    const theirs = `${card('b', 'Two')}${card('a', 'One')}`;
    const merged = `${card('b', 'Two')}<div id="a"><b title="t">One</b></div>`;
    assert.deepEqual(edits(base, mine, theirs), { ok: true, source: file(merged), contested: true });
  });

  it('leaves the cells of a row where they stand', () => {
    const base = '<table><tbody><tr><td>One</td><td>Two</td></tr></tbody></table>';
    const mine = '<table><tbody><tr><td title="t">One</td><td>Two</td></tr></tbody></table>';
    const theirs = '<table><tbody><tr><td>Two</td><td>One</td></tr></tbody></table>';
    const merged = '<table><tbody><tr><td title="t">Two</td><td>One</td></tr></tbody></table>';
    assert.deepEqual(edits(base, mine, theirs), { ok: true, source: file(merged), contested: false });
  });

  it('goes by place when I changed the order too', () => {
    const base = '<ul><li>One</li><li>Two</li></ul>';
    const swapped = '<ul><li>Two</li><li>One</li></ul>';
    assert.deepEqual(edits(base, swapped, swapped), { ok: true, source: file(swapped), contested: false });
    const three = '<ul><li>One</li><li>Two</li><li>Three</li></ul>';
    const merge = edits(three, '<ul><li>Two</li><li>One</li><li>Three</li></ul>', '<ul><li>One</li><li>Three</li><li>Two</li></ul>');
    assert.deepEqual(merge, { ok: true, source: file('<ul><li>Two</li><li>One</li><li>Two</li></ul>'), contested: true });
  });
});

describe('whole elements I added or removed', () => {
  const merges: { name: string; base: string; mine: string; theirs: string; merged: string }[] = [
    {
      name: 'adds mine beside their change',
      base: '<h1>Title</h1>\n<p>Body</p>\n<i>End</i>',
      mine: '<h1>Title</h1>\n<p>Body</p>\n<b>New</b>\n<i>End</i>',
      theirs: '<h1>Theirs</h1>\n<p>Body</p>\n<i>End</i>',
      merged: '<h1>Theirs</h1>\n<p>Body</p>\n<b>New</b>\n<i>End</i>',
    },
    {
      name: 'adds at the start and at the end of an element',
      base: '<div id="d"><p>x</p></div><i>1</i>',
      mine: '<div id="d"><b>first</b><p>x</p><b>last</b></div><i>1</i>',
      theirs: '<div id="d"><p>x</p></div><i>2</i>',
      merged: '<div id="d"><b>first</b><p>x</p><b>last</b></div><i>2</i>',
    },
    {
      name: 'fills an element that was empty',
      base: '<div id="d"></div><i>1</i>',
      mine: '<div id="d"><b>in</b></div><i>1</i>',
      theirs: '<div id="d"></div><i>2</i>',
      merged: '<div id="d"><b>in</b></div><i>2</i>',
    },
    {
      name: 'removes what I removed',
      base: '<h1>Title</h1>\n<p>Body <b>bold</b></p>\n<hr>\n<i>End</i>',
      mine: '<h1>Title</h1>\n<hr>\n<i>End</i>',
      theirs: '<h1>Title</h1>\n<p>Body <b>bold</b></p>\n<hr>\n<i>Their end</i>',
      merged: '<h1>Title</h1>\n<hr>\n<i>Their end</i>',
    },
    {
      name: 'removes one of two twins',
      base: '<div id="d"><p>x</p><p>x</p></div><i>1</i>',
      mine: '<div id="d"><p>x</p></div><i>1</i>',
      theirs: '<div id="d"><p>x</p><p>x</p></div><i>2</i>',
      merged: '<div id="d"><p>x</p></div><i>2</i>',
    },
  ];
  for (const { name, base, mine, theirs, merged } of merges) {
    it(name, () => {
      assert.deepEqual(elements(base, mine, theirs), { ok: true, source: file(merged), contested: false });
    });
  }

  it('refuses when it is not certain which elements, or where they belong', () => {
    const cases: Record<string, [string, string, string]> = {
      'I also changed another': ['<p>x</p><i>1</i>', '<p>y</p><i>1</i><b>n</b>', '<p>x</p><i>2</i>'],
      'I moved one': ['<p>x</p><i>1</i><b>2</b>', '<i>1</i><b>2</b><p>x</p>', '<p>x</p><i>1</i><b>3</b>'],
      'which twin I added': ['<div id="d"><p>x</p></div><i>1</i>', '<div id="d"><p>x</p><p>x</p></div><i>1</i>', '<div id="d"><p>x</p></div><i>2</i>'],
      'they changed its neighbour': ['<p>x</p><i>1</i><b>2</b>', '<p>x</p><u>n</u><i>1</i><b>2</b>', '<p>y</p><i>1</i><b>2</b>'],
      'they changed what I removed': ['<p>x</p><i>1</i><b>2</b>', '<i>1</i><b>2</b>', '<p>y</p><i>1</i><b>2</b>'],
      'they restyled the element it is in': ['<div id="d"><p>x</p><i>1</i></div>', '<div id="d"><p>x</p><i>1</i><b>n</b></div>', '<div id="d" title="t"><p>x</p><i>1</i></div>'],
      'they changed a card that looks like another': [
        '<div><p>x</p><i>1</i></div><div><p>y</p><i>2</i></div>',
        '<div><p>x</p><i>1</i><b>n</b></div><div><p>y</p><i>2</i></div>',
        '<div><p>z</p><i>1</i></div><div><p>y</p><i>2</i></div>',
      ],
      'a repeated row': ['<ul><sc-for><li>a</li><li>b</li></sc-for></ul><i>1</i>', '<ul><sc-for><li>a</li><li>b</li><li>n</li></sc-for></ul><i>1</i>', '<ul><sc-for><li>a</li><li>b</li></sc-for></ul><i>2</i>'],
      'nothing else at the top level': ['<p>x</p>', '', '<p>y</p>'],
      'they added one too': ['<p>x</p><i>1</i>', '<p>x</p><i>1</i><b>n</b>', '<u>t</u><p>x</p><i>1</i>'],
    };
    for (const [name, [base, mine, theirs]] of Object.entries(cases)) assert.deepEqual(elements(base, mine, theirs), REFUSED, name);
  });
});

describe('the parts of a file', () => {
  const merge = (base: string, mine: string, theirs: string): BoardMerge => createBoardMerger().edits(base, mine, theirs);

  it('takes each part from the side that changed it', () => {
    const [t, u, s, n] = ['<p>x</p>', '<p>y</p>', 'class Component extends DCLogic { a = 1 }', 'class Component extends DCLogic { b = 2 }'];
    assert.deepEqual(merge(file(t, { script: s }), file(u, { script: s }), file(t, { script: n })), { ok: true, source: file(u, { script: n }), contested: false });
    assert.deepEqual(merge(file(t, { script: s }), file(t, { script: n }), file(u, { script: s })), { ok: true, source: file(u, { script: n }), contested: false });
    assert.deepEqual(
      merge(file(t), file(u), file(t, { head: '\n  <title>T</title>' })),
      { ok: true, source: file(u, { head: '\n  <title>T</title>' }), contested: false },
    );
    assert.deepEqual(
      merge(file(t), file(t, { head: '\n  <title>T</title>' }), file(u)),
      { ok: true, source: file(u, { head: '\n  <title>T</title>' }), contested: false },
    );
  });

  it('merges tweak settings key by key', () => {
    const props = (value: object): Rest => ({ props: JSON.stringify(value) });
    const [t, u] = ['<p>x</p>', '<p>y</p>'];
    const merged = merge(file(t, props({ a: 1, b: 1, c: 1 })), file(u, props({ a: 2, b: 1 })), file(t, props({ a: 1, b: 3, c: 1, d: 4 })));
    assert.deepEqual(merged, { ok: true, source: file(u, props({ a: 2, b: 3, d: 4 })), contested: false });
    const both = merge(file(t, props({ a: 1 })), file(t, props({ a: 2 })), file(t, props({ a: 3 })));
    assert.deepEqual(both, { ok: true, source: file(t, props({ a: 2 })), contested: true });
  });

  it('fits a new default into the latest control in its current key order', () => {
    const prop = { editor: 'range', default: 4, label: 'Offset', min: 0, max: 10, step: 1, unit: 'px', tsType: 'number' };
    const a = { editor: 'text', default: 'Label' };
    const board = (data: object, body = 'Left') => file('<p>' + body + '</p>', { props: JSON.stringify(data) });
    const base = board({ x: prop, a });
    const mine = board({ x: { ...prop, default: 8 }, a });
    const incoming = { ...prop, label: 'Gap', description: 'Between rows' };
    assert.deepEqual(merge(base, mine, board({ a, x: incoming }, 'Middle')), {
      ok: true, contested: false, source: board({ a, x: { ...incoming, default: 8 } }, 'Middle'),
    });
    for (const [key, next] of Object.entries({ editor: 'color', min: 3, max: 9, unit: 'pt', step: 5, options: [0], tsType: 'string' })) {
      assert.deepEqual(merge(base, mine, board({ x: { ...incoming, [key]: next } })), REFUSED, key);
    }
    assert.deepEqual(merge(base, mine, board({ a })), REFUSED);
  });

  it('refuses a script or a page head both rewrote, settings it can’t read and a file with no template', () => {
    const t = '<p>x</p>';
    assert.deepEqual(merge(file(t, { script: 'a' }), file(t, { script: 'b' }), file(t, { script: 'c' })), REFUSED);
    assert.deepEqual(merge(file(t, { head: 'a' }), file(t, { head: 'b' }), file(t, { head: 'c' })), REFUSED);
    assert.deepEqual(merge(file(t, { props: '{}' }), file(t, { props: '[' }), file(t, { props: '{"a":1}' })), REFUSED);
    assert.deepEqual(merge('A', 'B', 'C'), REFUSED);
  });

  it('answers with the other side when only one changed', () => {
    assert.deepEqual(merge('A', 'A', 'C'), { ok: true, source: 'C', contested: false });
    assert.deepEqual(merge('A', 'B', 'A'), { ok: true, source: 'B', contested: false });
    assert.deepEqual(merge('A', 'B', 'B'), { ok: true, source: 'B', contested: false });
  });
});

describe('edits while a save is in flight', () => {
  const card = (name: string, count = 0, extra = '', checked = false) => file(
    `<div><h2>${name}</h2>${extra}<span>Details</span></div>`,
    { props: JSON.stringify({ count: { editor: 'number', default: count }, checked: { default: checked } }) },
  );
  const base = card('Oak');
  const remote = card('Oak', 0, '', true).replace('Details', 'Read more');

  it('distinguishes a later edit from restoring a single saved field', () => {
    const sent = card('Ash', 3);
    assert.equal(coversWrite(base, sent, card('Birch', 4), remote), true);
    assert.equal(coversWrite(base, sent, card('Oak', 4), remote), false);
    assert.equal(coversWrite(base, sent, card('Birch', 0), remote), false);
    assert.equal(coversWrite(base, sent, card('Birch', 0), base), false);
    assert.equal(coversWrite(base, sent, card('Ash', 3, '', true), remote), true);
  });

  it('takes the position of new floating artwork into account', () => {
    const ink = '<svg style="position:absolute"><path d="M1 1"/></svg>';
    const sent = card('Oak', 0, ink);
    assert.equal(coversWrite(base, sent, sent, remote), true);
    assert.equal(coversWrite(base, sent, sent, card('Oak', 0, '<svg width="24"></svg>')), false);
    const label = card('Oak', 0, '<div style="position:absolute">Label</div>');
    assert.equal(coversWrite(base, label, label, remote), true);
    assert.equal(coversWrite(base, label, label, card('Oak', 0, '<b>New</b>')), false);
  });

  it('requires a removal to survive and rejects incomplete files', () => {
    const cut = base.replace('<span>Details</span>', '');
    assert.equal(coversWrite(base, cut, cut, remote), true);
    assert.equal(coversWrite(base, cut, base, remote), false);
    assert.equal(coversWrite(base, cut, '<x-dc><span', remote), false);
  });
});
