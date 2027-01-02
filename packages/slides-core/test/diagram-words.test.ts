import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide } from '../src/compile.ts';
import { fitDiagramWords, fittedSize } from '../src/diagram/fit-words.ts';
import { nodeText, type BoxNode, type SlideNode } from '../src/model.ts';

/** Three steps of 200 px, 40 px words. */
function steps(words: readonly string[], attributes: readonly string[] = [], size = 'font-size:40px;'): BoxNode {
  const shapes = words.map((text, i) => `<x-shape id="step${i}" kind="rect" ${attributes[i] ?? ''} style="position:absolute;left:${i * 320}px;top:0;width:300px;height:200px;background:#246"><p style="${size}">${text}</p></x-shape>`);
  const html = `<section id="s"><div data-group data-diagram="steps" style="position:absolute;left:0;top:0;width:940px;height:200px">${shapes.join('')}</div></section>`;
  return compileSlide(html, { id: 's', lints: false }).slide.children[0] as BoxNode;
}

const sizeOf = (step: SlideNode): number => Number.parseFloat((step.kind === 'shape' && step.shape !== 'line' ? step.label?.style['font-size'] : undefined) ?? '32');
const sizes = (diagram: BoxNode): number[] => diagram.children.map(sizeOf);
/** One line is as high as its words, and ten of 40 px go on one. */
const roomLeft = (step: SlideNode): number => 200 - Math.ceil((nodeText(step).length * sizeOf(step)) / 400) * sizeOf(step);

describe('the words in the steps of a diagram', () => {
  it('get smaller in tenths, down to 8 px', () => {
    assert.equal(fittedSize(12, 0.75), 9);
    assert.equal(fittedSize(41, 0.333), 13.6);
    assert.equal(fittedSize(20, 0.3), 8);
    assert.equal(fittedSize(6, 0.9), 6);
    assert.equal(fittedSize(6, 1.5), 9);
  });

  it('get smaller together when one step is full', () => {
    const before = steps(['One', 'Two', 'Three']);
    const after = fitDiagramWords(steps(['One', 'Two '.repeat(20), 'Three']), before, roomLeft);
    const [first, full, last] = sizes(after);
    assert.equal(first, last);
    assert.ok(full! < first! && first! < 40, `${sizes(after)}`);
    assert.equal(first, fittedSize(40, 0.85));
    assert.ok(roomLeft(after.children[1]!) > -1);
  });

  it('stay as they are while they fit', () => {
    const before = steps(['One', 'Two', 'Three']);
    const typed = steps(['One', 'Two more', 'Three']);
    assert.equal(fitDiagramWords(typed, before, roomLeft), typed);
  });

  it('go on running over by what they did before', () => {
    const before = steps(['One', 'x'.repeat(55), 'Three']);
    const typed = steps(['One', 'x'.repeat(54), 'Three']);
    assert.equal(roomLeft(before.children[1]!), -40);
    assert.equal(fitDiagramWords(typed, before, (step) => roomLeft(step) + 21), typed);
  });

  it('are left alone in a locked step', () => {
    const lock = ['data-locked'];
    const before = steps(['One', 'Two', 'Three'], lock);
    const after = fitDiagramWords(steps(['One', 'Two '.repeat(20), 'Three'], lock), before, roomLeft);
    assert.equal(sizes(after)[0], 40);
    assert.ok(sizes(after)[2]! < 40);
    const full = ['', 'data-locked'];
    const typed = steps(['One', 'Two '.repeat(20), 'Three'], full);
    assert.equal(fitDiagramWords(typed, steps(['One', 'Two', 'Three'], full), roomLeft), typed);
  });
});
