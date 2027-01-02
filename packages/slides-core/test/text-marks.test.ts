import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boldWeight, compileSlide, nodeHasMark, serializeNode, tableMarkActive, toggleNodeMark, toggleTableMark, withBold, type Marks, type SlideNode, type TableNode } from '../src/index.ts';

const node = (body: string): SlideNode => compileSlide(`<section id="a">${body}</section>`, { id: 'a', lints: false }).slide.children[0]!;
const written = (value: SlideNode) => serializeNode(value).replace(/\n\s*/g, '');
const pressed = (body: string, times: number) => {
  let next = node(body);
  for (let i = 0; i < times; i += 1) next = toggleNodeMark(next, 'b');
  return written(next);
};

describe('the weight of bold', () => {
  it('is the weight words have of their own, when that is bold or not as asked', () => {
    assert.equal(boldWeight(400, 400, true), 700);
    assert.equal(boldWeight(400, 800, true), 800);
    assert.equal(boldWeight(900, 400, true), 900);
    assert.equal(boldWeight(700, 300, false), 300);
    assert.equal(boldWeight(500, 500, false), 500);
    assert.equal(boldWeight(800, 800, false), 400);
  });

  it('comes off words and goes back on as it was', () => {
    const cases: Array<[Marks | undefined, number, boolean, Marks | undefined]> = [
      [undefined, 400, true, { b: true }],
      [{ b: true }, 300, false, undefined],
      [undefined, 800, false, { regular: true }],
      [{ regular: true }, 800, true, undefined],
      [{ regular: true, i: true }, 600, true, { i: true }],
      [undefined, 700, true, undefined],
      [{ look: { 'font-weight': '500' } }, 800, false, { look: { 'font-weight': '500' } }],
      [{ look: { 'font-weight': '900', 'font-family': 'Inter' } }, 300, false, { look: { 'font-family': 'Inter' } }],
    ];
    for (const [marks, base, on, after] of cases) assert.deepEqual(withBold(marks, base, on), after);
  });
});

describe('bold on a whole text', () => {
  it('goes by the weight the words are drawn in', () => {
    assert.equal(nodeHasMark(node('<p style="font-weight:700">a</p>'), 'b'), true);
    assert.equal(nodeHasMark(node('<h2>a</h2>'), 'b'), true);
    assert.equal(nodeHasMark(node('<h2>a <span style="font-weight:400">b</span></h2>'), 'b'), false);
    assert.equal(nodeHasMark(node('<p>a <b>b</b></p>'), 'b'), false);
    assert.equal(nodeHasMark(node('<ul style="font-weight:700"><li>a</li></ul>'), 'b'), true);
  });

  it('changes the weight of the box and leaves no marks on its words', () => {
    const two = '<p style="font-weight:700">one<br>two</p>';
    assert.equal(pressed(two, 1), '<p>one<br>two</p>');
    assert.equal(pressed(two, 2), '<p style="font-weight:700">one<br>two</p>');
    assert.equal(pressed('<p style="font-weight:300">a <b>b</b></p>', 1), '<p style="font-weight:700">a b</p>');
    assert.equal(pressed('<h2>a</h2>', 1), '<h2 style="font-weight:400">a</h2>');
    assert.equal(pressed('<h2>a</h2>', 2), '<h2>a</h2>');
  });

  it('reaches every block of a text box and the label of a shape', () => {
    assert.equal(pressed('<div data-text><p>a</p><h2>b</h2></div>', 1).includes('<b>'), false);
    assert.equal(nodeHasMark(toggleNodeMark(node('<div data-text><p>a</p><h2>b</h2></div>'), 'b'), 'b'), true);
    assert.match(pressed('<x-shape kind="rect" style="width:90px;height:50px"><p>a</p></x-shape>', 1), /<p style="font-weight:700[^"]*"[^>]*>a<\/p>/);
  });

  it('gives cells the weight of their table back', () => {
    const table = node('<table style="font-weight:300"><tr><td>a</td></tr></table>') as TableNode;
    assert.equal(tableMarkActive(table, null, 'b'), false);
    const bold = toggleTableMark(table, null, 'b');
    assert.equal(bold.rows[0]!.cells[0]!.style['font-weight'], '700');
    assert.equal(toggleTableMark(bold, null, 'b').rows[0]!.cells[0]!.style['font-weight'], '300');
    const heavy = node('<table><tr><td><span data-words style="font-weight:800">a</span></td></tr></table>') as TableNode;
    assert.equal(tableMarkActive(heavy, null, 'b'), true);
    assert.equal(toggleTableMark(heavy, null, 'b').rows[0]!.cells[0]!.runs[0]!.marks, undefined);
  });
});
