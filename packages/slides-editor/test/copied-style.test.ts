import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeText, type LineLook, type SlideNode, type TextNode } from '@openartifactsai/slides-core';
import { applyAppearance, copyAppearance } from '../src/lib/copied-style.ts';
import { shiftedList } from '../src/lib/richtext.ts';

const element = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide.children[0]!;
const paste = (from: SlideNode, to: SlideNode) => applyAppearance(to, copyAppearance(from), new Set());

describe('changing list levels', () => {
  it('carries a branch and rejects a change that would flatten a deeper item', () => {
    const levels = [0, 0, 1, 2, 1, 0];
    assert.deepEqual(shiftedList(levels, 1, 1, 1, true), [0, 1, 2, 3, 2, 0]);
    assert.equal(shiftedList(levels, 0, 0, 1, true), levels);
    assert.equal(shiftedList(levels, 1, 2, -1, true), levels);
    assert.deepEqual(shiftedList([0, 1, 7, 8, 0], 2, 2, 1, false), [0, 1, 7, 8, 0]);
    assert.deepEqual(shiftedList([0, 1, 2, 1], 1, 1, -1, false), [0, 0, 1, 1]);
  });
});

describe('copying style', () => {
  it('preserves the destination list, indents, numbering, links and placement', () => {
    const from = element('<h2 style="color:#5724a4;font-size:66px;letter-spacing:3px;margin:70px">Heading</h2>');
    const to = element('<ol reversed start="5" data-marker-color="#c02730" style="position:absolute;left:42px;top:10px;width:500px;list-style-type:upper-roman"><li><a href="https://example.org/"><u>Read</u></a></li><li>Next</li></ol>');
    const after = paste(from, to);
    assert.equal(after.kind, 'list');
    assert.equal(nodeText(after), nodeText(to));
    assert.deepEqual([after.start, after.reversed, after.markerColors?.[0]], [5, true, '#c02730']);
    assert.equal(after.style['font-size'], '66px');
    assert.equal(after.style.color, '#5724a4');
    assert.equal(after.style['list-style-type'], 'upper-roman');
    assert.equal(after.style.left, '42px');
    assert.equal(after.style.width, '500px');
    assert.equal(after.style.margin, undefined);
    assert.equal(after.items[0]?.runs[0]?.marks?.href, 'https://example.org/');
    assert.equal(after.items[0]?.runs[0]?.marks?.u, undefined);
  });

  it('moves the stroke between straight lines and connectors without changing geometry or arrows', () => {
    const line = element('<x-shape kind="line" style="width:140px;height:10px;border:5px dashed #283d4b"></x-shape>');
    const arrow = element('<x-connector x1="20" y1="80" x2="400" y2="80" head-end="filled"></x-connector>');
    const changed = paste(line, arrow);
    assert.equal(changed.kind, 'connector');
    assert.equal(arrow.kind, 'connector');
    assert.equal(changed.headEnd, arrow.headEnd);
    assert.deepEqual(changed.points, arrow.points);
    assert.equal(changed.style['border-width'], '5px');
    assert.equal(changed.style['border-style'], 'dashed');
    assert.equal(paste(changed, line).style.border, '5px dashed #283d4b');
  });

  it('leaves a picture in place and ignores the lettering and wrapping of a different kind of element', () => {
    const from = element('<h1 style="opacity:0.5;color:#442222">Hello</h1>');
    const to = element('<img src="/_blob/11111111111111111111111111111111" style="object-fit:contain;width:520px;height:300px" alt="Scene">');
    const changed = paste(from, to);
    assert.equal(changed.kind, 'image');
    assert.equal(changed.style['object-fit'], 'contain');
    assert.equal(changed.style['font-size'], undefined);
    assert.equal(changed.style.opacity, '0.5');
    assert.equal(changed.alt, 'Scene');
  });

  it('keeps the size of the arrowheads when a connector gets thicker, and gives it no width from a box', () => {
    const arrow = element('<x-connector x1="20" y1="80" x2="400" y2="80" head-end="filled" head-size="10 3"></x-connector>');
    const thick = element('<x-shape kind="line" style="width:140px;height:10px;border:32px solid #283d4b"></x-shape>');
    const changed = paste(thick, arrow);
    assert.equal(changed.kind, 'connector');
    assert.equal(changed.style['border-width'], '32px');
    assert.deepEqual(changed.headSize, { width: 4, length: 3 });
    const box = element('<div style="width:140px;height:90px;border:12px dashed #283d4b;opacity:0.5"></div>');
    const faded = paste(box, arrow);
    assert.equal(faded.style.opacity, '0.5');
    assert.equal(faded.style['border-width'], undefined);
  });

  it('takes the side and line height of single lines away when the whole text is painted', () => {
    const plain = element('<p style="text-align:right">Words</p>');
    const text = (lineLooks: Array<LineLook | null>): TextNode => ({ kind: 'text', tag: 'p', style: {}, runs: [{ text: 'One\nTwo' }], lineLooks });
    const looksAfter = (looks: Array<LineLook | null>) => {
      const after = paste(plain, text(looks));
      return after.kind === 'text' ? after.lineLooks : null;
    };
    assert.deepEqual(looksAfter([{ align: 'center' }, { color: '#f00', align: 'end' }]), [null, { color: '#f00' }]);
    assert.equal(looksAfter([{ align: 'center' }, { line: 1.2, align: 'end' }]), undefined);
  });

  it('carries where the words stand in a text box', () => {
    const from = element('<p style="height:200px;align-content:center">Low</p>');
    const to = element('<p style="height:300px">Words</p>');
    const after = paste(from, to);
    assert.equal(after.style['align-content'], 'center');
    assert.equal(after.style.height, '300px');
    assert.equal(paste(to, after).style['align-content'], undefined);
  });

  it('gives a chart its lettering and color only', () => {
    const chart = (style: string) => element(`<x-chart kind="column" style="width:600px;height:400px;${style}"><table><tr><th></th><th>a</th></tr><tr><td>x</td><td>1</td></tr></table></x-chart>`);
    const from = chart('font-family:Georgia;font-size:22px;font-weight:600;color:#442222;background:#fafafa;border:2px solid #111111;opacity:0.5');
    assert.equal(from.kind, 'chart');
    assert.deepEqual(copyAppearance(from).style, { 'font-family': 'Georgia', 'font-size': '22px', 'font-weight': '600', color: '#442222' });
    const own = chart('background:#eeeeee;border:3px solid #222222');
    const after = paste(from, own);
    assert.equal(after.style['font-size'], '22px');
    assert.deepEqual([after.style.background, after.style.border, after.style.opacity], ['#eeeeee', '3px solid #222222', undefined]);
  });

  const picture = (attrs: string, style = '') => element(`<img src="/_blob/11111111111111111111111111111111" alt="" ${attrs} style="width:300px;height:200px;${style}">`);

  it('neither gives a border and corners to a picture cut to an outline nor takes them from one', () => {
    const framed = picture('', 'border:4px solid #283d4b;border-radius:20px;opacity:0.5');
    const cut = picture('data-outline="M0 0L100 0L50 100Z"');
    const after = paste(framed, cut);
    assert.deepEqual([after.style.border, after.style['border-radius'], after.style.opacity], [undefined, undefined, '0.5']);
    assert.equal(paste(cut, framed).style.border, '4px solid #283d4b');
    assert.equal(paste(cut, framed).style.opacity, undefined);
  });

  it('carries the contact shadow and reflection between still pictures', () => {
    const standing = picture('data-contact-shadow="45" data-reflection="35"');
    const flat = picture('');
    const video = element('<video src="/_blob/22222222222222222222222222222222" style="width:300px;height:200px"></video>');
    const effects = (node: SlideNode) => (node.kind === 'image' ? [node.contactShadow, node.reflection] : null);
    assert.deepEqual(effects(paste(standing, flat)), [45, 35]);
    assert.deepEqual(effects(paste(flat, standing)), [undefined, undefined]);
    assert.deepEqual(effects(paste(standing, video)), [undefined, undefined]);
    assert.deepEqual(effects(paste(element('<p>Words</p>'), standing)), [45, 35]);
  });

  it('carries dots and custom dashes between lines, and clears dashes the source does not have', () => {
    const line = (style: string, attrs = '') => element(`<x-connector x1="20" y1="80" x2="400" y2="80" ${attrs} style="border-style:${style}"></x-connector>`);
    const dashes = (node: SlideNode) => (node.kind === 'connector' || node.kind === 'shape' ? node.dash : null);
    const own = line('dashed', 'dash="6 2"');
    assert.deepEqual(dashes(own), [6, 2]);
    const dotted = paste(line('dotted'), own);
    assert.equal(dotted.style['border-style'], 'dotted');
    assert.equal(dashes(dotted), undefined);
    assert.deepEqual(dashes(paste(own, line('solid'))), [6, 2]);
    assert.deepEqual(dashes(paste(element('<p style="opacity:0.5">Words</p>'), own)), [6, 2]);
    const rule = element('<x-shape kind="line" style="width:140px;height:10px;border:5px dotted #283d4b"></x-shape>');
    assert.equal(paste(rule, line('solid')).style['border-style'], 'dotted');
  });

  it('keeps what stands in for a font of Office, however the deck spells its name', () => {
    const slide = compileSlide('<section id="s"><p style="font-family:Aptos, \'Source Sans 3\', sans-serif">Words</p></section>', { id: 's', lints: false, faces: ['Source Sans 3'] }).slide;
    const after = applyAppearance(element('<p>Other</p>'), copyAppearance(slide.children[0]!), new Set(['Source Sans 3']));
    assert.equal(after.style['font-family'], "Aptos, 'Source Sans 3', sans-serif");
  });

  it('leaves a pattern off a shape, which cannot draw one', () => {
    const from = element('<div style="width:200px;height:100px;background:repeating-linear-gradient(45deg,#111111 0px,#111111 8px,#eeeeee 8px,#eeeeee 16px)"></div>');
    const to = element('<x-shape kind="rect" style="width:200px;height:100px;background:#d97757"></x-shape>');
    assert.match(copyAppearance(from).style.background ?? '', /^repeating/);
    assert.equal(paste(from, to).style.background, '#d97757');
  });
});
