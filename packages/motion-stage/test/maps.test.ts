import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coastlines, onLand } from '../src/runtime/maps/coasts.ts';
import { mapFor, routePaths } from '../src/runtime/maps/index.ts';
import { flight, Projection } from '../src/runtime/maps/projection.ts';

test('a world fits the frame, with a separate central meridian and short spans opening regional maps', () => {
  const wide = new Projection(800, 400, {});
  assert.equal(wide.kind, 'earth');
  assert.equal(wide.project([10, 0]).x, 400);
  assert.equal(wide.project([-350, 0]).x, 400);
  assert.ok(wide.project([10, 60]).y < 200);
  assert.ok(wide.project([100, 60]).x < wide.project([100, 0]).x);
  assert.equal(new Projection(800, 400, { span: 120 }).kind, 'earth');
  const region = new Projection(800, 400, { center: [178, -16], span: 40 });
  assert.equal(region.kind, 'mercator');
  assert.equal(region.project([178, -16]).y, 200);
  assert.equal(region.project([178, -16]).x, 400);
  assert.equal(region.project([-172, -16]).x, 600);
  assert.deepEqual(region.project([0, 85]), region.project([0, 90]));
  assert.equal(region.spin(34), false);
});

test('a globe has a back face, and seeking an absolute angle restores the coast and the pins', () => {
  const view = new Projection(600, 400, { proj: 'globe', center: [36, 0], zoom: 0.75 });
  assert.equal(view.project([126, 0]).x, 438);
  assert.ok(view.project([-144, 0]).facing < 0);
  const first = coastlines(view);
  assert.ok(view.spin(180));
  assert.equal(view.project([-144, 0]).facing, 1);
  assert.equal(view.spin(540), false);
  assert.notEqual(coastlines(view).fill, first.fill);
  assert.ok(view.spin(0));
  assert.deepEqual(coastlines(view), first);
  assert.equal(view.spin(NaN), false);
});

test('land includes both sides of the date line, but leaves the Caspian and open ocean clear', () => {
  for (const turns of [-5, 0, 1, 4]) {
    const east = turns * 360;
    assert.equal(onLand([east + 179.6, 67]), true);
    assert.equal(onLand([east - 179.6, 67]), true);
    assert.equal(onLand([east + 51, 42]), false);
    assert.equal(onLand([east - 140, 0]), false);
    assert.equal(onLand([east + 2.35, 48.85]), true);
    assert.equal(onLand([east, -85]), true);
  }
});

test('coasts close at the limb without drawing that edge as a shoreline', () => {
  for (const latitude of [-90, -45, 0, 45, 90]) {
    const view = new Projection(300, 200, { proj: 'globe', center: [70, latitude] });
    const { fill, stroke } = coastlines(view);
    assert.match(fill, /A/);
    assert.doesNotMatch(stroke, /A/);
    assert.doesNotMatch(fill + stroke, /NaN|Infinity/);
  }
});

test('great circles bow poleward and split at the edge of a world but not in the middle of a Pacific map', () => {
  const trip = flight([[165, 30], [-165, 30]]);
  assert.ok(trip[Math.floor(trip.length / 2)]![1] > 30);
  const world = new Projection(1200, 600, { center: [0, 0] });
  const across = routePaths(world, trip, 0);
  assert.equal(across.length, 2);
  const regional = new Projection(1200, 600, { center: [180, 30], span: 100 });
  assert.equal(routePaths(regional, trip, 0).length, 1);
  assert.notDeepEqual(routePaths(regional, trip, 0.8), routePaths(regional, trip, 0));
  const globe = new Projection(1200, 600, { center: [0, 0], proj: 'globe' });
  assert.equal(routePaths(globe, trip, 0).length, 0);
  globe.spin(180);
  assert.equal(routePaths(globe, trip, 0).length, 1);
});

test('coincident and antipodal stops have finite locations and no jumps across a flat map', () => {
  const points = flight([[10, 0], [10, 0], [-170, 0], [10, 0]]);
  assert.ok(points.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat)));
  assert.deepEqual(points[0], points.at(-1));
  const world = new Projection(800, 400, { center: [40, 0] });
  const path = coastlines(world);
  assert.doesNotMatch(path.fill, /NaN|Infinity/);
  for (const segment of path.stroke.split('M').filter(Boolean)) {
    const vertices = segment.split('L').map(point => Number(point.split(' ')[0]));
    assert.ok(vertices.every((x, i) => i === 0 || Math.abs(x - vertices[i - 1]!) < 400));
  }
});

test('a map factory stays with its scene and rejects an invalid frame before drawing', () => {
  const view = { W: 1000, H: 500 };
  assert.equal(mapFor(view), mapFor(view));
  assert.notEqual(mapFor(view), mapFor({ W: 1000, H: 500 }));
  assert.throws(() => new Projection(400, 600, { center: [Infinity, 1] }), /longitude/);
  assert.throws(() => new Projection(400, 600, { zoom: -1, proj: 'globe' }), /zoom/);
  assert.throws(() => new Projection(0, 600, {}), /dimensions/);
});
