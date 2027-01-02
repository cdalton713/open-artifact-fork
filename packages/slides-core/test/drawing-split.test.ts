import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attributeValue, parseHtml, walkElements, type HtmlElement } from '@openartifactsai/dc/html';

import {
  compileSlide,
  createSourceDeck,
  isDrawingPiece,
  liftLabels,
  liftShape,
  nodeAt,
  patchSourceSlide,
  readSourceSlide,
  serializeSlide,
  setNodeRect,
  LIMITS,
  type DrawingPage,
  type DrawingPress,
  type DrawingSplit,
  type DrawnPart,
  type NodePath,
  type Rect,
  type Slide,
} from '../src/index.ts';
import { svgMarkupProblem } from '../src/svg-guard.ts';

const ANIMATION = /^(?:animate|set)/;
const read = (inside: string): Slide => compileSlide(`<section id="s">${inside}</section>`).slide;
const wrong = (slide: Slide): unknown[] => compileSlide(serializeSlide(slide)).diagnostics.filter((d) => !/fonts never load/.test(d.message));

/** A drawing 400 by 200, at twice its size on the slide. */
const PLACE = 'position:absolute;left:100px;top:50px;width:800px;height:400px';
const drawing = (inside: string, style = PLACE, attrs = ''): string => `<svg viewBox="0 0 400 200" aria-label="Flow" style="${style}"${attrs}>${inside}</svg>`;

const number = (el: HtmlElement, name: string, otherwise = 0): number => parseFloat(attributeValue(el, name) ?? String(otherwise));

/** Reads as a page would, from the attributes alone: letters are half as wide as they are high, and a path is the box of its numbers. */
function pageOf(markup: string, styles: Record<number, Record<string, string>> = {}): DrawingPage {
  const list = (source: string): HtmlElement[] => {
    const found: HtmlElement[] = [];
    walkElements(parseHtml(source), (el) => void (ANIMATION.test(el.tag) || found.push(el)));
    return found;
  };
  const elements = list(markup);
  const inherited = (el: HtmlElement | null, name: string): string | undefined => (el ? (attributeValue(el, name) ?? inherited(el.parent, name)) : undefined);
  const INHERITED: Record<string, string> = {
    fill: 'black', stroke: 'none', 'stroke-width': '1', 'font-size': '16px', 'font-weight': '400', 'font-family': 'Host', 'font-style': 'normal', 'letter-spacing': 'normal',
    'text-transform': 'none', 'text-anchor': 'start', 'stroke-linejoin': 'miter', 'stroke-dasharray': 'none', visibility: 'visible',
  };
  const look = (el: HtmlElement, property: string): string => {
    if (property === 'mask-image') return attributeValue(el, 'mask') ?? 'none';
    if (property in INHERITED) return inherited(el, property) ?? INHERITED[property]!;
    return attributeValue(el, property) ?? (property === 'rx' || property === 'ry' ? 'auto' : '');
  };
  const own = (el: HtmlElement): Rect | null => {
    if (el.tag === 'rect') return { x: number(el, 'x'), y: number(el, 'y'), w: number(el, 'width'), h: number(el, 'height') };
    if (el.tag === 'circle' || el.tag === 'ellipse') {
      const rx = number(el, el.tag === 'circle' ? 'r' : 'rx');
      const ry = number(el, el.tag === 'circle' ? 'r' : 'ry');
      return { x: number(el, 'cx') - rx, y: number(el, 'cy') - ry, w: rx * 2, h: ry * 2 };
    }
    if (el.tag === 'path') {
      const numbers = (attributeValue(el, 'd') ?? '').match(/-?[\d.]+/g)!.map(Number);
      const [across, down] = [0, 1].map((side) => {
        const along = numbers.filter((_, i) => i % 2 === side).sort((a, b) => a - b);
        return { start: along[0]!, size: along.at(-1)! - along[0]! };
      });
      return { x: across!.start, y: down!.start, w: across!.size, h: down!.size };
    }
    if (el.tag !== 'text') return null;
    const size = parseFloat(look(el, 'font-size'));
    let words = '';
    const gather = (node: HtmlElement): void => node.children.forEach((child) => (child.type === 'text' ? (words += child.value) : child.type === 'element' && gather(child)));
    gather(el);
    const w = (words.replace(/\s+/g, ' ').trim().length * size) / 2;
    const anchor = look(el, 'text-anchor');
    return { x: number(el, 'x') - (anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0), y: number(el, 'y') - size, w, h: size * 1.2 };
  };
  /** Moves add up; one turn is about the origin. */
  const matrixOf = (el: HtmlElement): DrawnPart['matrix'] => {
    let [x, y, angle, zoom] = [0, 0, 0, 1];
    for (let at: HtmlElement | null = el; at; at = at.parent) {
      const transform = attributeValue(at, 'transform') ?? '';
      const moved = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(transform);
      if (moved) [x, y] = [x + Number(moved[1]), y + Number(moved[2])];
      angle += (Number(/rotate\(([-\d.]+)\)/.exec(transform)?.[1] ?? 0) * Math.PI) / 180;
      zoom *= Number(/scale\(([-\d.]+)\)/.exec(transform)?.[1] ?? 1);
    }
    return [zoom * Math.cos(angle), zoom * Math.sin(angle), -zoom * Math.sin(angle), zoom * Math.cos(angle), x, y];
  };
  const inkOf = (el: HtmlElement): Rect | null => {
    const box = own(el);
    const line = look(el, 'stroke') === 'none' ? 0 : parseFloat(look(el, 'stroke-width'));
    const seen = box && (line || look(el, 'fill') !== 'none') && attributeValue(el, 'opacity') !== '0';
    const [, , , , x, y] = matrixOf(el);
    return seen ? { x: box.x + x - line / 2, y: box.y + y - line / 2, w: box.w + line, h: box.h + line } : null;
  };
  const inDefs = (el: HtmlElement | null): boolean => el !== null && (el.tag === 'defs' || inDefs(el.parent));
  return {
    part: (nth) => {
      const box = own(elements[nth]!);
      return box && { box, matrix: matrixOf(elements[nth]!) };
    },
    look: (nth, property) => (nth === 'host' ? (INHERITED[property] ?? '') : (styles[nth]?.[property] ?? look(elements[nth]!, property))),
    painted: async (source, _layers, within) => {
      const inks = list(source).flatMap((el) => (inDefs(el) ? [] : (inkOf(el) ?? [])));
      const near = inks.filter((ink) => !within || (ink.x < within.x + within.w && within.x < ink.x + ink.w && ink.y < within.y + within.h && within.y < ink.y + ink.h));
      if (!near.length) return null;
      const x = Math.min(...near.map((ink) => ink.x));
      const y = Math.min(...near.map((ink) => ink.y));
      return { x, y, w: Math.max(...near.map((ink) => ink.x + ink.w)) - x, h: Math.max(...near.map((ink) => ink.y + ink.h)) - y };
    },
  };
}

function press(slide: Slide, path: NodePath, x: number, y: number, more: Partial<DrawingPress> & { styles?: Record<number, Record<string, string>> } = {}): DrawingPress {
  const node = nodeAt(slide, path);
  const markup = node?.kind === 'svg' ? node.markup : '<svg></svg>';
  const { styles, ...rest } = more;
  return { slide, path, size: { w: 800, h: 400 }, at: { x, y }, faces: new Set(), page: pageOf(markup, styles), ...rest };
}

const split = (result: DrawingSplit | 'full' | undefined): DrawingSplit => {
  assert.ok(result && result !== 'full', String(result));
  return result;
};
const childrenAt = (slide: Slide, path: NodePath) => {
  const box = nodeAt(slide, path);
  assert.ok(box?.kind === 'box');
  return box.children;
};
const markupAt = (slide: Slide, path: NodePath): string => {
  const node = nodeAt(slide, path);
  assert.ok(node?.kind === 'svg');
  return node.markup;
};

describe('the words of a drawing', () => {
  const TWO = '<rect x="10" y="10" width="100" height="60" fill="#eee"/><text x="20" y="40" fill="#123456" font-size="20">Plan <tspan font-weight="700">now</tspan></text><g transform="translate(200 0)"><text x="50" y="100" text-anchor="middle">Ship</text></g>';

  it('all become text where they were drawn, in one group in the place of the drawing', () => {
    const { slide, path } = split(liftLabels(press(read(drawing(TWO, PLACE, ' id="flow" data-build-in="fade 1"')), [0], 30, 35)));
    assert.deepEqual(path, [0, 1]);
    const group = nodeAt(slide, [0])!;
    assert.equal(group.id, 'flow');
    assert.equal(group.buildIn?.effect, 'fade');
    assert.ok(group.kind === 'box' && group.group);
    assert.deepEqual(group.style, { position: 'absolute', left: '100px', top: '50px', width: '800px', height: '400px' });
    const [rest, first, second] = childrenAt(slide, [0]);
    assert.ok(rest!.kind === 'svg' && rest!.alt === 'Flow' && !rest!.id && !rest!.buildIn);
    assert.ok(!rest.markup.includes('<text') && rest.markup.includes('<rect'));
    assert.ok(first!.kind === 'text');
    assert.deepEqual(first.runs, [{ text: 'Plan ' }, { text: 'now', marks: { b: true } }]);
    assert.equal(first.style.left, '40px');
    assert.equal(first.style['font-size'], '40px');
    assert.equal(first.style.color, '#123456');
    assert.equal(first.style['white-space'], 'nowrap');
    // The line is 48 px high and its middle is that of the drawn words.
    assert.equal(first.style.top, '40px');
    assert.equal(second!.style.left, '500px');
    assert.equal(second!.style.transform, 'translateX(-50%)');
    assert.equal(second!.style['text-align'], 'center');
    assert.deepEqual(wrong(slide), []);
  });

  it('are found with some room along the line and none across it', () => {
    const slide = read(drawing('<text x="100" y="100" font-size="20">Plan</text>'));
    // Drawn from 100 to 140 and from 80 to 104.
    assert.ok(liftLabels(press(slide, [0], 98, 90)));
    assert.ok(liftLabels(press(slide, [0], 142.9, 90)));
    assert.equal(liftLabels(press(slide, [0], 96, 90)), undefined);
    assert.equal(liftLabels(press(slide, [0], 120, 79)), undefined);
    assert.equal(liftLabels(press(slide, [0], 120, 105)), undefined);
  });

  it('keep the end they were set from, and their turn', () => {
    const slide = read(drawing('<text x="380" y="40" text-anchor="end">Later</text><text x="100" y="0" transform="rotate(90)">Up</text>'));
    const { slide: next, path } = split(liftLabels(press(slide, [0], 4, 108)));
    const [, end, turned] = childrenAt(next, [0]);
    assert.equal(end!.style.right, '40px');
    assert.equal(end!.style.left, undefined);
    assert.equal(turned!.style.transform, 'translate(-50%, -50%) rotate(90deg)');
    assert.deepEqual(path, [0, 2]);
    assert.deepEqual(wrong(next), []);
  });

  it('stay in the drawing when a text box cannot show them', () => {
    const kept = (inside: string, x = 120, y = 95): void => assert.equal(liftLabels(press(read(drawing(inside)), [0], x, y)), undefined, inside);
    kept('<text id="a" x="100" y="100">Plan</text>');
    kept('<text x="100" y="100" dy="4">Plan</text>');
    kept('<text x="100 120" y="100">Plan</text>');
    kept('<text x="100" y="100"><tspan x="100">Plan</tspan></text>');
    kept('<text x="100" y="100" stroke="red">Plan</text>');
    kept('<text x="100" y="100" fill="url(#g)">Plan</text>');
    kept('<text x="100" y="100" opacity="0.5">Plan</text>');
    kept('<g opacity="0.5"><text x="100" y="100">Plan</text></g>');
    kept('<g transform="scale(2)"><text x="50" y="50">Plan</text></g>', 110, 90);
    kept('<text x="100" y="100" font-size="3">Plan of the year</text>', 105, 99);
    kept('<text x="-20" y="100">Plan and more</text>', 10);
  });

  it('take the families the deck has', () => {
    const slide = read(drawing('<text x="100" y="100" font-family="Lora, Nowhere">Plan</text>'));
    const family = (faces: string[]): string | undefined => childrenAt(split(liftLabels(press(slide, [0], 110, 95, { faces: new Set(faces) }))).slide, [0])[1]!.style['font-family'];
    assert.equal(family(['lora']), 'Lora');
    assert.equal(family([]), undefined);
  });

  it('leave one at a time when the slide has no room for all of them', () => {
    const many = Array.from({ length: 30 }, (_, i) => `<text x="${(i % 10) * 40}" y="${20 + 40 * Math.floor(i / 10)}">L${i}</text>`).join('');
    const { slide, path } = split(liftLabels(press(read(`${drawing(many)}${'<p>x</p>'.repeat(LIMITS.elementsHard - 10)}`), [0], 45, 15)));
    assert.deepEqual(path, [0, 1]);
    const [rest, only, ...more] = childrenAt(slide, [0]);
    assert.ok(rest!.kind === 'svg' && rest.markup.includes('L0<') && !rest.markup.includes('>L1<'));
    assert.ok(only!.kind === 'text' && only.runs[0]!.text === 'L1');
    assert.equal(more.length, 0);
  });

  it('have no room left on a slide with as many elements as it can hold', () => {
    const full = `${drawing('<text x="100" y="100">Plan</text>')}${'<p>x</p>'.repeat(LIMITS.elementsHard - 2)}`;
    assert.equal(liftLabels(press(read(full), [0], 110, 95)), 'full');
  });
});

describe('a shape of a drawing', () => {
  const lift = async (inside: string, x: number, y: number, more = {}): Promise<DrawingSplit> => split(await liftShape(press(read(drawing(inside)), [0], x, y, more)));

  it('becomes a rectangle with its fill, border and corners', async () => {
    const { slide, path } = await lift('<path d="M0 0 L400 200" stroke="black"/><g transform="translate(20 10)"><rect x="30" y="20" width="100" height="60" rx="8" fill="#ffcc00" stroke="#333" stroke-width="4"/></g>', 100, 60);
    assert.deepEqual(path, [0, 1]);
    const piece = nodeAt(slide, path)!;
    assert.ok(piece.kind === 'shape' && piece.shape === 'rounded');
    assert.deepEqual(piece.style, {
      position: 'absolute', left: '96px', top: '56px', width: '208px', height: '128px', background: '#ffcc00', border: '8px solid #333333', 'border-radius': '20px',
    });
    assert.equal(childrenAt(slide, [0]).length, 2);
    assert.ok(!markupAt(slide, [0, 0]).includes('<rect') && !markupAt(slide, [0, 0]).includes('<g'));
    assert.deepEqual(wrong(slide), []);
  });

  it('becomes an ellipse', async () => {
    const { slide, path } = await lift('<path d="M0 0 L400 200" stroke="black"/><circle cx="100" cy="100" r="40" fill="none" stroke="red" stroke-width="2"/>', 100, 60);
    const piece = nodeAt(slide, path)!;
    assert.ok(piece.kind === 'shape' && piece.shape === 'ellipse');
    assert.deepEqual(piece.style, { position: 'absolute', left: '118px', top: '118px', width: '164px', height: '164px', border: '4px solid #ff0000' });
    assert.deepEqual(wrong(slide), []);
  });

  it('is a small drawing of its own when no shape looks like it, with what it refers to', async () => {
    const { slide, path } = await lift('<title>All</title><defs><linearGradient id="g"><stop offset="50%"/></linearGradient></defs><rect width="400" height="200" fill="#fff"/><path d="M50 40 L90 100" fill="url(#g)"/>', 60, 60);
    const piece = nodeAt(slide, path)!;
    assert.ok(piece.kind === 'svg' && piece.decorative && piece.alt === '');
    assert.deepEqual(piece.style, { position: 'absolute', left: '100px', top: '80px', width: '80px', height: '120px' });
    assert.match(piece.markup, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="50 40 40 60"><defs>/);
    assert.ok(piece.markup.includes('id="g"') && piece.markup.includes('<path') && !piece.markup.includes('<rect') && !piece.markup.includes('<title'));
    assert.ok(isDrawingPiece(slide, path) && !isDrawingPiece(slide, [0, 0]) && !isDrawingPiece(slide, [0]));
    assert.equal(svgMarkupProblem(piece.markup), undefined);
    assert.deepEqual(wrong(slide), []);
  });

  it('leaves what lies over it over it', async () => {
    const { slide, path } = await lift('<rect width="400" height="200" fill="#fff"/><rect x="50" y="40" width="100" height="80" fill="blue"/><path id="p" d="M300 10 L320 30"/><use href="#p"/><path d="M200 10 L220 30"/>', 60, 60);
    assert.deepEqual(path, [0, 1]);
    const [rest, , over] = childrenAt(slide, [0]);
    assert.ok(rest!.kind === 'svg' && over!.kind === 'svg');
    // What the drawing over it refers to stays beside it.
    assert.ok(rest.markup.includes('<defs><path id="p"') && !rest.markup.includes('blue') && !rest.markup.includes('<use'));
    assert.ok(over.markup.includes('viewBox="0 0 400 200"') && over.markup.includes('<use') && !over.markup.includes('blue'));
    assert.deepEqual(over.style, { position: 'absolute', left: '0', top: '0', width: '800px', height: '400px' });
  });

  it('is looked for right under the press first, then close beside it', async () => {
    const near = '<rect width="400" height="200" fill="none" stroke="none"/><path d="M0 0 L50 50"/><rect x="100" y="100" width="100" height="50" fill="red"/>';
    assert.equal(nodeAt((await lift(near, 97.5, 120)).slide, [0, 1])!.kind, 'shape');
    assert.equal(await liftShape(press(read(drawing(near)), [0], 95, 120)), undefined);
  });

  it('is not taken out when it is all there is', async () => {
    assert.equal(await liftShape(press(read(drawing('<rect x="50" y="40" width="100" height="80"/>')), [0], 60, 60)), undefined);
    const { slide, path } = await lift('<rect width="400" height="200" fill="#fff"/><path d="M50 40 L90 100"/>', 60, 60);
    const again = press(slide, path, 60, 60, { size: { w: 80, h: 120 } });
    assert.equal(await liftShape(again), undefined);
  });

  it('comes out of a piece next to it, and an empty piece goes', async () => {
    const { slide } = await lift('<rect width="400" height="200" fill="#fff"/><path d="M50 40 L90 100"/><path d="M300 10 L320 30"/>', 60, 60);
    const loose = split(await liftShape(press(slide, [0, 2], 310, 20)));
    assert.deepEqual(loose.path, [0, 2]);
    assert.equal(childrenAt(loose.slide, [0]).length, 3);
    assert.deepEqual(nodeAt(loose.slide, [0, 2])!.style, { position: 'absolute', left: '600px', top: '20px', width: '40px', height: '40px' });
  });

  it('stays in a drawing whose parts depend on its size, or that turns, or is a link', async () => {
    const PAIR = '<rect width="400" height="200" fill="#fff"/><path d="M50 40 L90 100"/>';
    const kept = async (inside: string, style = PLACE, attrs = ''): Promise<void> => assert.equal(await liftShape(press(read(drawing(inside, style, attrs)), [0], 60, 60)), undefined, inside + style + attrs);
    await kept(`${PAIR}<rect width="10%" height="4"/>`);
    await kept(`${PAIR}<svg><path d="M0 0 L9 9"/></svg>`);
    await kept(`<defs><linearGradient id="g" gradientUnits="userSpaceOnUse"/></defs>${PAIR}`);
    await kept(PAIR, `${PLACE};transform:rotate(5deg)`);
    await kept(PAIR, `${PLACE};opacity:0.5`);
    await kept(PAIR, PLACE, ' preserveAspectRatio="none"');
    const linked = read(drawing(PAIR));
    linked.children[0]!.link = 'https://example.com/';
    assert.equal(await liftShape(press(linked, [0], 60, 60)), undefined);
    const turned = read(`<div style="position:absolute;left:0px;top:0px;width:900px;height:500px;transform:rotate(5deg)">${drawing(PAIR)}</div>`);
    assert.equal(await liftShape(press(turned, [0, 0], 60, 60)), undefined);
    assert.equal(await liftShape(press(read(drawing(PAIR)), [0], 60, 60, { size: { w: 800, h: 500 } })), undefined);
  });
});

describe('where the pieces go', () => {
  const INSIDE = '<rect width="400" height="200" fill="#fff"/><text x="100" y="100">Plan</text>';

  it('takes the place of a drawing in the flow', () => {
    const slide = read(`<div style="display:flex;gap:20px">${drawing(INSIDE, 'width:800px;height:400px;flex:1;align-self:center')}<p>After</p></div>`);
    const { slide: next, path } = split(liftLabels(press(slide, [0, 0], 110, 95)));
    assert.deepEqual(path, [0, 0, 1]);
    assert.deepEqual(nodeAt(next, [0, 0])!.style, { position: 'relative', width: '800px', height: '400px', 'align-self': 'center', flex: 'none' });
    assert.deepEqual(nodeAt(next, [0, 0, 0])!.style, { position: 'absolute', left: '0', top: '0', width: '800px', height: '400px' });
    assert.deepEqual(wrong(next), []);
  });

  it('lie beside a drawing that is pinned in a box already', () => {
    const host = `<div style="position:absolute;left:300px;top:200px;width:1000px;height:600px">${drawing(INSIDE)}<p style="position:absolute;left:0px;top:0px">Over</p></div>`;
    const { slide, path } = split(liftLabels(press(read(host), [0, 0], 110, 95)));
    assert.deepEqual(path, [0, 1]);
    assert.deepEqual(childrenAt(slide, [0]).map((child) => child.kind), ['svg', 'text', 'text']);
    assert.equal(nodeAt(slide, path)!.style.left, '300px');
    assert.deepEqual(wrong(slide), []);
  });

  it('keep their place and their type when the group is made larger', () => {
    const { slide } = split(liftLabels(press(read(drawing(`${INSIDE}<text x="380" y="40" text-anchor="end">Later</text>`)), [0], 110, 95)));
    const larger = childrenAt(setNodeRect(slide, [0], { x: 100, y: 50, w: 1600, h: 600 }), [0]);
    assert.deepEqual([larger[1]!.style.left, larger[1]!.style['font-size']], ['500px', '32px']);
    assert.equal(parseFloat(larger[1]!.style.top!), parseFloat(childrenAt(slide, [0])[1]!.style.top!) * 1.5);
    assert.equal(larger[2]!.style.right, '260px');
  });

  it('is written into a deck of source files, and read back the same', async () => {
    const deck = createSourceDeck('.art{position:absolute;left:100px;top:50px;width:800px;height:400px}');
    const file = `<section id="s"><h2>Title</h2><svg class="art" viewBox="0 0 400 200" aria-label="Flow">${INSIDE}<path d="M50 40 L90 100"/></svg></section>`;
    const before = readSourceSlide(file, deck, { id: 's', index: 0 }).slide;
    const words = split(liftLabels(press(before, [1], 110, 95)));
    const shape = split(await liftShape(press(words.slide, [1, 0], 60, 60)));
    const written = patchSourceSlide(file, before, shape.slide, deck);
    assert.ok(written);
    const back = readSourceSlide(written, deck, { id: 's', index: 0 }).slide;
    const drawn = (slide: Slide) => childrenAt(slide, [1]).map((child) => [child.kind, child.style.left, child.style.top, child.style.width, child.style.height]);
    assert.deepEqual(drawn(back), drawn(shape.slide));
    const group = nodeAt(back, [1])!;
    assert.ok(group.kind === 'box' && group.group);
    assert.deepEqual([group.style.left, group.style.top, group.style.width, group.style.height], ['100px', '50px', '800px', '400px']);
  });
});
