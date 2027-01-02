import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, runsText, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { placeAt, placeHolds, putFont, replaceFont } from '../src/lib/font-put.ts';
import { nodeStacks, usedFamilies } from '../src/lib/font-use.ts';

const FACES = { inter: { family: 'Inter', installed: [] }, lora: { family: 'Lora', installed: [] }, noto: { family: 'Noto Sans SC', installed: [] } };
const slide = (html: string): Slide => {
  const result = compileSlide(`<section id="s">${html}</section>`, { id: 's', faces: new Set(Object.values(FACES).map((face) => face.family)) });
  assert.deepEqual(result.diagnostics.filter((one) => one.level === 'error'), []);
  return result.slide;
};
const LORA = 'Lora, serif';
const put = (s: Slide, path: number[], css = LORA, picked = {}): SlideNode => nodeAt(putFont(s, placeAt('s', s, path, picked), css, FACES), path)!;

describe('putting a font on what was picked', () => {
  it('sets a whole text and takes the fonts off single words', () => {
    const s = slide('<p style="font-family:Inter">One <span data-words style="font-family:Georgia">two</span> three</p>');
    assert.deepEqual(nodeStacks(put(s, [0])), [LORA]);
    assert.deepEqual(nodeStacks(put(s, [0], '')), []);
  });

  it('sets only the words picked', () => {
    const node = put(slide('<p>One two three</p>'), [0], LORA, { words: [{ piece: 0, from: 4, to: 7 }] });
    assert.equal(node.style['font-family'], undefined);
    assert.ok(node.kind === 'text');
    assert.deepEqual(node.runs.map((run) => [runsText([run]), run.marks?.look?.['font-family']]), [['One ', undefined], ['two', LORA], [' three', undefined]]);
  });

  it('counts words from the item they are in', () => {
    const node = put(slide('<ul><li>One</li><li>Two</li></ul>'), [0], LORA, { words: [{ piece: 1, from: 0, to: 3 }] });
    assert.ok(node.kind === 'list');
    assert.deepEqual(node.items.map((item) => item.runs[0]!.marks?.look?.['font-family']), [undefined, LORA]);
  });

  it('keeps the second font of each text', () => {
    const s = slide('<div style="font-family:Inter, \'Noto Sans SC\', sans-serif"><p>One</p></div><p style="font-family:Inter, sans-serif">Two</p>');
    assert.equal(put(s, [0, 0]).style['font-family'], "Lora, 'Noto Sans SC', serif");
    assert.equal(put(s, [1]).style['font-family'], LORA);
  });

  it('sets the cells picked in a table, or the table with its cells left alone', () => {
    const s = slide('<table><tr><td><span data-words style="font-family:Georgia">A</span></td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>');
    const cells = (node: SlideNode): (string | undefined)[] => (node.kind === 'table' ? node.rows.flatMap((row) => row.cells.map((cell) => cell.runs[0]?.marks?.look?.['font-family'])) : []);
    assert.deepEqual(cells(put(s, [0], LORA, { cells: { cell: [0, 1] } })), ['Georgia', LORA, undefined, undefined]);
    const whole = put(s, [0]);
    assert.equal(whole.style['font-family'], LORA);
    assert.deepEqual(cells(whole), ['Georgia', undefined, undefined, undefined]);
  });

  it('leaves a slide alone when nothing changes', () => {
    const s = slide('<p style="font-family:Lora, serif">One</p>');
    assert.equal(putFont(s, placeAt('s', s, [0]), LORA, FACES), s);
  });

  it('sets a slide', () => {
    const s = slide('<p>One</p>');
    assert.equal(putFont(s, placeAt('s', s, []), LORA, FACES).style['font-family'], LORA);
  });
});

describe('a font that arrives later', () => {
  it('finds the texts that still read the same', () => {
    const before = slide('<p>One</p><p>Two</p>');
    const places = [placeAt('s', before, [0]), placeAt('s', before, [1])];
    const after = slide('<p>One</p><p>Changed</p>');
    assert.deepEqual(places.map((place) => placeHolds(place, after)), [true, false]);
    assert.equal(placeHolds(places[0]!, slide('<h1>One</h1>')), true);
    assert.equal(placeHolds(places[0]!, slide('<div>One</div><p>One</p>')), false);
    assert.equal(placeHolds(places[0]!, undefined), false);
  });

  it('takes a non-breaking space for a space', () => {
    const [plain, typed] = [slide('<p>One two</p>'), slide('<p>One\u00a0two</p>')];
    assert.equal(placeHolds(placeAt('s', plain, [0]), typed), true);
  });
});

describe('replacing one font', () => {
  it('changes only the parts set in it', () => {
    const s = slide('<p style="font-family:Georgia">One <span data-words style="font-family:Inter">two</span></p>');
    const next = nodeAt(replaceFont(s, placeAt('s', s, [0]), 'inter', LORA, FACES), [0])!;
    assert.deepEqual(nodeStacks(next), [LORA, 'Georgia']);
  });

  it('writes the new font on a text that takes the old one from around it', () => {
    const s = slide('<div style="font-family:Inter"><p>One</p></div>');
    const next = replaceFont(s, placeAt('s', s, [0, 0]), 'Inter', LORA, FACES);
    assert.equal(nodeAt(next, [0, 0])!.style['font-family'], LORA);
    assert.equal(nodeAt(next, [0])!.style['font-family'], 'Inter');
  });
});

describe('the families slides use', () => {
  it('counts words, cells and labels', () => {
    const s = slide('<p>One <span data-words style="font-family:Lora">two</span></p><table><tr><td><span data-words style="font-family:Inter">A</span></td></tr></table>');
    assert.deepEqual([...usedFamilies([s])].sort(), ['inter', 'lora']);
  });
});
