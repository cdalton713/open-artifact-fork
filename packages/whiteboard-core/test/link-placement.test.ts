import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { elementLayoutBox } from '../src/geometry.ts';
import { placeResizedLink, SHOWN_LINK_MARGIN } from '../src/link-placement.ts';
import type { BoardElement, LinkElement } from '../src/schema.ts';

const href = 'open-artifacts://artifact/art_abcdef1234';
const card = (x: number, y: number): LinkElement => ({ type: 'link', id: 'l', x, y, href });
const shown = (link: LinkElement): LinkElement => ({ ...link, preview: { w: 560, h: 360, editable: false } });
const shape = (id: string, x: number, y: number, w = 200, h = 120): BoardElement => ({ type: 'shape', id, kind: 'rect', color: 'white', text: '', x, y, w, h }) as BoardElement;
const view = { x: -2000, y: -2000, w: 6000, h: 6000 };
const grow = (elements: BoardElement[]): readonly BoardElement[] => {
  const before = elementLayoutBox(elements.find((element) => element.id === 'l')!)!;
  const next = elements.map((element) => (element.id === 'l' ? shown(element as LinkElement) : element));
  return placeResizedLink(next, 'l', before, view);
};
const box = (elements: readonly BoardElement[], id: string) => elementLayoutBox(elements.find((element) => element.id === id)!)!;
const meets = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('a link card that grows into its page', () => {
  it('stays where it is when nothing is in the way', () => {
    const elements = [card(0, 0), shape('far', 2000, 2000)];
    assert.equal(box(grow(elements), 'l').x, box([shown(card(0, 0))], 'l').x);
  });

  it('moves clear of what it would cover', () => {
    const placed = grow([card(0, 0), shape('beside', 400, 100)]);
    assert.equal(meets(box(placed, 'l'), box(placed, 'beside')), false);
  });

  it('keeps inside its section below what it would cover, and the section grows to hold it', () => {
    const section: BoardElement = { type: 'container', id: 's', x: 0, y: 0, w: 700, h: 300, color: 'white', text: 'Plan' };
    const placed = grow([section, card(40, 40), shape('inside', 300, 60, 200, 80)]);
    const link = box(placed, 'l');
    const grown = placed.find((element) => element.id === 's') as { x: number; y: number; w: number; h: number };
    assert.ok(link.y >= 60 + 80 + SHOWN_LINK_MARGIN, 'below the shape inside');
    assert.ok(link.x >= 0 && link.x + link.w <= grown.x + grown.w && link.y + link.h <= grown.y + grown.h, 'the section holds it');
    assert.ok(grown.h > 300);
  });
});
