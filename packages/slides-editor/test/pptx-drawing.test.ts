import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ZipArchive } from '../src/import/zip-read.ts';
import { shaftCap } from '../src/render/stroke.ts';
import type { CssColor } from '../src/services/export/css.ts';
import { writePptx, type ConnectorElement, type PptxMedia, type PptxSlide, type ShapeElement, type SlideElement } from '../src/services/export/ooxml.ts';
import { arrowSize, attachConnectors, connectorFrame, connectorOutset, lineDash, pictureScale, shapeOutset } from '../src/services/export/pptx-shapes.ts';

const INK: CssColor = { hex: '1F3A5F', alpha: 1 };

async function unpack(slide: Partial<PptxSlide>, media: PptxMedia[] = []): Promise<ZipArchive> {
  return new ZipArchive(await writePptx({ title: 'Drawings', slides: [{ elements: [], ...slide }], media }));
}

async function partText(zip: ZipArchive, path: string): Promise<string> {
  const text = await zip.readText(path);
  assert.ok(text !== null, `${path} is in the file`);
  return text;
}

const slideXml = async (...elements: SlideElement[]): Promise<string> => partText(await unpack({ elements }), 'ppt/slides/slide1.xml');

const card = (x: number, y: number, preset: 'rect' | 'ellipse' | 'diamond' = 'rect'): ShapeElement => ({
  type: 'shape',
  name: 'Card',
  box: { x, y, w: 200, h: 100 },
  geometry: { preset },
  fill: { type: 'solid', color: INK },
});

function connector(...route: [number, number][]): { element: ConnectorElement; route: [number, number][] } {
  const frame = connectorFrame(route);
  assert.ok(frame);
  return { element: { type: 'connector', name: 'Connector', ...frame, line: { width: 4, color: INK, tail: 'triangle' }, description: 'connector' }, route };
}

describe('connectors', () => {
  it('writes a straight one attached to the shapes at its ends', async () => {
    const { element, route } = connector([300, 150], [600, 150]);
    // The connector is drawn before the second card: ends are found once every shape is placed.
    const elements = [card(100, 100), element, card(600, 100)];
    attachConnectors(elements, new Map([[element, route]]));
    const xml = await slideXml(...elements);
    const cards = [...xml.matchAll(/<p:cNvPr id="(\d+)" name="Card"/g)].map((found) => found[1]);
    assert.match(xml, /<a:prstGeom prst="straightConnector1">/);
    assert.ok(xml.includes(`<p:cNvCxnSpPr><a:stCxn id="${cards[0]}" idx="3"/><a:endCxn id="${cards[1]}" idx="1"/></p:cNvCxnSpPr>`));
    assert.match(xml, /descr="connector"/);
    assert.match(xml, /<a:tailEnd type="triangle" w="med" len="med"\/>/);
  });

  it('writes one corner and a step as bent connectors', async () => {
    const corner = connector([300, 150], [700, 150], [700, 400]);
    assert.deepEqual(corner.element.run, { kind: 'corner' });
    const step = connector([300, 150], [400, 150], [400, 450], [700, 450]);
    assert.deepEqual(step.element.run, { kind: 'step', at: 0.25 });
    const elements = [card(100, 100), card(600, 400), corner.element, card(700, 400, 'ellipse'), step.element];
    attachConnectors(elements, new Map([[corner.element, corner.route], [step.element, step.route]]));
    assert.deepEqual([corner.element.start, corner.element.end], [{ element: 0, site: 3 }, { element: 1, site: 0 }]);
    // An ellipse has twice as many sites: its left one is the third.
    assert.deepEqual(step.element.end, { element: 3, site: 2 });
    const xml = await slideXml(...elements);
    assert.match(xml, /<a:prstGeom prst="bentConnector2"><a:avLst\/>/);
    assert.match(xml, /<a:prstGeom prst="bentConnector3"><a:avLst><a:gd name="adj1" fmla="val 25000"\/>/);
  });

  it('turns and mirrors a route that sets off another way', () => {
    assert.deepEqual(connectorFrame([[600, 300], [200, 100]]), { box: { x: 200, y: 100, w: 400, h: 200, rot: undefined }, flipH: true, flipV: true, run: { kind: 'straight' } });
    // Down 200, then right 400: the frame lies on its side around the same middle.
    assert.deepEqual(connectorFrame([[100, 100], [100, 300], [500, 300]]), { box: { x: 200, y: 0, w: 200, h: 400, rot: 90 }, flipH: undefined, flipV: true, run: { kind: 'corner' } });
    assert.equal(connectorFrame([[0, 0], [10, 0], [10, 10], [20, 10], [20, 20]]), null);
  });

  it('attaches only at the middle of a side, leaving the shape outward', () => {
    const ends = (from: [number, number], to: [number, number], shape = card(100, 100)): ConnectorElement => {
      const { element, route } = connector(from, to);
      attachConnectors([shape, element], new Map([[element, route]]));
      return element;
    };
    assert.deepEqual(ends([305, 151], [600, 150]).start, { element: 0, site: 3 });
    assert.equal(ends([300, 110], [600, 110]).start, undefined);
    assert.equal(ends([310, 150], [600, 150]).start, undefined);
    assert.equal(ends([300, 150], [150, 150]).start, undefined);
    assert.equal(ends([300, 150], [600, 150], { ...card(100, 100), box: { x: 100, y: 100, w: 200, h: 100, rot: 10 } }).start, undefined);
  });

  it('gives arrowheads the nearest of the three sizes', async () => {
    assert.equal(arrowSize(undefined, 4), undefined);
    assert.deepEqual(arrowSize({ width: 2, length: 3 }, 6), { width: 'sm', length: 'med' });
    assert.deepEqual(arrowSize({ width: 5, length: 5 }, 6), { width: 'lg', length: 'lg' });
    // On a thin line office heads stop shrinking, so the same number is a smaller step.
    assert.deepEqual(arrowSize({ width: 5, length: 5 }, 2), { width: 'sm', length: 'sm' });
    const { element } = connector([0, 0], [100, 0]);
    element.line.headSize = { width: 'lg', length: 'sm' };
    assert.match(await slideXml(element), /<a:tailEnd type="triangle" w="lg" len="sm"\/>/);
  });
});

describe('lines and outlines', () => {
  it('ends measured dashes flat and leaves the other lines round', async () => {
    assert.equal(shaftCap([3, 2]), 'butt');
    assert.equal(shaftCap(undefined), 'round');
    assert.equal(shaftCap([]), 'round');
    const line = { width: 4, color: INK };
    const rule = (over: object): ShapeElement => ({ type: 'shape', name: 'Line', box: { x: 0, y: 0, w: 100, h: 0 }, geometry: { path: [[0, 0], [100, 0]], closed: false }, fill: { type: 'none' }, line: { ...line, ...over } });
    const measured = await slideXml(rule(lineDash('solid', [3, 2, 1])));
    assert.match(measured, /<a:ln w="25400" cap="flat">.*<a:custDash><a:ds d="300000" sp="200000"\/><a:ds d="100000" sp="300000"\/><a:ds d="200000" sp="100000"\/><\/a:custDash><a:round\/>/);
    assert.match(await slideXml(rule(lineDash('dashed', undefined))), /cap="flat">.*<a:prstDash val="sysDash"\/><a:round\/>/);
    assert.match(await slideXml(rule(lineDash('solid', undefined))), /cap="rnd">/);
  });

  it('writes a diamond as one and a free outline with its curves', async () => {
    assert.match(await slideXml(card(0, 0, 'diamond')), /<a:prstGeom prst="diamond">/);
    const xml = await slideXml({
      ...card(0, 0),
      geometry: { steps: [['M', 0, 0], ['L', 200, 0], ['C', 200, 50, 100, 100, 0, 100], ['Z']], filled: true },
    });
    assert.match(xml, /<a:path w="1270000" h="635000"><a:moveTo><a:pt x="0" y="0"\/><\/a:moveTo><a:lnTo><a:pt x="1270000" y="0"\/><\/a:lnTo><a:cubicBezTo><a:pt x="1270000" y="317500"\/><a:pt x="635000" y="635000"\/><a:pt x="0" y="635000"\/><\/a:cubicBezTo><a:close\/>/);
  });

  it('keeps the shapes of one drawing in a group with its words', async () => {
    const box = { x: 0, y: 0, w: 400, h: 100 };
    const xml = await slideXml({ type: 'group', name: 'Icon', box, shapes: [card(0, 0), card(200, 0)], description: 'Two cards' }, card(600, 0));
    assert.match(xml, /<p:grpSp><p:nvGrpSpPr><p:cNvPr id="\d+" name="Icon" descr="Two cards"\/>/);
    const ids = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((found) => found[1]);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('places what is in a group in whole points, where it was', async () => {
    const line = { width: 2, color: INK };
    const dash: ShapeElement = { type: 'shape', name: 'Icon', box: { x: 101, y: 53, w: 40, h: 0 }, geometry: { steps: [['M', 0, 0], ['L', 40, 0]], filled: false }, fill: { type: 'none' }, line };
    const xml = await slideXml({ type: 'group', name: 'Icon', box: { x: 101, y: 51, w: 60, h: 60 }, shapes: [dash, dash] });
    assert.match(xml, /<p:grpSpPr><a:xfrm><a:off x="635000" y="317500"\/><a:ext cx="393700" cy="393700"\/><a:chOff x="50" y="25"\/><a:chExt cx="31" cy="31"\/><\/a:xfrm>/);
    assert.match(xml, /<a:xfrm><a:off x="50" y="26"\/><a:ext cx="21" cy="1"\/><\/a:xfrm><a:custGeom>.*?<a:path w="266700" h="12700" fill="none"><a:moveTo><a:pt x="6350" y="6350"\/><\/a:moveTo><a:lnTo><a:pt x="260350" y="6350"\/>/);
  });
});

describe('shapes drawn as pictures', () => {
  it('leaves room for the outline and for half the stroke', () => {
    // An outline that reaches 120% of a 300 px wide box, under a 24 px stroke.
    assert.equal(shapeOutset({ outline: 'M0 0L120 50L0 100Z' }, 24, 300, 100), 12 + 60);
    assert.equal(shapeOutset({ outline: 'M-10 0L100 50L0 100Z' }, 0, 300, 100), 30);
    assert.equal(shapeOutset({ lines: ['M0 0L50 130'] }, 2, 300, 100), 31);
    assert.equal(shapeOutset({}, 3, 300, 100), 2);
  });

  it('leaves room for a connector whose ends and heads pass its box', () => {
    assert.equal(connectorOutset([[-10, 0], [100, 0]], [], undefined, 4, 100, 0), 12);
    assert.ok(connectorOutset([[0, 0], [100, 0]], [{ tip: [100, 0], dir: [1, 0], kind: 'filled' }], { width: 8, length: 8 }, 4, 100, 0) >= 34);
  });

  it('draws at twice the size up to 2048 px', () => {
    assert.equal(pictureScale(500, 300), 2);
    assert.equal(pictureScale(1920, 300), 2048 / 1920);
    assert.equal(pictureScale(1024, 1024), 2);
  });
});

it('numbers and indents the lists of speaker notes', async () => {
  const zip = await unpack({ notes: '3. a\n4. b\n  - c' });
  const xml = await partText(zip, 'ppt/notesSlides/notesSlide1.xml');
  const paragraphs = [...xml.matchAll(/<a:p>.*?<\/a:p>/g)].map((found) => found[0]);
  assert.match(paragraphs[0]!, /<a:buAutoNum type="arabicPeriod" startAt="3"\/>/);
  assert.match(paragraphs[2]!, /<a:pPr[^>]*marL="457200"[^>]*lvl="1"|<a:pPr[^>]*lvl="1"[^>]*marL="457200"/);
  assert.match(paragraphs[2]!, /<a:buChar/);
});

it('keeps a drawing beside its bitmap and a video under its cover', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const box = { x: 0, y: 0, w: 320, h: 180 };
  const zip = await unpack(
    { elements: [{ type: 'picture', name: 'Chart', box, media: 'p', vector: 'v' }, { type: 'picture', name: 'Clip', box, media: 'p', video: 'm' }] },
    [{ key: 'p', data: bytes, type: 'png' }, { key: 'v', data: bytes, type: 'svg' }, { key: 'm', data: bytes, type: 'mp4' }],
  );
  const files = zip.list('ppt/media/').map((path) => path.split('.').pop()).sort();
  assert.deepEqual(files, ['mp4', 'png', 'svg']);
  const types = await partText(zip, '[Content_Types].xml');
  assert.match(types, /Extension="svg" ContentType="image\/svg\+xml"/);
  assert.match(types, /Extension="mp4" ContentType="video\/mp4"/);
  const xml = await partText(zip, 'ppt/slides/slide1.xml');
  assert.match(xml, /<asvg:svgBlip [^>]*r:embed="rId\d+"/);
  assert.match(xml, /<a:hlinkClick r:id="" action="ppaction:\/\/media"\/>/);
  assert.match(xml, /<a:videoFile r:link="rId\d+"\/>/);
  assert.match(xml, /<p:video>/);
  const rels = await partText(zip, 'ppt/slides/_rels/slide1.xml.rels');
  assert.match(rels, /relationships\/video" Target="\.\.\/media\/[^"]+\.mp4"/);
  assert.match(rels, /2007\/relationships\/media" Target="\.\.\/media\/[^"]+\.mp4"/);
});
