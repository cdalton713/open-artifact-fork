import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nearestPorts, patchNodeStyle, removeNodes, serializeSlide, type ConnectorNode } from '@openartifactsai/slides-core';
import { edgePosition, linesLeftOver, reconcileConnections } from '../src/lib/connections.ts';
import { bendAt, bendHandle, connectorData, connectorGeometry, diamondHeadPath, dotHead, headWings, routeConnector, shaftPoints, type Point } from '../src/render/geometry.ts';
import { geometryXml } from '../src/services/export/ooxml.ts';

describe('connector geometry', () => {
  it('recovers the same bend after turning, translation, reflection or scaling', () => {
    const bend = { along: 0.38, across: -0.21 };
    for (let i = 0; i < 360; i++) {
      const a: Point = [200 - i / 3, 80 + i];
      const b: Point = [a[0] + 132 * Math.cos(i), a[1] + 132 * Math.sin(i)];
      assert.deepEqual(bendAt(a, b, bendHandle(a, b, bend)), bend);
    }
    assert.equal(bendAt([1, 1], [1, 1], [20, 20]), undefined);
    assert.equal(bendAt([0, 0], [90, 0], [20, 4], 4), undefined);
  });

  it('uses the control point for tangent heads, hit testing, stroke trimming and PowerPoint paths', () => {
    const path = routeConnector([0, 0], [400, 0], 'straight', 'filled', 'filled', { along: 0.5, across: 0.25 });
    assert.equal(connectorData(path), 'M0.00 0.00 Q200.00 200.00 400.00 0.00');
    assert.ok(path.heads.every((h) => h.dir[1] < 0));
    assert.notEqual(connectorData(path, 8), connectorData(path));
    assert.match(connectorData(path, 8), /Q/);
    const xml = geometryXml({ path: path.points, closed: false, quadratic: true }, { x: 0, y: 0, w: 400, h: 200 });
    assert.match(xml, /<a:quadBezTo><a:pt .*?\/><a:pt .*?\/><\/a:quadBezTo>/);
    assert.doesNotMatch(xml, /<a:lnTo>/);
    assert.deepEqual(nearestPorts([[0, 0], [20, 0]], [[20, 60], [25, 0]]), [[20, 0], [25, 0]]);
  });

  it('recognizes turning boxes and ignores the interior, outliers and invalid percentages', () => {
    const box = { x: 10, y: 10, w: 80, h: 40 };
    assert.deepEqual(edgePosition(box, 90, [50, 70]), [100, 50]);
    assert.deepEqual(edgePosition(box, 0, [9.5, 20]), [0, 25]);
    assert.equal(edgePosition(box, 0, [50, 20]), null);
    assert.equal(edgePosition(box, 0, [0, 20]), null);
    assert.equal(edgePosition(box, 0, [10, NaN]), null);
  });

  it('attaches a pre-existing end on movement then drops only the removed target', () => {
    const { slide } = compileSlide('<section id="s"><x-connector x1="150" y1="400" x2="800" y2="320" from="other"></x-connector><x-shape kind="rect" style="position:absolute;left:800px;top:300px;width:100px;height:80px"></x-shape></section>');
    const moved = reconcileConnections(slide, patchNodeStyle(slide, [1], { top: '420px' }));
    const edge = moved.children[0];
    assert.ok(edge?.kind === 'connector');
    assert.equal(edge.endTarget?.id, moved.children[1]?.id);
    assert.deepEqual(edge.endTarget?.position, [0, 25]);
    const deleted = reconcileConnections(moved, removeNodes(moved, [[1]]));
    assert.doesNotMatch(serializeSlide(deleted), / to=/);
    assert.match(serializeSlide(deleted), /from="other"/);
    assert.match(serializeSlide(moved), / to=/);
  });

  it('takes no box for one that has come to its place among others that went', () => {
    const box = (left: number): string => `<x-shape kind="rect" style="position:absolute;left:${left}px;top:300px;width:100px;height:80px"></x-shape>`;
    const { slide } = compileSlide(`<section id="s"><x-connector x1="300" y1="340" x2="400" y2="340"></x-connector>${box(200)}${box(400)}${box(600)}</section>`);
    const after = removeNodes(slide, [[2]]);
    assert.equal(reconcileConnections(slide, after), after);
  });

  it('leaves a line that starts off the slide where it is when the box it touches moves', () => {
    const moved = (x: number, target = '') => {
      const { slide } = compileSlide(`<section id="s"><x-connector x1="${x}" y1="400" x2="200" y2="340"${target}></x-connector><x-shape id="b" kind="rect" style="position:absolute;left:200px;top:300px;width:100px;height:80px"></x-shape></section>`, { id: 's' });
      const [line] = reconcileConnections(slide, patchNodeStyle(slide, [1], { left: '300px' })).children;
      assert.ok(line?.kind === 'connector');
      return { line, before: slide.children[0] };
    };
    const off = moved(-40);
    assert.equal(off.line, off.before);
    assert.equal(moved(40).line.endTarget?.id, 'b');
    assert.equal(moved(-40, ' to="b"').line.endTarget?.id, 'b');
  });

  describe('the lines that go with deleted elements', () => {
    const box = (id: string, left: number, more = 'background:#eee', inside = ''): string => `<div id="${id}" style="position:absolute;left:${left}px;top:300px;width:100px;height:80px;${more}">${inside}</div>`;
    const drawn = (from: number, to: number, more = ''): string => `<x-connector x1="${from}" y1="340" x2="${to}" y2="340"${more}></x-connector>`;
    const left = (html: string, ...paths: number[][]): string[] => linesLeftOver(compileSlide(`<section id="s">${html}</section>`, { id: 's' }).slide, paths).map((path) => path.join('.'));

    it('are those linked to one of them and those drawn from its edge', () => {
      const html = `${box('a', 100)}${box('b', 400)}${box('c', 700)}${drawn(200, 400)}${drawn(500, 700, ' from="b" to="c"')}${drawn(200, 700, ' from="a" to="c"')}${drawn(420, 460)}`;
      assert.deepEqual(left(html, [1]), ['3', '4']);
      assert.deepEqual(left(html, [0], [2]), ['3', '4', '5']);
      assert.deepEqual(left(html, [1], [3]), ['4']);
      assert.deepEqual(left(html, [3]), []);
    });

    it('stay when they are locked, lead to what is gone already, or reach another box at the same place', () => {
      assert.deepEqual(left(`${box('a', 100)}${drawn(200, 400, ' from="a" data-locked')}${drawn(200, 400, ' data-locked')}${drawn(200, 400, ' to="gone"')}`, [0]), ['3']);
      assert.deepEqual(left(`${box('a', 100)}${box('b', 200)}${drawn(200, 400)}`, [0]), []);
    });

    it('are not found at a box that paints nothing, and are found inside a group', () => {
      assert.deepEqual(left(`${box('a', 100, '', '<p>One</p>')}${drawn(200, 400)}`, [0]), []);
      const group = (more = ''): string => `<div data-group style="position:absolute;left:50px;top:20px;width:800px;height:500px;${more}">${box('a', 100)}${drawn(200, 400)}</div>`;
      assert.deepEqual(left(group(), [0, 0]), ['0.1']);
      assert.deepEqual(left(group('transform:rotate(30deg)'), [0, 0]), ['0.1']);
      const over = `${group()}<x-connector x1="250" y1="360" x2="900" y2="900"></x-connector>`;
      assert.deepEqual(left(over, [0, 0]), ['0.1', '1']);
      assert.deepEqual(left(over, [0]), ['1']);
    });
  });

  const line = (over: Partial<ConnectorNode>): ConnectorNode => ({ kind: 'connector', route: 'straight', headStart: 'none', headEnd: 'filled', style: { 'border-width': '4px' }, points: { x1: { value: 0, unit: 'px' }, y1: { value: 0, unit: 'px' }, x2: { value: 200, unit: 'px' }, y2: { value: 0, unit: 'px' } }, ...over }) as ConnectorNode;
  const rounded = (points: readonly Point[]): Point[] => points.map(([x, y]) => [Math.round(x * 100) / 100 + 0, Math.round(y * 100) / 100 + 0]);

  it('counts head-size in stroke widths, and draws a head of about four when it is absent', () => {
    for (const [size, wings, shaftEnd] of [
      [undefined, [[184, 8], [184, -8]], 192],
      [{ width: 4, length: 4 }, [[184, 8], [184, -8]], 194],
      [{ width: 0.5, length: 0.5 }, [[198, 1], [198, -1]], 198],
      [{ width: 6, length: 20 }, [[120, 12], [120, -12]], 184.67],
    ] as const) {
      const path = connectorGeometry(line({ headSize: size }), 1920, 1080);
      assert.deepEqual(rounded(headWings(path.heads[0]!, 4, size)), wings);
      assert.deepEqual(rounded(shaftPoints(path, 4, size)), [[0, 0], [shaftEnd, 0]]);
    }
    const head = connectorGeometry(line({ headEnd: 'dot' }), 1920, 1080).heads[0]!;
    assert.deepEqual(dotHead(head, 4, { width: 3, length: 5 }), { along: 10, across: 6, angle: 0 });
    assert.equal(diamondHeadPath(head, 4, { width: 2, length: 4 }), 'M208.00 0.00 L200.00 4.00 L192.00 0.00 L200.00 -4.00 Z');
  });

  it('keeps a turned line straight between aligned ends, and rounds a curved turn up to the arrowhead', () => {
    const turn = { first: 'h', at: 50 } as const;
    assert.deepEqual(connectorGeometry(line({ turn }), 1920, 1080).points, [[0, 0], [200, 0]]);
    const slanted = { x1: { value: 0, unit: 'px' }, y1: { value: 0, unit: 'px' }, x2: { value: 200, unit: 'px' }, y2: { value: 100, unit: 'px' } } as const;
    assert.deepEqual(connectorGeometry(line({ turn, points: slanted }), 1920, 1080).points, [[0, 0], [100, 0], [100, 100], [200, 100]]);
    const curve = connectorGeometry(line({ turn: { ...turn, curved: true }, points: slanted }), 1920, 1080).points;
    assert.deepEqual(rounded([curve[12]!]), [[100, 50]]);
    const toTip = (points: readonly Point[]): number => Math.hypot(200 - points.at(-2)![0], 100 - points.at(-2)![1]);
    assert.ok(toTip(curve) > 16);
    assert.ok(toTip(connectorGeometry(line({ turn: { ...turn, curved: true }, points: slanted, headSize: { width: 4, length: 12 } }), 1920, 1080).points) > 48);
  });
});
