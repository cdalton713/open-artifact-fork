import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitTopLevel } from '../src/capture-safe.ts';
import { localPosition, paintDependency, paintRoom, selectionMirror, sizePagePaint, svgSize } from '../src/page-paint.ts';
import { depthFlows, rotation } from '../src/print-faces.ts';
import { layoutStyles, mixedMark, portablePaint, widgetRule } from '../src/capture-style.ts';

function computed(values: Record<string, string>) {
  return Object.assign({ getPropertyValue: (name: string) => values[name] ?? '' } as CSSStyleDeclaration, values);
}

test('paint dependencies include line colors, zero widths and placement origins', () => {
  const rules = new Map(Object.entries({ transform: 'scaleX(-1)', color: 'red', 'text-decoration-color': 'black', 'column-rule-style': 'solid', 'outline-color': 'red' }));
  const keep = (property: string) => paintDependency(property, key => rules.get(key), new Map());
  assert.equal(keep('transform-origin'), true);
  assert.equal(keep('perspective-origin'), false);
  assert.equal(keep('text-decoration-color'), true);
  assert.equal(keep('column-rule-width'), true);
  assert.equal(keep('outline-color'), false);
  assert.deepEqual(localPosition(computed({ display: 'block', position: 'fixed', zIndex: 'auto' })), ['position:relative', 'z-index:0']);
});

test('preserves attribute and function commas and escaped separators', () => {
  const parts = ['a:is(.a, .b)', '[title="a,b"]::before', '[id=")"]', '.one\\,two'];
  assert.deepEqual(splitTopLevel(parts.join(', ')), parts);
});

test('column sizes and outlines are measured in CSS pixels, including zoom and borders', () => {
  const css = computed({ width: '110px', height: '60px', 'border-left-width': '4px', 'padding-right': '10px', zoom: '1.5', outlineStyle: 'solid', outlineWidth: '4px', outlineOffset: '-1px' });
  assert.deepEqual(svgSize(css, { width: 0, height: 0 }), { width: 186, height: 90 });
  assert.deepEqual(paintRoom({ localName: 'section' } as Element, 80, 90, () => css), { x: 3, y: 3 });
});

test('transparent strokes, definition shapes and unpainted overflow do not add room', () => {
  const viewport = computed({ overflowX: 'visible', overflowY: 'visible' });
  const ink = computed({ visibility: 'visible', strokeWidth: '8px', stroke: 'rgb(0, 0, 0)' });
  const shape = {
    ownerSVGElement: {} as Element,
    getBBox: () => ({ x: 0, y: 0, width: 25, height: 15 }),
    getCTM: () => ({ a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 }),
    getClientRects: () => [{}], closest: () => false,
  };
  const svg = Object.assign(shape.ownerSVGElement, { localName: 'svg', querySelectorAll: () => [shape] });
  const room = () => paintRoom(svg, 50, 45, item => item === svg ? viewport : ink);
  assert.deepEqual(room(), { x: 8, y: 12 });
  ink.strokeWidth = '200px';
  assert.deepEqual(room(), { x: 100, y: 100 });
  ink.stroke = 'rgba(4, 5, 6, 0)';
  assert.deepEqual(room(), { x: 0, y: 0 });
  ink.stroke = 'blue';
  shape.closest = () => true;
  assert.deepEqual(room(), { x: 0, y: 0 });
  shape.closest = () => false;
  viewport.overflowY = 'hidden';
  assert.deepEqual(room(), { x: 0, y: 0 });
});

test('mirror direction and the print angle use transformed coordinates', () => {
  const layer = Object.assign({} as Element, { getRootNode: () => ({}) });
  assert.deepEqual(selectionMirror(layer, () => computed({ scale: '-1 1' })), [-1, 1]);
  assert.deepEqual(selectionMirror(layer, () => computed({ rotate: '180deg' })), [-1, -1]);
  const group = Object.assign({} as Element, { parentElement: layer });
  assert.equal(selectionMirror(group, () => computed({ scale: '-1 1' })), undefined);
  assert.deepEqual(rotation('1 1 0 .5turn'), [1, 1, 0, 180]);
  assert.deepEqual(rotation('y 200grad'), [0, 1, 0, 180]);
});

test('a document background can be resized. A small card cannot', () => {
  const page = Object.assign({} as Document, { documentElement: { clientWidth: 350, clientHeight: 230 }, defaultView: { innerHeight: 220 } });
  const area = { x: 0, y: 50, width: 350, height: 160 };
  const sizes = new Map([['width', '348'], ['height', '219']]);
  const rect = { getAttribute: (key: string) => sizes.get(key), setAttribute: (key: string, value: string) => sizes.set(key, value) };
  const drawing = Object.assign({} as Element, { querySelector: (selector: string) => selector.startsWith('g') ? null : rect });
  sizePagePaint(drawing, page, area);
  assert.equal(sizes.get('height'), '219');
  sizes.set('width', '349');
  sizePagePaint(drawing, page, area);
  assert.equal(sizes.get('height'), '160');
  assert.equal(sizes.get('y'), '50');
});

test('grouping effects stop depth but contents passes it on without a box', () => {
  const tree = { transformStyle: 'preserve-3d', filter: 'none', opacity: '1', overflow: 'visible' };
  assert.ok(depthFlows(computed(tree)));
  for (const [key, value] of Object.entries({
    opacity: '0.99', overflow: 'auto', clipPath: 'inset(0px)', maskImage: 'linear-gradient(red, blue)',
    filter: 'grayscale(0)', isolation: 'isolate', mixBlendMode: 'darken', transformStyle: 'flat',
  })) {
    const css = { ...tree, [key]: value };
    assert.equal(depthFlows(computed(css)), false, key);
    assert.equal(depthFlows(computed({ ...css, display: 'contents' })), true, key);
  }
});

test('widget parts keep their host and orientation, without inactive or nonportable style rules', () => {
  const part = widgetRule('input:is(.mute, [title="a,b"])::-webkit-slider-thumb', 'height:1rem;');
  assert.equal(part?.host, 'input:is(.mute, [title="a,b"])');
  assert.equal(part?.suffix, '::-webkit-slider-thumb');
  assert.equal(widgetRule('main > ::-webkit-scrollbar-track:vertical', '')?.host, 'main > *');
  assert.equal(widgetRule('::-moz-progress-bar', '')?.host, '*');
  assert.equal(widgetRule('div::-webkit-scrollbar:window-inactive', ''), undefined);
  assert.equal(widgetRule('span::before', ''), undefined);
  assert.equal(portablePaint('background:var(--fill, #fff);'), true);
  assert.equal(portablePaint('mask:url("#cross")'), true);
  assert.equal(portablePaint('background-image:url(https://example.org/offline.png)'), false);
  assert.equal(portablePaint('content:"</style>"'), false);
});

test('mixed marks use the smaller edge, the accent and a separate disabled color', () => {
  const css = computed({ width: '16.25px', height: '30px', accentColor: 'rgb(10, 30, 50)' });
  assert.match(mixedMark(css, false), /width:16.25px;height:16.25px/);
  assert.match(mixedMark(css, false), /rgb\(10, 30, 50\)/);
  assert.match(mixedMark(css, true), /#d1d1d1/);
  css.accentColor = 'auto';
  assert.match(mixedMark(css, false), /#0075ff/);
});

test('a reserved gutter is part of the copied width exactly once', () => {
  const node = Object.assign({} as Element, { localName: 'div', ownerDocument: {}, offsetWidth: 120, clientWidth: 100, offsetHeight: 48, clientHeight: 48 });
  const box = computed({
    width: '90px', boxSizing: 'content-box', overflowY: 'scroll', paddingLeft: '5px', paddingRight: '5px',
    borderLeftWidth: '3px', borderRightWidth: '3px',
  });
  assert.ok(layoutStyles(node, box, null).includes('width:104px'));
  box.width = '104px';
  assert.ok(!layoutStyles(node, box, null).some(rule => rule.startsWith('width:')));
  box.boxSizing = 'border-box';
  assert.ok(!layoutStyles(node, box, null).some(rule => rule.startsWith('width:')));
});
