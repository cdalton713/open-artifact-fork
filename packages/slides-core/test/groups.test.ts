import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileSlide, groupNodes, nodeAt, removeNodes, serializeSlide, takenOutOf, tidyLeftBoxes, ungroupNode,
  type SlideNode, type NodeTiming,
} from '../src/index.ts';

const AT = 'position:absolute;top:100px;width:100px;height:50px';
const read = (html: string) => compileSlide(`<section id="s1">${html}</section>`, { id: 's1' }).slide;
const text = (left: number, attrs = '', words = 'A') => `<p ${attrs} style="${AT};left:${left}px">${words}</p>`;
const node = (timing?: NodeTiming, extra: Partial<SlideNode> = {}): SlideNode => ({ kind: 'text', tag: 'p', style: {}, runs: [], ...(timing && { timing }), ...extra }) as SlideNode;

describe('animation and links in and out of groups', () => {
  it('hands a group\'s animation and link to its members', () => {
    const slide = read(`<div data-group data-timing="effect:fade;step:1" data-href="https://a.com" style="${AT};left:200px">${text(0)}${text(120, 'data-href="https://b.com"', 'B')}</div>`);
    const { slide: free, paths } = ungroupNode(slide, [0]);
    assert.deepEqual(paths, [[0], [1]]);
    assert.deepEqual(free.children.map((n) => [n.timing, n.link, n.style.left]), [
      [{ effect: 'fade', step: 1 }, 'https://a.com', '200px'],
      [{ effect: 'fade', step: 1 }, 'https://b.com', '320px'],
    ]);
    const kept = compileSlide(serializeSlide(free), { id: 's1' }).slide;
    assert.deepEqual(kept.children.map((n) => n.timing), free.children.map((n) => n.timing));
  });

  it('lifts an animation every member shares, and only then', () => {
    const fade = 'data-timing="effect:fade;step:2"';
    const same = groupNodes(read(text(0, fade) + text(200, fade)), [[0], [1]], { group: true })!.slide.children[0]!;
    assert.deepEqual(same.timing, { effect: 'fade', step: 2 });
    assert.ok(same.kind === 'box' && same.children.every((n) => n.timing === undefined));
    const builds = groupNodes(read(text(0, 'data-build-in="rise 1"') + text(200, 'data-build-in="rise 1"')), [[0], [1]], { group: true })!.slide.children[0]!;
    assert.deepEqual(builds.buildIn, { effect: 'rise', order: 1 });
    const mixed = groupNodes(read(text(0, 'data-build-in="rise 1"') + text(200, fade)), [[0], [1]], { group: true })!.slide.children[0]!;
    assert.equal(mixed.timing, undefined);
    assert.ok(mixed.kind === 'box');
    assert.deepEqual(mixed.children.map((n) => n.timing), [{ effect: 'rise', step: 1 }, { effect: 'fade', step: 2 }]);
    const scroll = 'data-timing="effect:scroll;step:1"';
    assert.equal(groupNodes(read(text(0, scroll) + text(200, scroll)), [[0], [1]], { group: true })!.slide.children[0]!.timing, undefined);
  });

  it('takes the members of a group it is grouped with, and what the group carried', () => {
    const slide = read(`<div data-group data-timing="effect:pop;step:3" data-href="next" style="${AT};left:200px;width:220px">${text(0)}${text(120)}</div>${text(600)}`);
    const box = groupNodes(slide, [[0], [1]], { group: true })!.slide.children[0]!;
    assert.ok(box.kind === 'box');
    assert.deepEqual(box.children.map((n) => [n.style.left, n.style.top, n.timing, n.link]), [
      ['0px', '100px', { effect: 'pop', step: 3 }, 'next'],
      ['120px', '100px', { effect: 'pop', step: 3 }, 'next'],
      ['400px', '0px', undefined, undefined],
    ]);
    const painted = read(`<div data-group style="${AT};left:0px;background:#ff0000">${text(0)}</div>${text(600)}`);
    const nested = groupNodes(painted, [[0], [1]], { group: true })!.slide.children[0]!;
    assert.ok(nested.kind === 'box' && nested.children.length === 2 && nested.children[0]!.kind === 'box');
  });

  it('comes with the last box to come and goes with the first to go', () => {
    const fade = (step: number, rest: NodeTiming = {}): SlideNode => node({ effect: 'fade', step, ...rest });
    const rise = (step: number, rest: NodeTiming = {}): SlideNode => node({ effect: 'rise', step, ...rest });
    const out = (inner: SlideNode, ...boxes: SlideNode[]) => takenOutOf(inner, boxes).timing;
    assert.deepEqual(out(rise(2), fade(1)), { effect: 'rise', step: 2 });
    assert.deepEqual(out(rise(2), fade(2)), { effect: 'rise', step: 2 });
    assert.deepEqual(out(rise(2), fade(3)), { effect: 'fade', step: 3 });
    assert.deepEqual(out(node(), fade(1), rise(4)), { effect: 'rise', step: 4 });
    assert.deepEqual(out(rise(1, { exit: true }), fade(2, { exit: true })), { effect: 'rise', step: 1, exit: true });
    assert.deepEqual(out(rise(3, { exit: true }), fade(2, { exit: true })), { effect: 'fade', step: 2, exit: true });
    assert.deepEqual(out(rise(1), fade(4, { exit: true })), { effect: 'rise', step: 1, leaves: 4 });
    assert.equal(out(rise(4), fade(3, { exit: true })), undefined);
    assert.equal(out(node(), node({ effect: 'move', step: 1, x: 40 })), undefined);
    assert.deepEqual(out(node('none' as never), fade(2, { was: 1 })), { effect: 'fade', step: 2 });
    assert.deepEqual(takenOutOf(node(undefined, { buildIn: { effect: 'rise', order: 5 } }), [fade(2)]).buildIn, { effect: 'rise', order: 5 });
  });

  it('gives a link only to what can carry one', () => {
    const linked = node(undefined, { link: 'first' });
    const line = { kind: 'connector', style: {} } as SlideNode;
    assert.equal(takenOutOf(line, [linked]).link, undefined);
    assert.equal(takenOutOf(node(), [node(), linked]).link, 'first');
  });
});

describe('members whose style leaves their size open', () => {
  it('keeps their place when a group is made and taken apart', () => {
    const slide = read('<p style="position:absolute;left:100px;top:100px">A</p><p style="position:absolute;right:20px;top:300px">B</p>');
    const drawn = { '0': { x: 100, y: 100, w: 40, h: 30 }, '1': { x: 1860, y: 300, w: 40, h: 30 } };
    const { slide: grouped, path } = groupNodes(slide, [[0], [1]], { group: true, measured: (p) => drawn[p.join('.') as '0'] })!;
    const box = nodeAt(grouped, path)!;
    assert.deepEqual([box.style.left, box.style.width], ['100px', '1800px']);
    const free = ungroupNode(grouped, path).slide;
    assert.deepEqual(free.children.map((n) => [n.style.left, n.style.top, n.style.right, n.style.height]), [['100px', '100px', undefined, undefined], ['1860px', '300px', undefined, undefined]]);
  });
});

describe('boxes elements were dragged out of', () => {
  const row = (attrs = '', style = '') => `<div ${attrs} style="position:absolute;left:10px;top:10px;width:900px;height:200px;display:flex;${style}"><p>A</p><p>B</p></div>`;
  const drag = (html: string, path: number[]) => {
    const slide = read(html);
    const asked: number[][] = [];
    const rest = tidyLeftBoxes(removeNodes(slide, [path]), [path], (p) => (asked.push([...p]), { x: 300, y: 20, w: 80, h: 40 }));
    return { ...rest, asked };
  };

  it('puts the one object left in the place of its box, with what the box carried', () => {
    const { slide, asked, removed } = drag(row('data-timing="effect:fade;step:1" data-href="next"'), [0, 0]);
    assert.deepEqual(asked, [[0, 1]]);
    assert.deepEqual(removed, []);
    const only = slide.children[0]!;
    assert.equal(only.kind, 'text');
    assert.deepEqual([only.style.left, only.style.width, only.timing, only.link], ['300px', '80px', { effect: 'fade', step: 1 }, 'next']);
  });

  it('keeps a box that paints or has a name', () => {
    for (const html of [row('', 'background:#ff0000'), row('id="cards"'), row('', 'transform:rotate(5deg)'), row('', 'color:#ff0000')]) {
      assert.equal(drag(html, [0, 0]).slide.children[0]!.kind, 'box');
    }
  });

  it('drops the boxes nothing is left in, but not one with a link or an animation', () => {
    const nest = (attrs = '') => `<div style="display:flex;flex-direction:column"><div style="display:flex"><div ${attrs} style="display:flex"><p>A</p></div></div><p>B</p><p>C</p></div>`;
    const plain = drag(nest(), [0, 0, 0, 0]);
    assert.deepEqual(plain.removed, [[0, 0, 0], [0, 0]]);
    assert.equal((plain.slide.children[0] as { children: unknown[] }).children.length, 2);
    assert.deepEqual(drag(nest('data-href="next"'), [0, 0, 0, 0]).removed, []);
    assert.deepEqual(drag(nest('data-timing="effect:fade;step:1"'), [0, 0, 0, 0]).removed, []);
  });
});
