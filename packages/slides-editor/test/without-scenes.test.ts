import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { withoutScenes } from '../src/lib/without-scenes.ts';

const place = (left: number) => `position:absolute;left:${left}px;top:0;width:300px;height:200px`;
const scene = (left: number) => `<x-embed style="${place(left)}"><script>frame({ draw() {} })</script></x-embed>`;
const page = (left: number) => `<x-embed style="${place(left)}"><p>Map</p></x-embed>`;
const kinds = (html: string) => withoutScenes(compileSlide(`<section>${html}</section>`).slide).children.map((node) => node.kind);

describe('pictures without scripted scenes', () => {
  it('drops a scene and keeps an ordinary embed and the rest', () => {
    assert.deepEqual(kinds(`<p style="${place(0)}">Title</p>${scene(400)}${page(800)}`), ['text', 'embed']);
  });

  it('leaves nothing on a slide that was only a scene', () => {
    assert.deepEqual(kinds(scene(0)), []);
  });

  it('drops a scene inside a box, keeping the box', () => {
    const slide = compileSlide(`<section><div style="${place(0)}"></div>${scene(400)}${page(800)}</section>`).slide;
    const [box, ...embeds] = slide.children;
    assert.equal(box?.kind, 'box');
    if (box?.kind !== 'box') return;
    const boxed = withoutScenes({ ...slide, children: [{ ...box, children: embeds }] }).children[0];
    assert.deepEqual(boxed?.kind === 'box' && boxed.children, [embeds[1]]);
  });
});
