import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide } from '../src/index.ts';
import { everyStep, readOutline, wordsOf, type DiagramOutline, type OutlineStep } from '../src/diagram/outline.ts';
import { stepName } from '../src/diagram/part-mark.ts';
import { linesOf, retyped, withLines, type StepLine } from '../src/diagram/step-lines.ts';
import type { BoxNode, TextNode } from '../src/model.ts';

const at = (x: number, y: number, w: number, h: number): string => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
const diagramOf = (kind: string, inside: string, size = 'width:900px;height:400px'): BoxNode => {
  const { slide } = compileSlide(`<section id="s"><div data-group data-diagram="${kind}" style="position:absolute;left:0;top:0;${size}">${inside}</div></section>`, { id: 's', lints: false });
  return slide.children[0] as BoxNode;
};
const read = (kind: string, inside: string): DiagramOutline => readOutline(diagramOf(kind, inside));
const words = ({ steps }: { steps: readonly OutlineStep[] }): string[] => everyStep(steps).map(({ step, place }) => `${stepName(place)} ${wordsOf(step)}`);

describe('the steps read from a marked diagram', () => {
  it('are in the order of their numbers, closed up, with the elements of each', () => {
    const outline = read(
      'row',
      `<x-shape kind="rect" style="${at(0, 0, 900, 400)};background:#eee"></x-shape>` +
        `<p data-item="3" style="${at(600, 0, 200, 80)}">Third</p><p data-item="1" style="${at(0, 0, 200, 80)}">First</p>` +
        `<p data-item="1" style="${at(0, 90, 40, 40)}">01</p><p data-item="1.1" style="${at(0, 140, 200, 60)}">Under</p>` +
        `<x-shape data-item="1~" kind="arrow-right" style="${at(220, 20, 40, 40)}"></x-shape><p style="${at(0, 300, 200, 60)}">Note</p>`,
    );
    assert.deepEqual(words(outline), ['1 First', '1.1 Under', '2 Third']);
    assert.equal(outline.marked, true);
    assert.equal(outline.steps[0]!.shown.length, 2);
    assert.equal(outline.steps[0]!.onward.length, 1);
    assert.equal(outline.behind.length, 1);
    assert.deepEqual(outline.over.map(({ index }) => index), [6]);
  });

  it('may be the lines of a card or of a box beside it, as deep as they are set in', () => {
    const looks = (value: string): string => `data-lines="${value}"`;
    const inCard = read(
      'grid',
      `<p data-item="1+" ${looks('| type:disc; inside:true | type:disc; inside:true; shift:24 | type:disc; inside:true')} style="${at(0, 0, 300, 200)}">One<br>a<br>deep<br>b</p>`,
    );
    assert.deepEqual(words(inCard), ['1 One', '1.1 a', '1.1.1 deep', '1.2 b']);
    const beside = read('row', `<p data-item="1" style="${at(0, 0, 300, 100)}">One</p><ul data-item="1*" style="${at(0, 120, 300, 200)}"><li>a<ul><li>deep</li></ul></li><li>b</li></ul>`);
    assert.deepEqual(words(beside), ['1 One', '1.1 a', '1.1.1 deep', '1.2 b']);
  });

  it('take the whole width and 64 px only where they give no size', () => {
    const box = (style: string) => read('row', `<p data-item="1" style="position:absolute;${style}">One</p>`).steps[0]!.card!.box;
    assert.deepEqual(box('left:20px;top:10px;width:0;height:0'), { x: 20, y: 10, w: 0, h: 0 });
    assert.deepEqual(box('left:20px;top:10px'), { x: 20, y: 10, w: 900, h: 64 });
    assert.deepEqual(box('width:100px;height:50px;transform:rotate(90deg)'), { x: 25, y: -25, w: 50, h: 100 });
  });
});

describe('the steps read from a diagram without marks', () => {
  const three = [0, 1, 2].map((i) => `<x-shape id="s${i}" kind="rect" style="${at(i * 300, 100, 200, 100)};background:#246">Step ${'ABC'[i]}</x-shape>`);
  const line = (x1: number, y1: number, x2: number, y2: number, more = ''): string =>
    `<x-connector ${more} x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="position:absolute;left:0;top:0;width:100%;height:100%;color:#0a0"></x-connector>`;

  it('are its worded elements; lines between two neighbours belong to them, others to no step', () => {
    const outline = read('row', three.join('') + line(204, 150, 296, 150) + line(0, 380, 900, 380) + `<img src="a.png" alt="" style="${at(700, 260, 120, 90)}">`);
    assert.deepEqual(words(outline), ['1 Step A', '2 Step B', '3 Step C']);
    assert.equal(outline.marked, false);
    assert.equal(outline.steps[0]!.onward.length, 1);
    assert.deepEqual(outline.over.map(({ node }) => node.kind), ['connector', 'image']);
  });

  it('sit under the first of a hub or a tree', () => {
    const outline = read('hub', three.join('') + line(100, 150, 400, 150, 'data-from="s0" data-to="s1"'));
    assert.deepEqual(words(outline), ['1 Step A', '1.1 Step B', '1.2 Step C']);
    assert.equal(outline.steps[0]!.steps[0]!.inward.length, 1);
  });

  it('include the shape drawn around one of them, and the arrow on the way to the next', () => {
    const outline = read(
      'steps',
      `<x-shape kind="rect" style="${at(0, 80, 220, 140)};background:#eee"></x-shape><p style="${at(10, 100, 200, 60)}">One</p>` +
        `<x-shape kind="arrow-right" style="${at(240, 110, 40, 40)}"></x-shape><p style="${at(300, 100, 200, 60)}">Two</p>`,
    );
    assert.deepEqual(words(outline), ['1 One', '2 Two']);
    assert.equal(outline.steps[0]!.shown.length, 2);
    assert.equal(outline.steps[0]!.onward.length, 1);
  });
});

describe('the words of a step typed again', () => {
  const lines = (html: string): [StepLine, ...StepLine[]] => {
    const read = linesOf(diagramOf('row', `<p style="${at(0, 0, 300, 100)}" ${html}</p>`).children[0] as TextNode);
    return [read[0]!, ...read.slice(1)];
  };
  const back = (html: string, text: string): TextNode => {
    const node = diagramOf('row', `<p style="${at(0, 0, 300, 100)}" ${html}</p>`).children[0] as TextNode;
    return withLines(node, retyped(lines(html), text));
  };

  it('keep the marks and links of what stays', () => {
    const next = back('><b>Plan</b> the <a href="https://example.com">work</a>', 'Plan all the work');
    assert.deepEqual(next.runs.map(({ text, marks }) => [text, marks?.b ?? false, marks?.href]), [['Plan', true, undefined], [' all the ', false, undefined], ['work', false, 'https://example.com']]);
  });

  it('keep a look and a space for each line', () => {
    const html = `data-lines="align:center | align:right" data-space="0 12"><b>One</b><br>two`;
    const longer = back(html, 'One\ntwo\nthree');
    assert.deepEqual(longer.lineLooks, [{ align: 'center' }, { align: 'right' }, { align: 'right' }]);
    assert.deepEqual(longer.lineSpaces, [0, 12, 12]);
    assert.equal(longer.runs[0]!.marks?.b, true);
    const shorter = back(html, 'One');
    assert.deepEqual(shorter.lineLooks, [{ align: 'center' }]);
    assert.equal(shorter.lineSpaces, undefined);
  });

  it('read a space for a line break of old', () => {
    assert.equal(back('>One<br>two', 'One two!').runs.map(({ text }) => text).join(''), 'One\ntwo!');
  });
});
