import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, patchStyle, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { parentLayout, sizeModeOf, sizeModePatch, type Dimension, type ParentLayout, type SizeMode } from '../src/lib/size-mode.ts';

/** The one child of a container styled `box`, itself styled `style`. */
function child(style: string, box = 'display:flex;flex-direction:column', tag = 'p'): { node: SlideNode; parent: ParentLayout } {
  const inner = tag === 'p' ? `<p style="${style}">Text</p>` : `<x-shape kind="rect" style="${style};background:#336699"></x-shape>`;
  const { slide } = compileSlide(`<section id="s"><div style="${box}">${inner}</div></section>`);
  return { node: nodeAt(slide, [0, 0])!, parent: parentLayout(slide, [0, 0]) };
}

const mode = ({ node, parent }: ReturnType<typeof child>, dimension: Dimension): SizeMode => sizeModeOf(node, parent, dimension);

function after({ node, parent }: ReturnType<typeof child>, dimension: Dimension, next: SizeMode): { style: StyleMap; mode: SizeMode } {
  const styled = { ...node, style: patchStyle(node.style, sizeModePatch(node, parent, dimension, next, 200)) } as SlideNode;
  return { style: styled.style, mode: sizeModeOf(styled, parent, dimension) };
}

describe('size modes of children placed by auto margins', () => {
  it('a child of a column with an auto margin at a side hugs, whatever the alignment says', () => {
    assert.equal(mode(child(''), 'w'), 'fill');
    for (const margin of ['0 auto', '0 0 0 auto', '0 auto 0 0']) {
      assert.equal(mode(child(`margin:${margin}`), 'w'), 'hug', margin);
      assert.equal(mode(child(`margin:${margin};align-self:stretch`), 'w'), 'hug', margin);
    }
    assert.equal(mode(child('margin:auto 0'), 'w'), 'fill');
  });

  it('in a row and in a grid the two dimensions read their own margins', () => {
    const row = 'display:flex;flex-direction:row';
    assert.equal(mode(child('margin:auto 0 0', row), 'h'), 'hug');
    assert.equal(mode(child('margin:0 auto', row), 'h'), 'fill');
    const grid = 'display:grid;grid-template-columns:1fr 1fr';
    assert.equal(mode(child('margin:0 auto', grid), 'w'), 'hug');
    assert.equal(mode(child('margin:0 auto', grid), 'h'), 'fill');
  });

  it('a size of its own is fixed, and so is an element with no content to hug', () => {
    const sized = child('margin-top:auto;width:120px;height:80px');
    assert.deepEqual([mode(sized, 'w'), mode(sized, 'h')], ['fixed', 'fixed']);
    assert.equal(mode(child('margin:0 auto;height:40px', undefined, 'x-shape'), 'w'), 'fixed');
  });

  it('Fill takes the auto margins away along that dimension only', () => {
    const filled = after(child('margin:auto auto 12px'), 'w', 'fill');
    assert.equal(filled.mode, 'fill');
    assert.equal(filled.style.margin, 'auto 0 12px');
    assert.equal(after(child('margin:0 auto'), 'w', 'fill').style.margin, undefined);
    const main = after(child('margin:auto 0'), 'h', 'fill');
    assert.deepEqual([main.mode, main.style.margin, main.style.flex], ['fill', undefined, '1']);
  });

  it('Hug leaves an element that its margins place where it is', () => {
    const hugged = after(child('margin:0 auto;width:300px'), 'w', 'hug');
    assert.equal(hugged.mode, 'hug');
    assert.equal(hugged.style['align-self'], undefined);
    assert.equal(hugged.style.width, undefined);
    assert.equal(after(child(''), 'w', 'hug').style['align-self'], 'start');
  });
});
