import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  beforeGrouping, canGroupInFlow, compileSlide, flowGroupStyle, groupNodes, isPictureGroup, nodeAt, patchNodeStyle, pinnedRectIn, pinnedRectOf, refitGroup, removeMembers,
  rescalePictureGroup, scaleTurn, serializeSlide, setNodeRect, spreadGroup, stretchConnector, ungroupNode, type BoxNode, type ConnectorNode, type NodePath, type Rect, type Slide,
} from '../src/index.ts';

function slideOf(body: string, style = ''): Slide {
  return compileSlide(`<section id="s1"${style ? ` style="${style}"` : ''}>${body}</section>`, { id: 's1' }).slide;
}

function rowOf(row: string, ...children: string[]): BoxNode {
  return slideOf(`<div style="display:flex;flex-direction:row;${row}">${children.join('')}</div>`).children[0] as BoxNode;
}

const box = (x: number, y: number, w: number, h: number): string => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#000000"></div>`;
const text = (style = ''): string => `<p style="${style}">Words</p>`;

describe('grouping in a row or column', () => {
  it('lays the group out the way its container did', () => {
    const row = rowOf('gap:20px;align-items:center', text(), text(), text());
    assert.equal(canGroupInFlow(row, [0, 1]), true);
    assert.deepEqual(flowGroupStyle(row, [0, 1]), { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', gap: '20px' });
  });

  it('gives a group of growing members their part of the spare room, less the gap between them', () => {
    const row = rowOf('gap:20px', text('flex:1 1 0px'), text('flex:2 1 0px'), text('flex:1 1 0px'));
    assert.equal(canGroupInFlow(row, [0, 1]), true);
    assert.equal(flowGroupStyle(row, [0, 1]).flex, '3 1 20px');
  });

  it('refuses members that depend on the rest of the container', () => {
    const allowed = (row: string, ...children: string[]): boolean => canGroupInFlow(rowOf(row, ...children), [0, 1]);
    assert.equal(allowed('', text(), text('margin:0 0 0 auto'), text()), false);
    assert.equal(allowed('flex-wrap:wrap', text(), text()), false);
    assert.equal(allowed('justify-content:space-between', text(), text()), false);
    assert.equal(allowed('align-items:baseline', text(), text()), false);
    assert.equal(allowed('align-items:center', text(), text('align-self:end')), false);
    assert.equal(allowed('', text(), text('align-self:end')), true);
    assert.equal(allowed('align-items:start', text(), text('margin:auto 0')), false);
    assert.equal(allowed('', text('flex:1 1 0px'), text()), false);
    assert.equal(allowed('', text('flex:1 1 0px'), text('flex:1 1 0px;margin:0 0 0 -8px')), false);
    assert.equal(allowed('', text('flex:1 1 0px'), text('flex:1 1 0px;max-width:300px')), false);
    assert.equal(allowed('', text('flex:0 1 200px'), text()), false);
    assert.equal(allowed('', text('flex:0 0 200px'), text()), true);
    assert.equal(allowed('', text('margin:0 0 0 -8px'), text()), true);
  });

  it('refuses a grid, a pinned member and members with another between them', () => {
    const grid = slideOf(`<div style="display:grid;grid-template-columns:1fr 1fr">${text()}${text()}</div>`).children[0] as BoxNode;
    assert.equal(canGroupInFlow(grid, [0, 1]), false);
    assert.equal(canGroupInFlow(rowOf('', text(), text(), text()), [0, 2]), false);
    const slide = slideOf(`${text()}${text('position:absolute;left:10px;top:10px')}${text()}`);
    assert.equal(canGroupInFlow(slide, [0, 1]), false);
    assert.equal(canGroupInFlow(slide, [0, 2]), true);
  });
});

describe('the frame of a group', () => {
  const footer = slideOf(
    '<p style="position:absolute;left:128px;bottom:64px;width:400px">Source</p>' +
    '<p style="position:absolute;right:128px;bottom:64px;width:100px">3</p>',
  );
  const regroup = (slide: Slide, paths: NodePath[], drawn?: (path: NodePath) => Rect | null): Slide => {
    const { slide: grouped, path } = groupNodes(slide, paths, { group: true })!;
    return refitGroup(grouped, path, drawn);
  };

  it('goes around members held by the bottom edge that have no height', () => {
    const drawn = (path: NodePath): Rect => ({ x: path.at(-1) ? 1692 : 128, y: 980, w: path.at(-1) ? 100 : 400, h: 36 });
    const slide = regroup(footer, [[0], [1]], drawn);
    const group = nodeAt(slide, [0]) as BoxNode;
    assert.deepEqual(group.style, { position: 'absolute', left: '128px', top: '980px', width: '1664px', height: '36px' });
    assert.deepEqual(group.children[1]!.style, { position: 'absolute', left: '1564px', top: '0px', width: '100px' });
    const inGroup = (path: NodePath): Rect => ({ ...drawn(path), x: path.at(-1) ? 1564 : 0, y: 0 });
    const free = ungroupNode(spreadGroup(slide, [0], inGroup), [0]).slide;
    assert.deepEqual(free.children.map((n) => [n.style.left, n.style.top, n.style.height]), [['128px', '980px', undefined], ['1692px', '980px', undefined]]);
  });

  it('is on whole pixels', () => {
    const slide = slideOf(box(10.4, 20, 50, 50) + box(100, 20.6, 50.5, 50));
    const { left, top, width, height } = regroup(slide, [[0], [1]]).children[0]!.style;
    assert.deepEqual([left, top, width, height], ['10px', '20px', '141px', '51px']);
  });

  it('puts the members of a group held by the right and bottom edges back where they were', () => {
    const slide = slideOf(
      '<div data-group style="position:absolute;right:100px;bottom:80px;width:300px;height:200px">' +
      '<div style="position:absolute;left:10px;top:20px;width:50px;height:50px"></div><div style="position:absolute;left:100px;top:20px;width:50px;height:50px"></div></div>',
    );
    const { left, top } = ungroupNode(spreadGroup(slide, [0]), [0]).slide.children[0]!.style;
    assert.deepEqual([left, top], ['1530px', '820px']);
  });

  const group = (frame: string): Slide => slideOf(
    `<div data-group style="position:absolute;${frame};width:200px;height:100px">` +
    '<div style="position:absolute;left:0px;top:0px;width:100px;height:100px"></div><div style="position:absolute;left:100px;top:0px;width:100px;height:100px"></div></div>',
  );

  it('grows and shrinks with its members and is held by its top left corner then', () => {
    const moved = refitGroup(setNodeRect(group('right:100px;bottom:80px'), [0, 1], { x: 160.5, y: -40, w: 100, h: 100 }), [0]);
    const { style, children } = moved.children[0] as BoxNode;
    assert.deepEqual(style, { position: 'absolute', left: '1620px', top: '860px', width: '261px', height: '140px' });
    assert.deepEqual(children.map((n) => [n.style.left, n.style.top]), [['0px', '40px'], ['160.5px', '0px']]);
    const still = group('left:0px;top:0px');
    assert.equal(refitGroup(still, [0]), still);
  });

  it('keeps the members of a turned group where they are drawn', () => {
    const before = patchNodeStyle(setNodeRect(group('left:300px;top:300px'), [0, 1], { x: 200, y: 50, w: 100, h: 100 }), [0], { transform: 'rotate(30deg)' });
    const drawn = (slide: Slide, index: number): number[] => {
      const node = slide.children[0] as BoxNode;
      const frame = pinnedRectIn(node, 1920, 1080)!;
      const rect = pinnedRectIn(node.children[index]!, frame.w, frame.h)!;
      const [x, y] = [rect.x + rect.w / 2 - frame.w / 2, rect.y + rect.h / 2 - frame.h / 2];
      const turn = Math.PI / 6;
      return [frame.x + frame.w / 2 + x * Math.cos(turn) - y * Math.sin(turn), frame.y + frame.h / 2 + x * Math.sin(turn) + y * Math.cos(turn)].map((n) => Math.round(n * 10) / 10);
    };
    const after = refitGroup(before, [0]);
    assert.notEqual(after.children[0]!.style.width, before.children[0]!.style.width);
    assert.deepEqual([drawn(after, 0), drawn(after, 1)], [drawn(before, 0), drawn(before, 1)]);
  });
});

describe('members left of or above their box', () => {
  const outside = '<div data-group style="position:absolute;left:200px;top:200px;width:400px;height:200px"><p style="position:absolute;left:calc(0% - 40px);top:calc(0% - 20px);width:100px;height:40px">Out</p>' +
    '<p style="position:absolute;left:300px;top:0px;width:100px;height:40px">In</p></div>';
  const first = (slide: Slide, path: NodePath = [0, 0]): (string | undefined)[] => {
    const { left, top, width, height } = nodeAt(slide, path)!.style;
    return [left, top, width, height];
  };

  it('are read where they are', () => {
    assert.deepEqual(pinnedRectIn(nodeAt(slideOf(outside), [0, 0])!, 400, 200), { x: -40, y: -20, w: 100, h: 40 });
  });

  it('stretch with the group', () => {
    const next = setNodeRect(slideOf(outside), [0], { x: 200, y: 200, w: 800, h: 100 });
    assert.deepEqual(first(next), ['calc(0% - 80px)', 'calc(0% - 10px)', '200px', '20px']);
    assert.deepEqual(first(slideOf(serializeSlide(next).replace(/^<section[^>]*>|<\/section>\s*$/g, ''))), first(next));
  });

  it('are taken in when the group closes in on its members', () => {
    const next = refitGroup(slideOf(outside), [0]);
    assert.deepEqual(pinnedRectOf(next.children[0]!), { x: 160, y: 180, w: 440, h: 60 });
    assert.deepEqual([first(next).slice(0, 2), first(next, [0, 1]).slice(0, 2)], [['0px', '0px'], ['340px', '20px']]);
  });
});

describe('group frames as members come and go', () => {
  const member = (left: number, top: number, style = 'width:100px;height:40px'): string => `<div style="position:absolute;left:${left}px;top:${top}px;background:#ccc;${style}"></div>`;
  const frameOf = (slide: Slide, path: number[]): Rect | null => pinnedRectOf(nodeAt(slide, path)!);

  it('closes in on what is left after a member is deleted', () => {
    const slide = slideOf(`${member(0, 0)}<div data-group style="position:absolute;left:100px;top:100px;width:500px;height:240px">${member(0, 0)}${member(200, 100)}${member(400, 200)}</div>`);
    const next = removeMembers(slide, [[0], [1, 0]]);
    assert.deepEqual(frameOf(next, [0]), { x: 300, y: 200, w: 300, h: 140 });
    assert.deepEqual([frameOf(next, [0, 0]), frameOf(next, [0, 1])], [{ x: 0, y: 0, w: 100, h: 40 }, { x: 200, y: 100, w: 100, h: 40 }]);
  });

  it('asks for the drawn size of a member under the path it had before', () => {
    const text = (left: number, top: number): string => `<p style="position:absolute;left:${left}px;top:${top}px;width:100px">Text</p>`;
    const slide = slideOf(`<div data-group style="position:absolute;left:0;top:0;width:300px;height:300px">${member(0, 0)}${text(50, 50)}${member(100, 0)}${text(200, 200)}</div>`);
    const asked: string[] = [];
    const next = removeMembers(slide, [[0, 0], [0, 2]], (path) => {
      asked.push(path.join('.'));
      return { x: 0, y: 0, w: 100, h: 30 };
    });
    assert.deepEqual(asked, ['0.1', '0.3']);
    assert.deepEqual(frameOf(next, [0]), { x: 50, y: 50, w: 250, h: 180 });
  });

  it('leaves a group that has a background of its own at its size', () => {
    const card = slideOf(`<div data-group style="position:absolute;left:0;top:0;width:600px;height:400px;background:#fff">${member(0, 0)}${member(200, 100)}</div>`);
    assert.deepEqual(frameOf(removeMembers(card, [[0, 0]]), [0]), { x: 0, y: 0, w: 600, h: 400 });
  });

  it('frames members held by the bottom of the slide', () => {
    const slide = slideOf(`${member(0, 0)}<p style="position:absolute;left:128px;bottom:64px;width:300px">Source</p>${member(5, 5)}<p style="position:absolute;right:128px;bottom:64px;width:100px">12</p>`);
    const paths = [[1], [3]];
    const drawn = new Map([['1', { x: 128, y: 976, w: 300, h: 40 }], ['3', { x: 1692, y: 976, w: 100, h: 40 }]]);
    const grouped = groupNodes(slide, paths, { group: true })!;
    assert.deepEqual(grouped.path, [1]);
    assert.deepEqual(beforeGrouping(paths, grouped.path, [2]), [2], 'the box between them');
    const next = refitGroup(grouped.slide, grouped.path, (path) => drawn.get(beforeGrouping(paths, grouped.path, path).join('.')) ?? null);
    assert.equal(nodeAt(next, [1])!.style.position, 'absolute');
    assert.deepEqual(frameOf(next, [1]), { x: 128, y: 976, w: 1664, h: 40 });
    const [left, right] = (nodeAt(next, [1]) as BoxNode).children;
    assert.deepEqual([left!.style.left, left!.style.top, left!.style.bottom, left!.style.height], ['0px', '0px', undefined, undefined]);
    assert.deepEqual([right!.style.left, right!.style.right], ['1564px', undefined]);
  });
});

describe('a drawing with its labels', () => {
  const group = slideOf(
    '<div data-group style="position:absolute;left:0px;top:0px;width:400px;height:300px">' +
    '<svg viewBox="0 0 400 300" style="position:absolute;left:0px;top:0px;width:400px;height:300px"><rect width="400" height="300"></rect></svg>' +
    '<p style="position:absolute;left:100px;top:60px;width:80px;height:30px">Label</p></div>',
  );
  const label = (slide: Slide): string[] => {
    const { left, top, width, height } = (slide.children[0] as BoxNode).children[1]!.style;
    return [left!, top!, width!, height!];
  };

  it('scales as one', () => {
    assert.equal(isPictureGroup(group.children[0]!), true);
    assert.deepEqual(label(setNodeRect(group, [0], { x: 0, y: 0, w: 560, h: 420 })), ['140px', '84px', '112px', '42px']);
  });

  it('keeps the labels over the drawing when only the frame gets wider', () => {
    assert.deepEqual(label(setNodeRect(group, [0], { x: 0, y: 0, w: 800, h: 300 })), ['300px', '60px', '80px', '30px']);
  });

  it('never puts a label left of or above the group', () => {
    const next = rescalePictureGroup(group.children[0] as BoxNode, { w: 400, h: 300 }, { w: 100, h: 300 });
    assert.deepEqual([next.children[1]!.style.left, next.children[1]!.style.width], ['25px', '20px']);
    const outside = setNodeRect(setNodeRect(group, [0, 1], { x: -60, y: 0, w: 80, h: 30 }), [0], { x: 0, y: 0, w: 800, h: 600 });
    assert.equal(label(outside)[0], '0px');
  });
});

describe('scaling a connector', () => {
  it('scales px stops along the axis they run', () => {
    assert.deepEqual(scaleTurn({ first: 'h', at: 50, stops: ['-40px', '60px', '50%'] }, 2, 3).stops, ['-80px', '180px', '50%']);
    assert.deepEqual(scaleTurn({ first: 'v', at: 50, stops: ['9000px'] }, 2, 3).stops, ['9999px']);
  });

  it('puts the ends where they go when the host stays', () => {
    const at = (value: number, unit: 'px' | '%' = 'px') => ({ value, unit });
    const line = { kind: 'connector', style: {}, points: { x1: at(10, '%'), y1: at(50), x2: at(392), y2: at(50) } } as ConnectorNode;
    const next = stretchConnector(line, 1920, 1080, 0.5, 1, { x: 100, y: 0 });
    assert.deepEqual(next.points, { x1: at(196), y1: at(50), x2: at(296), y2: at(50) });
    assert.deepEqual(stretchConnector(line, 1920, 1080, 1, 1, { x: 0, y: 0 }).points, line.points);
  });
});
