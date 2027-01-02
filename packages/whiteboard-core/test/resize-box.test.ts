import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Box } from '../src/geometry.ts';
import { planResize, resizedBox, resizesInProportion, type ResizeKeys } from '../src/resize-box.ts';
import { MAX_ELEMENT_SIZE, elementTurn, type BoardElement, type ContainerElement, type ImageElement, type LinkElement, type NoteElement, type ShapeElement, type StickerElement, type TextElement, type TimerElement } from '../src/schema.ts';
import { applyResizeDrag, shrinkingSoloContainer, supportsResize, type ResizeDrag, type ResizeEdge } from '../src/selection.ts';
import { minResizeSizeForText } from '../src/text/fit.ts';
import { setTextMeasurer } from '../src/text/measure.ts';

const LONG = 'A longer label that wraps over several lines';
const shape = (fields: Partial<ShapeElement> = {}): ShapeElement => ({ type: 'shape', id: 's', kind: 'rect', x: 100, y: 100, w: 200, h: 100, color: 'white', size: 'body', text: '', ...fields });
const note = (fields: Partial<NoteElement> = {}): NoteElement => ({ type: 'note', id: 'n', x: 0, y: 0, w: 200, h: 200, tilt: 0, color: 'yellow', text: '', ...fields });
const text: TextElement = { type: 'text', id: 't', x: 100, y: 100, color: 'ink', size: 'body', text: LONG };
const picture = (fields: Partial<ImageElement> = {}): ImageElement => ({ type: 'image', id: 'i', x: 0, y: 0, w: 300, h: 120, src: '', ...fields });
const section: ContainerElement = { type: 'container', id: 'c', x: 0, y: 0, w: 300, h: 200, color: 'white', text: '' };

const link: LinkElement = { type: 'link', id: 'l', x: 0, y: 0, href: 'https://example.com', kind: 'web' };
const timer: TimerElement = { type: 'timer', id: 'm', x: 0, y: 0, durationMs: 300000, endsAt: null, remainingMs: 300000 };
const sticker: StickerElement = { type: 'sticker', id: 'k', x: 0, y: 0, w: 96, h: 96, glyph: '\u2b50' };
const live: LinkElement = { ...link, id: 'v', href: 'open-artifacts://artifact/plan', preview: { w: 400, h: 300, editable: false } };

const SE: ResizeEdge = { x: 'right', y: 'bottom' };
const NW: ResizeEdge = { x: 'left', y: 'top' };
const E: ResizeEdge = { x: 'right', y: null };
const W: ResizeEdge = { x: 'left', y: null };
const S: ResizeEdge = { x: null, y: 'bottom' };

const keys = (held: Partial<ResizeKeys> = {}): ResizeKeys => ({ shift: false, alt: false, command: false, ...held });
const SHIFT = keys({ shift: true });
const ALT = keys({ alt: true });
const COMMAND = keys({ command: true });

interface Shown {
  elements: readonly BoardElement[];
  /** Boxes that are not what is stored. */
  boxes?: Readonly<Record<string, Box>>;
}

function dragOf({ elements, boxes = {} }: Shown, edge: ResizeEdge): ResizeDrag {
  const members = new Map(elements.map((element) => {
    const { x = 0, y = 0, w = 0, h = 0 } = { ...element, ...boxes[element.id] } as Partial<Box>;
    return [element.id, { x, y, w, h }];
  }));
  const all = [...members.values()];
  const [x, y] = [Math.min(...all.map((box) => box.x)), Math.min(...all.map((box) => box.y))];
  const start = { x, y, w: Math.max(...all.map((box) => box.x + box.w)) - x, h: Math.max(...all.map((box) => box.y + box.h)) - y };
  return { before: { elements: [...elements] }, members, start, edge, freeEnds: new Map() };
}

interface Options extends Omit<Shown, 'elements'> {
  held?: ResizeKeys;
  wordsHeight?: (width: number) => number;
  /** Arrows or locked items selected too. */
  others?: boolean;
}

function boxAfter(elements: readonly BoardElement[], edge: ResizeEdge, dx: number, dy: number, { held = keys(), wordsHeight = () => 0, others = false, boxes }: Options = {}): Box {
  const several = others || elements.length > 1;
  const plan = planResize(dragOf({ elements, ...(boxes ? { boxes } : {}) }, edge), { turn: several ? 0 : elementTurn(elements[0]), several, wordsHeight: (_element, width) => wordsHeight(width) });
  const { x, y, w, h } = resizedBox(plan, dx, dy, held);
  const round = (value: number): number => Math.round(value * 100) / 100;
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

before(() => setTextMeasurer((value, font) => [...value].length * font.px * 0.5));
after(() => setTextMeasurer());

describe('a resize in proportion', () => {
  it('scales a shape that keeps its ratio, and any shape with Shift', () => {
    for (const [element, held] of [[shape({ keepRatio: true }), keys()], [shape(), SHIFT], [shape({ keepRatio: true }), keys({ shift: true, command: true })]] as const) {
      assert.deepEqual(boxAfter([element], E, 100, 0, { held }), box(100, 75, 300, 150));
      assert.deepEqual(boxAfter([element], S, 0, 50, { held }), box(50, 100, 300, 150));
      assert.deepEqual(boxAfter([element], NW, 150, 0, { held }), box(220, 160, 80, 40), 'no side goes under 40');
      assert.deepEqual(boxAfter([element], SE, 100, 0, { held }), box(100, 100, 300, 150));
      assert.deepEqual(boxAfter([element], SE, 0, 50, { held }), box(100, 100, 300, 150));
    }
  });

  it('lets Command or Ctrl stretch a shape that keeps its ratio', () => {
    assert.deepEqual(boxAfter([shape({ keepRatio: true })], SE, 20, 0, { held: COMMAND }), box(100, 100, 220, 100));
    assert.deepEqual(boxAfter([shape()], SE, 20, 0, { held: COMMAND }), box(100, 100, 220, 100));
  });

  it('scales pictures and stickers whatever is held', () => {
    for (const held of [keys(), SHIFT, COMMAND]) {
      assert.deepEqual(boxAfter([picture()], E, 150, 0, { held }), box(0, -30, 450, 180));
      assert.deepEqual(boxAfter([picture()], SE, 150, 0, { held }), box(0, 0, 450, 180));
      assert.deepEqual(boxAfter([sticker], SE, 48, 0, { held }), box(0, 0, 144, 144));
    }
    assert.deepEqual(boxAfter([picture({ w: 60, h: 24 })], SE, -30, 0), box(0, 0, 60, 24), 'a small picture does not shrink');
  });

  it('scales several items with a picture, a turned one or only locked shapes among them', () => {
    const other = shape({ id: 'o', x: 400 });
    assert.deepEqual(boxAfter([shape(), other], SE, 50, 0), box(100, 100, 550, 100));
    assert.deepEqual(boxAfter([shape(), other], SE, 50, 0, { held: SHIFT }), box(100, 100, 550, 110));
    assert.deepEqual(boxAfter([shape({ turn: 10 }), other], SE, 50, 0), box(100, 100, 550, 110));
    assert.deepEqual(boxAfter([shape({ kind: 'ellipse', h: 200 }), shape({ id: 'o', x: 400, h: 200, keepRatio: true })], E, 50, 0), box(100, 90, 550, 220));
  });

  it('stops where the words of a shape would no longer fit', () => {
    const label = shape({ x: 0, y: 0, kind: 'ellipse', w: 200, h: 200, text: LONG });
    assert.deepEqual(boxAfter([label], SE, -150, -150), box(0, 0, 150, 150));
    assert.deepEqual(boxAfter([label], NW, 150, 150), box(50, 50, 150, 150));
    assert.deepEqual(boxAfter([label], SE, -150, -150, { held: ALT }), box(25, 25, 150, 150));
    const pair = [label, shape({ id: 'o', x: 300, y: 0, w: 200, h: 200, keepRatio: true })];
    assert.deepEqual(boxAfter(pair, SE, -400, 0), box(0, 0, 375, 150));
  });
});

describe('a resize that stretches', () => {
  it('moves the dragged sides alone, and stops at 40 and at the largest size', () => {
    assert.deepEqual(boxAfter([shape()], SE, 20, 10), box(100, 100, 220, 110));
    assert.deepEqual(boxAfter([shape()], W, 300, 5), box(260, 100, 40, 100));
    assert.deepEqual(boxAfter([shape({ h: 20 })], SE, 0, -15), box(100, 100, 200, 20));
    assert.deepEqual(boxAfter([shape()], SE, 1e5, 1e5), box(100, 100, MAX_ELEMENT_SIZE, MAX_ELEMENT_SIZE));
  });

  it('resizes about the middle with Alt', () => {
    assert.deepEqual(boxAfter([shape()], SE, 20, 10, { held: ALT }), box(80, 90, 240, 120));
    assert.deepEqual(boxAfter([shape()], W, 30, 5, { held: ALT }), box(130, 100, 140, 100));
    assert.deepEqual(boxAfter([shape()], SE, -300, -300, { held: ALT }), box(180, 130, 40, 40));
    assert.deepEqual(boxAfter([shape()], SE, 20, 0, { held: keys({ alt: true, shift: true }) }), box(80, 90, 240, 120));
  });

  it('keeps room for the words of a shape resized about its middle', () => {
    const label = shape({ text: 'Supercalifragilistic' });
    const { w, h } = minResizeSizeForText(label, label, 40, 40);
    assert.ok(w > 40);
    assert.deepEqual(boxAfter([label], SE, -300, -300, { held: ALT }), box(200 - w / 2, 150 - h / 2, w, h));
  });

  it('has no middle for a note, a text or a table', () => {
    assert.deepEqual(boxAfter([note()], SE, 20, 10, { held: ALT }), box(0, 0, 220, 210));
    assert.deepEqual(boxAfter([text], E, 20, 0, { held: ALT, boxes: { t: box(100, 100, 160, 60) } }), box(100, 100, 180, 60));
  });

  it('keeps a note as tall as its words', () => {
    const wordsHeight = (width: number): number => 24000 / width;
    assert.deepEqual(boxAfter([note()], S, 0, -190, { wordsHeight }), box(0, 0, 200, 120));
    assert.deepEqual(boxAfter([note()], NW, 40, 190, { wordsHeight }), box(40, 50, 160, 150));
    assert.deepEqual(boxAfter([note()], SE, -40, 100, { wordsHeight }), box(0, 0, 160, 300));
    assert.deepEqual(boxAfter([note()], SE, 100, 0, { held: SHIFT, wordsHeight }), box(0, 0, 300, 200), 'Shift changes nothing');
  });

  it('gives a turned text or note the height its words take', () => {
    const wordsHeight = (width: number): number => 24000 / width;
    assert.equal(boxAfter([note({ turn: 20 })], E, 0, 0, { wordsHeight }).h, 200);
    assert.equal(boxAfter([{ ...text, turn: 90 }], E, 0, 40, { wordsHeight, boxes: { t: box(100, 100, 160, 60) } }).h, 120);
  });
});

describe('a section its items hold larger than it is stored', () => {
  const shown = { boxes: { c: box(0, 0, 400, 300) } };

  it('does not go in by its right or bottom side', () => {
    assert.deepEqual(boxAfter([section], SE, -100, -100, shown), box(0, 0, 400, 300));
    assert.deepEqual(boxAfter([section], SE, 50, -100, shown), box(0, 0, 450, 300));
    assert.deepEqual(boxAfter([section], NW, 100, 100, shown), box(100, 100, 300, 200));
    assert.deepEqual(boxAfter([section], SE, 50, 50, { ...shown, held: ALT }), box(0, 0, 450, 350), 'nor about its middle');
  });

  it('keeps its stored size along a side that has not moved', () => {
    const sizeAfter = (edge: ResizeEdge, dx: number, dy: number): unknown => {
      const drag = dragOf({ elements: [section], ...shown }, edge);
      const [after] = applyResizeDrag([section], drag, boxAfter([section], edge, dx, dy, shown), { fitTextToWidth: (element) => element, minResizeSizeForText: (_element, _box, w, h) => ({ w, h }) });
      return after?.type === 'container' ? [after.w, after.h] : undefined;
    };
    assert.deepEqual(sizeAfter(SE, 50, -100), [450, 200]);
    assert.deepEqual(sizeAfter(E, 50, 0), [450, 200]);
    assert.deepEqual(sizeAfter(S, 0, 50), [300, 350]);
    assert.deepEqual(shrinkingSoloContainer(dragOf({ elements: [section], ...shown }, NW)), { section, right: false, bottom: false });
    assert.equal(shrinkingSoloContainer(dragOf({ elements: [section] }, SE)), undefined);
  });
});

describe('items scaled together by one side', () => {
  const pair = [note(), shape({ x: 300, y: 0 })];
  const FITTING = { fitTextToWidth: <T>(element: T): T => element, minResizeSizeForText };
  const after = (held: ResizeKeys, elements: BoardElement[] = pair): unknown => {
    const drag = dragOf({ elements }, E);
    const plan = planResize(drag, { turn: 0, several: true, wordsHeight: () => 0 });
    return applyResizeDrag(elements, drag, resizedBox(plan, 250, 0, held), FITTING).map((element) => ('w' in element && 'h' in element ? [element.x, element.y, element.w, element.h] : []));
  };

  it('grows a note along the other side too, and only in proportion', () => {
    assert.deepEqual(after(SHIFT), [[0, -50, 300, 300], [450, -50, 300, 150]]);
    assert.deepEqual(after(keys()), [[0, 0, 300, 200], [450, 0, 300, 100]]);
  });

  it('grows a section the same way', () => {
    assert.deepEqual(after(SHIFT, [{ ...section, w: 200 }, shape({ x: 300, y: 0 })]), [[0, -50, 300, 300], [450, -50, 300, 150]]);
  });
});

describe('a shape held at the size of its words', () => {
  it('keeps the side across from the one dragged', () => {
    const label = shape({ text: 'Supercalifragilistic' });
    const FITTING = { fitTextToWidth: <T>(element: T): T => element, minResizeSizeForText };
    const { w } = minResizeSizeForText(label, label, 40, 100);
    const drag = dragOf({ elements: [label] }, W);
    const plan = planResize(drag, { turn: 0, several: false, wordsHeight: () => 0 });
    const [left] = applyResizeDrag([label], drag, resizedBox(plan, 500, 0, keys()), FITTING);
    assert.ok(left?.type === 'shape' && w > 40);
    assert.deepEqual([left.x + left.w, left.w], [300, w]);
  });
});

describe('which items only scale', () => {
  it('goes by what is selected', () => {
    assert.equal(resizesInProportion([picture()], false), true);
    assert.equal(resizesInProportion([picture(), shape()], true), true);
    assert.equal(resizesInProportion([shape({ turn: 10 })], false), false);
    assert.equal(resizesInProportion([shape({ turn: 10 }), note()], true), true);
    assert.equal(resizesInProportion([shape({ keepRatio: true })], false), false);
    assert.equal(resizesInProportion([shape({ keepRatio: true }), note()], true), true);
    assert.equal(resizesInProportion([shape(), note()], true), false);
    assert.equal(resizesInProportion([], true), false);
  });

  it('leaves out the items that cannot be sized', () => {
    assert.equal(resizesInProportion([sticker, timer], true), true);
    assert.equal(resizesInProportion([shape({ keepRatio: true }), link], true), true);
    assert.equal(resizesInProportion([shape({ kind: 'ellipse', w: 100 }), timer], true), true);
    assert.equal(resizesInProportion([shape({ kind: 'ellipse', w: 100 }), live], true), false, 'a live card stretches');
    assert.equal(resizesInProportion([sticker, live], true), false);
    assert.equal(resizesInProportion([timer, link], true), false);
  });
});

describe('resizing with items that cannot be sized', () => {
  const FITTING = { fitTextToWidth: <T>(element: T): T => element, minResizeSizeForText };

  it('knows which items can be', () => {
    assert.deepEqual([shape(), note(), text, picture(), section, sticker, live].map(supportsResize), Array(7).fill(true));
    assert.deepEqual([link, timer].map(supportsResize), [false, false]);
    assert.equal(supportsResize({ type: 'arrow', id: 'a', from: [0, 0], to: [9, 9], head: 'end', dash: false, color: 'ink' }), false);
  });

  it('moves a timer and a plain card along, as large as they were', () => {
    const elements = [shape({ x: 0, y: 0 }), { ...timer, x: 300, y: 20 }, { ...link, x: 300, y: 60 }];
    const drag = dragOf({ elements, boxes: { m: { x: 300, y: 20, w: 100, h: 40 }, l: { x: 300, y: 60, w: 100, h: 40 } } }, SE);
    const plan = planResize(drag, { turn: 0, several: true, wordsHeight: () => 0 });
    const box = resizedBox(plan, 400, 100, keys());
    assert.deepEqual(box, { x: 0, y: 0, w: 800, h: 200 });
    const [resized, moved, carried] = applyResizeDrag(elements, drag, box, FITTING);
    assert.deepEqual(resized, shape({ x: 0, y: 0, w: 400, h: 200 }));
    assert.deepEqual(moved, { ...timer, x: 600, y: 40 });
    assert.deepEqual(carried, { ...link, x: 600, y: 120 });
  });

  it('keeps the words of a circle in it beside a timer', () => {
    const circle = shape({ kind: 'ellipse', x: 0, y: 0, w: 200, h: 200, text: LONG });
    const beside = (other: BoardElement): number => {
      const drag = dragOf({ elements: [circle, other], boxes: { [other.id]: { x: 200, y: 0, w: 200, h: 200 } } }, SE);
      return resizedBox(planResize(drag, { turn: 0, several: true, wordsHeight: () => 0 }), -390, -190, keys()).h;
    };
    assert.ok(beside(timer) > 40);
    assert.equal(beside(timer), beside(shape({ id: 'q', x: 200, y: 0, h: 200, keepRatio: true })));
  });

  it('holds the far side of a live card once it is as small as it gets', () => {
    const { w, h } = live.preview!;
    const drag = dragOf({ elements: [live], boxes: { v: { x: 0, y: 0, w, h } } }, NW);
    const plan = planResize(drag, { turn: 0, several: false, wordsHeight: () => 0 });
    assert.deepEqual(resizedBox(plan, 1000, 1000, keys()), { x: 280, y: 180, w: 120, h: 120 });
    assert.deepEqual(resizedBox(plan, 1000, 1000, SHIFT), { x: 240, y: 180, w: 160, h: 120 });
    assert.deepEqual(resizedBox(plan, -100, 0, keys()), { x: -100, y: 0, w: 500, h: 300 });
    const [small] = applyResizeDrag([live], drag, resizedBox(plan, 1000, 1000, keys()), FITTING);
    assert.deepEqual(small, { ...live, x: 280, y: 180, preview: { ...live.preview, w: 120, h: 120 } });
  });
});
