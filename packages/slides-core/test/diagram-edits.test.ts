import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide } from '../src/compile.ts';
import { toRgba, type Rgba } from '../src/css/color.ts';
import { editDiagram, lastStep, readSteps, type DiagramEdit, type DiagramSetting } from '../src/diagram/diagram.ts';
import { settleMoved } from '../src/diagram/follow.ts';
import { DIAGRAM_KINDS } from '../src/diagram/kinds.ts';
import { everyStep, readOutline, wordsOf } from '../src/diagram/outline.ts';
import { stepName, type StepPlace } from '../src/diagram/part-mark.ts';
import { moveLayer, moveMember, pinnedRectOf } from '../src/edit.ts';
import type { NodePath } from '../src/ids.ts';
import { nodeText, type BoxNode, type Slide } from '../src/model.ts';
import { serializeSlide } from '../src/serialize.ts';

const rgba = (color: string): Rgba => toRgba(color)!;
const WHITE = rgba('#ffffff');

function diagram(kind: string, inside: string, size = 'width:1500px;height:600px'): BoxNode {
  const html = `<section id="s"><div id="d" data-group data-diagram="${kind}" style="position:absolute;left:100px;top:200px;${size}">${inside}</div></section>`;
  return compileSlide(html, { id: 's', lints: false }).slide.children[0] as BoxNode;
}

const card = (id: string, words: string, x: number, y = 200, w = 300, h = 160, more = ''): string =>
  `<x-shape id="${id}" kind="rounded" ${more} style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#1d4ed8"><p>${words}</p></x-shape>`;

const setting = (more: Partial<DiagramSetting> = {}): DiagramSetting => ({ taken: new Set(), background: WHITE, accent: '#2563eb', starter: 'Text', ...more });

function edited(box: BoxNode, edit: DiagramEdit, more: Partial<DiagramSetting> = {}): BoxNode {
  const next = editDiagram(box, edit, setting(more));
  assert.ok(next, `${edit.do} can be done`);
  return next.diagram;
}

const told = (box: BoxNode): string[] => everyStep(readOutline(box).steps).map(({ step, place }) => `${stepName(place)} ${wordsOf(step)}`);
const lefts = (box: BoxNode): number[] => readSteps(box).map(({ index }) => Number.parseFloat(box.children[index!]!.style.left!));
const again = (box: BoxNode): BoxNode => {
  const { slide } = compileSlide(serializeSlide({ ...compileSlide('<section id="s"></section>', { id: 's', lints: false }).slide, children: [box] }), { id: 's', lints: false });
  return slide.children[0] as BoxNode;
};
const at = (...place: number[]): StepPlace => place;

const THREE = card('step-1', 'One', 0) + card('step-2', 'Two', 500) + card('step-3', 'Three', 1000);

describe('the steps of a diagram', () => {
  it('are added, moved, put under each other and removed', () => {
    let box = diagram('row', THREE);
    box = edited(box, { do: 'add', step: at(1) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Text', '4 Three']);
    box = edited(box, { do: 'say', step: at(2), words: 'Later' });
    box = edited(box, { do: 'later', step: at(2) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Three', '4 Later']);
    box = edited(box, { do: 'indent', step: at(3) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Three', '3.1 Later']);
    box = edited(box, { do: 'add-under', step: at(2) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Three', '3.1 Later', '3.2 Text']);
    box = edited(box, { do: 'outdent', step: at(2, 0) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Three', '3.1 Text', '4 Later']);
    box = edited(box, { do: 'remove', step: at(2) });
    assert.deepEqual(told(box), ['1 One', '2 Two', '3 Later']);
    assert.deepEqual(told(again(box)), told(box));
  });

  it('cannot be moved past the ends, under nothing, or all removed', () => {
    const box = diagram('row', THREE);
    const can = (edit: DiagramEdit): boolean => editDiagram(box, edit, setting()) !== null;
    assert.equal(can({ do: 'earlier', step: at(0) }), false);
    assert.equal(can({ do: 'later', step: at(2) }), false);
    assert.equal(can({ do: 'indent', step: at(0) }), false);
    assert.equal(can({ do: 'outdent', step: at(1) }), false);
    assert.equal(can({ do: 'add', step: at(7) }), false);
    assert.equal(editDiagram(diagram('row', card('step-1', 'One', 0)), { do: 'remove', step: at(0) }, setting()), null);
  });

  it('are drawn as every kind and read back the same', () => {
    let box = diagram('row', THREE);
    box = edited(box, { do: 'add-under', step: at(1) });
    const steps = told(box);
    for (const kind of DIAGRAM_KINDS) {
      const next = edited(box, { do: 'draw as', kind });
      assert.equal(next.diagram, kind);
      assert.deepEqual(told(next), steps, kind);
      assert.deepEqual(told(again(next)), steps, kind);
      for (const child of next.children) {
        if (child.kind === 'connector') continue;
        const [x, y, w, h] = (['left', 'top', 'width', 'height'] as const).map((side) => Number.parseFloat(child.style[side]!)) as [number, number, number, number];
        assert.ok(x > -1 && y > -1 && w > 0 && h > 0 && x + w < 1501 && y + h < 601, `${kind} ${[x, y, w, h].join()}`);
      }
      const ids = next.children.flatMap((child) => child.id ?? []);
      assert.equal(new Set(ids).size, ids.length);
      const targets = next.children.flatMap((child) => (child.kind === 'connector' ? [child.startTarget?.id, child.endTarget?.id] : []));
      assert.ok(targets.every((id) => id !== undefined && ids.includes(id)), kind);
    }
  });

  it('can be edited in every kind', () => {
    for (const kind of DIAGRAM_KINDS) {
      let box = edited(diagram('row', THREE), { do: 'draw as', kind });
      box = edited(box, { do: 'add', step: lastStep(box) });
      assert.deepEqual(told(box).map((step) => step.replace(/^\S+ /, '')), ['One', 'Two', 'Three', 'Text'], kind);
      box = edited(box, { do: 'remove', step: at(1) });
      assert.equal(told(box).length, 3, kind);
      box = edited(box, { do: 'later', step: at(0) });
      assert.deepEqual(told(again(box)), told(box), kind);
    }
  });

  it('get ids nothing else on the slide has, and keep their own', () => {
    const box = edited(diagram('row', THREE), { do: 'add', step: at(0) }, { taken: new Set(['step-4']) });
    assert.deepEqual(readSteps(box).map(({ index }) => box.children[index!]!.id), ['step-1', 'step-5', 'step-2', 'step-3']);
    const drawn = edited(box, { do: 'draw as', kind: 'tree' }, { taken: new Set(['step-4']) });
    assert.deepEqual(readSteps(drawn).map(({ index }) => drawn.children[index!]!.id), ['step-1', 'step-5', 'step-2', 'step-3']);
  });

  it('are told apart from those nobody has typed in', () => {
    const box = edited(diagram('row', THREE), { do: 'add', step: at(2) });
    assert.deepEqual(readSteps(box, 'Text').map((step) => step.untouched), [false, false, false, true]);
    const typed = edited(box, { do: 'say', step: at(3), words: 'Texts' });
    assert.equal(readSteps(typed, 'Texts')[3]!.untouched, false);
  });

  it('say when a locked one would change', () => {
    const box = diagram('row', card('step-1', 'One', 0, 200, 300, 160, 'data-locked') + card('step-2', 'Two', 500) + card('step-3', 'Three', 1000));
    assert.equal(editDiagram(box, { do: 'say', step: at(1), words: 'Two more' }, setting())!.touchesLocked, false);
    assert.equal(editDiagram(box, { do: 'say', step: at(0), words: 'One more' }, setting())!.touchesLocked, true);
    assert.equal(editDiagram(box, { do: 'draw as', kind: 'list' }, setting())!.touchesLocked, true);
  });
});

describe('a step moved by hand', () => {
  const slideWith = (children: string): Slide => compileSlide(`<section id="s">${children}</section>`, { id: 's', lints: false }).slide;
  const group = (children: string): string => `<div data-group data-diagram="row" style="position:absolute;left:100px;top:100px;width:1000px;height:100px">${children}</div>`;
  const three = [0, 1, 2].map((i) => card(`c${i}`, `Step ${i}`, i * 400, 0, 200, 100, `data-item="${i + 1}"`)).join('');
  const onPage = (slide: Slide): Record<string, [number, number]> => {
    const box = slide.children[0] as BoxNode;
    const rect = pinnedRectOf(box)!;
    return Object.fromEntries(box.children.flatMap((child) => { const own = pinnedRectOf(child); return own && child.id ? [[child.id, [rect.x + own.x, rect.y + own.y]]] : []; }));
  };
  const drag = (slide: Slide, path: NodePath, dx: number, dy: number): Slide => settleMoved(slide, moveMember(slide, path, dx, dy, () => null) ?? moveLayer(slide, path, dx, dy), [path]);

  it('makes the frame as large as the diagram is now, the others staying where they are', () => {
    const slide = slideWith(group(three));
    const right = drag(slide, [0, 2], 300, 0);
    assert.deepEqual(pinnedRectOf(right.children[0]!), { x: 100, y: 100, w: 1300, h: 100 });
    assert.deepEqual(onPage(right), { c0: [100, 100], c1: [500, 100], c2: [1200, 100] });
    const up = drag(slide, [0, 0], -60, -80);
    assert.deepEqual(pinnedRectOf(up.children[0]!), { x: 40, y: 20, w: 1060, h: 180 });
    assert.deepEqual(onPage(up), { c0: [40, 20], c1: [500, 100], c2: [900, 100] });
  });

  it('takes the lines beside it along, linked or not', () => {
    const lines = '<x-connector x1="200" y1="50" x2="400" y2="50" data-item="1~"></x-connector><x-connector x1="0" y1="0" x2="1" y2="1" from="c1 right" to="c2 left" data-item="2~"></x-connector>';
    const next = drag(slideWith(group(three + lines)), [0, 1], 0, -100);
    const box = next.children[0] as BoxNode;
    const top = pinnedRectOf(box)!.y;
    assert.deepEqual(
      box.children.flatMap((child) => (child.kind === 'connector' ? [[child.points!.x1.value, child.points!.y1.value + top, child.points!.x2.value, child.points!.y2.value + top]] : [])),
      [[200, 150, 400, 50], [600, 50, 800, 150]],
    );
    assert.deepEqual([top, pinnedRectOf(box)!.h], [0, 200]);
  });

  it('leaves the lines of the others and locked ones alone', () => {
    const lines = '<x-connector x1="200" y1="50" x2="400" y2="50" data-item="1~"></x-connector><x-connector x1="600" y1="50" x2="800" y2="50" data-item="2~" data-locked></x-connector>';
    const slide = slideWith(group(three + lines));
    const next = drag(slide, [0, 2], 0, 100);
    assert.deepEqual((next.children[0] as BoxNode).children.slice(3), (slide.children[0] as BoxNode).children.slice(3));
  });
});

describe('the words of a step', () => {
  const said = (box: BoxNode, index: number): string => serializeSlide({ ...compileSlide('<section id="s"></section>', { id: 's', lints: false }).slide, children: [box.children[index]!] });

  it('keep the look of each line and word that is still there', () => {
    const box = diagram('row', `<x-shape id="a" kind="rect" data-item="1" style="position:absolute;left:0;top:0;width:400px;height:300px;background:#1d4ed8"><p data-lines="align:left | align:right"><strong>First</strong><br>see <a href="https://example.org/two">page two</a> now</p></x-shape>`);
    const typed = edited(box, { do: 'say', step: at(0), words: 'First\nsee page two later' });
    const html = said(typed, 0);
    assert.match(html, /<b>First<\/b>/);
    assert.match(html, /<a href="https:\/\/example.org\/two">page two<\/a> later/);
    assert.match(html, /data-lines="align:left \| align:right"/);
    const [shape] = edited(typed, { do: 'say', step: at(0), words: 'First\nand\nsee page two later' }).children;
    const label = shape?.kind === 'shape' && shape.label?.kind === 'text' ? shape.label : undefined;
    assert.equal(nodeText(label!), 'First\nand\nsee page two later');
    assert.equal(label?.lineLooks?.length, 3);
    assert.deepEqual([label?.lineLooks?.[0], label?.lineLooks?.[2]], [{ align: 'left' }, { align: 'right' }]);
    assert.match(said({ ...typed, children: [shape!] }, 0), /<b>First<\/b>/);
  });

  it('leave a diagram that says nothing of its steps as it is', () => {
    const box = diagram('row', THREE);
    const typed = edited(box, { do: 'say', step: at(1), words: 'Second' });
    assert.ok(typed.children.every((child) => child.diagramPart === undefined));
    assert.equal(typed.children[0], box.children[0]);
    assert.equal(edited(box, { do: 'say', step: at(1), words: 'Two' }), box);
  });
});

describe('a diagram edited in the drawing it has', () => {
  const box = diagram(
    'steps',
    [0, 1, 2]
      .map((i) => card(`c${i}`, ['Plan', 'Build', 'Ship'][i]!, i * 540, 180, 420, 300, `data-item="${i + 1}"`) +
        `<x-shape id="b${i}" kind="ellipse" data-item="${i + 1}@" style="position:absolute;left:${i * 540 + 20}px;top:140px;width:80px;height:80px;background:#f59e0b"><p>0${i + 1}</p></x-shape>` +
        (i < 2 ? `<x-connector x1="0" y1="0" x2="9" y2="9" from="c${i} right" to="c${i + 1} left" data-item="${i + 1}~" style="color:#16a34a;border-width:7px"></x-connector>` : ''))
      .join(''),
  );
  const lines = (of: BoxNode): Array<string | undefined> => of.children.flatMap((child) => (child.kind === 'connector' ? [`${child.startTarget?.id} ${child.endTarget?.id} ${child.style.color} ${child.style['border-width']}`] : []));
  const badges = (of: BoxNode): string[] => of.children.flatMap((child) => (child.diagramPart?.endsWith('@') ? [nodeText(child)] : []));

  it('numbers its badges on and joins its lines to the steps now beside each other', () => {
    const next = edited(box, { do: 'add', step: at(2) });
    const ids = readSteps(next).map(({ index }) => next.children[index!]!.id);
    assert.deepEqual(badges(next), ['01', '02', '03', '04']);
    assert.deepEqual(lines(next), ['c0 c1 #16a34a 7px', 'c1 c2 #16a34a 7px', `c2 ${ids[3]} #16a34a 7px`]);
    const fewer = edited(next, { do: 'remove', step: at(1) });
    assert.deepEqual(badges(fewer), ['01', '02', '03']);
    assert.deepEqual(lines(fewer), ['c0 c2 #16a34a 7px', `c2 ${ids[3]} #16a34a 7px`]);
    assert.deepEqual(readSteps(fewer).map(({ words }) => words), ['Plan', 'Ship', 'Text']);
  });

  it('puts an added step where the line of steps goes on, with nothing outside the diagram', () => {
    const next = edited(edited(box, { do: 'add', step: at(2) }), { do: 'add', step: at(3) });
    const at0 = lefts(next);
    assert.deepEqual(at0, [...at0].sort((a, b) => a - b));
    for (const child of next.children) if (child.kind === 'shape') assert.ok(Number.parseFloat(child.style.left!) + Number.parseFloat(child.style.width!) <= 1500.01);
  });

  it('keeps steps on their side of a time line', () => {
    const dates = diagram(
      'row',
      '<x-connector x1="0" y1="300" x2="1500" y2="300"></x-connector>' +
        [0, 1, 2].map((i) => `<x-shape kind="ellipse" data-item="${i + 1}@" style="position:absolute;left:${i * 400 + 100}px;top:280px;width:40px;height:40px;background:#1d4ed8"></x-shape><p data-item="${i + 1}" style="position:absolute;left:${i * 400}px;top:${i % 2 ? 360 : 140}px;width:320px;height:100px">${2020 + i} on</p>`).join(''),
    );
    const next = edited(dates, { do: 'add', step: at(2) });
    assert.deepEqual(next.children.flatMap((child) => (child.kind === 'text' ? [child.style.top] : [])), ['140px', '360px', '140px', '360px']);
    assert.ok(next.children.every((child) => child.kind !== 'shape' || Math.abs(Number.parseFloat(child.style.top!) + Number.parseFloat(child.style.height!) / 2 - 300) < 0.01));
  });

  it('adds to steps that stand in the flow, whatever their size', () => {
    const flow = diagram('steps', '<p id="a">One</p><p id="b">Two</p>', 'width:888px;display:flex;flex-direction:column;gap:24px');
    const next = edited(flow, { do: 'add', step: at(0) });
    assert.deepEqual(told(next), ['1 One', '2 Text', '3 Two']);
    assert.ok(next.children.every((child) => child.kind === 'text' && child.style.position === undefined));
    assert.equal(editDiagram(flow, { do: 'draw as', kind: 'cycle' }, setting()), null);
    assert.ok(editDiagram(flow, { do: 'draw as', kind: 'cycle' }, setting({ drawn: { room: { w: 888, h: 400 } } })));
  });
});

describe('a diagram drawn again', () => {
  const colorOn = (background: string, own = ''): string | undefined => {
    const box = diagram('venn', `<p id="a" style="position:absolute;left:0;top:0;width:300px;height:100px${own}">One</p><p id="b" style="position:absolute;left:0;top:200px;width:300px;height:100px${own}">Two</p>`);
    const next = edited(box, { do: 'draw as', kind: 'venn' }, { background: rgba(background) });
    const [first] = next.children;
    return first?.kind === 'shape' ? first.label?.style.color : undefined;
  };

  it('has words that can be read on the slide', () => {
    assert.equal(colorOn('#101828'), '#ffffff');
    assert.equal(colorOn('#8a8f98'), '#000000');
    assert.equal(colorOn('#ffffff', ';color:#1f2937'), '#1f2937');
    assert.equal(colorOn('#ffffff', ';color:#eeeeee'), '#000000');
  });

  it('may lose bare words only where nothing tells them from the steps', () => {
    const words = (more: (n: number) => string): string => ['left:0;top:0', 'left:900px;top:380px', 'left:60px;top:420px'].map((where, i) => `<p id="w${i}" ${more(i + 1)} style="position:absolute;${where};width:${200 + i * 90}px;height:80px">Word ${i}</p>`).join('');
    assert.ok(editDiagram(diagram('row', words(() => '')), { do: 'add', step: at(2) }, setting()));
    assert.equal(editDiagram(diagram('row', words((n) => `data-item="${n}"`)), { do: 'add', step: at(2) }, setting()), null);
  });

  it('keeps what belongs to no step', () => {
    const box = diagram(
      'row',
      `${card('step-1', 'One', 0, 100, 300, 160, 'data-item="1"')}${card('step-2', 'Two', 500, 100, 300, 160, 'data-item="2"')}<p id="note" style="position:absolute;left:0;top:560px;width:900px;height:40px">Source</p>`,
    );
    const next = edited(box, { do: 'draw as', kind: 'cycle' });
    assert.ok(next.children.some((child) => child.id === 'note' && nodeText(child) === 'Source' && child.diagramPart === undefined));
  });
});
