import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CameraFloor, stageGround } from '../src/runtime/drawings/perspective.ts';
import { PlacementTrack } from '../src/runtime/drawings/floor.ts';
import { room } from '../src/runtime/drawings/interior.ts';
import { depth, light } from '../src/runtime/drawings/illumination.ts';
import { air } from '../src/runtime/drawings/atmosphere.ts';
import { commands, outline, warp } from '../src/runtime/drawings/profile.ts';
import { colorsFor, inStyle, markPlanner, preset } from '../src/runtime/drawings/finishes.ts';
import { drawingTools } from '../src/runtime/drawings/index.ts';
import { follow } from '../src/runtime/drawings/streamer.ts';

const close = (n: number, expected: number) => assert.ok(Math.abs(n - expected) < 1e-7, n + ' differs from ' + expected);

test('a camera floor uses the film width and can clip one end of a line without mutating the supplied points', () => {
  const g = stageGround({ view: { lens: 36, y: 1 } }, 800, 450);
  assert.ok(g instanceof CameraFloor);
  assert.deepEqual(g.p(0, 1, 2), [400, 225]);
  assert.deepEqual(g.p(1, 0, 4), [600, 425]);
  assert.equal(g.ppmAt(-2, 5), 160);
  assert.equal(g.at(0, 0.1), null);
  const edge = [0, 1, -0.5];
  assert.equal(g.line(edge, [1, 1, 1]), 'M2000.0 225.0L1200.0 225.0');
  assert.deepEqual(edge, [0, 1, -0.5]);
  assert.equal(g.line(edge, [1, 1, 0]), '');
  assert.equal(g.ball(0, 0, -1, 0.5), '');
  assert.equal(
    g.path([
      [0, 2],
      [1, 2],
      [1, 4],
    ]),
    'M400.0 625.0L800.0 625.0L600.0 425.0Z',
  );
  assert.equal(g.ledge(3, 1, 2).x0, g.metre);
  assert.equal(g.ledge(3, 1, 2).h, g.metre * 2);
  const flat = stageGround({ y: 101, metre: 74 });
  assert.doesNotThrow(() => light().on(flat).set({ az: 0 }));
  assert.doesNotThrow(() => depth().on(flat).set({ half: 1 }));
  assert.deepEqual(flat.place(80, 9, 10), { x: 80, y: 100, s: 1, roll: 0, ppm: 74 });
});

test('changing projection and looking backwards uses the settings for that frame only', () => {
  const g = new CameraFloor((t) => (t < 2 ? { lens: 36, z: -2, y: 1 } : { ortho: 8, roll: 90, pitch: -90, y: 4 }), 800, 450);
  const initial = g.get();
  g.get().lens = 72;
  g.look(2);
  close(g.ppmAt(0, 0), 100);
  close(g.fwd()[1], -1);
  assert.ok(g.p(0, 0, -11));
  assert.equal(g.sees([0, 1, 0], [0, 0, 0]), true);
  assert.deepEqual(g.look(0).numbers(), initial);
  assert.deepEqual(g.at(0, 0, 1), { x: 400, y: 225, ppm: 400, s: 400 / g.metre, roll: 0 });
  assert.equal(g.floor(), 'M-2000.0 225.0L2800.0 225.0L2800.0 3425.0L-2000.0 3425.0Z');
});

test('projected props retain lateral speed during a rebound and settle consistently across seeks', () => {
  const floor = new CameraFloor({ z: -4 }, 640, 360);
  const start = { x: 0, z: 0, height: 0 };
  const track = new PlacementTrack({ floor, start });
  track.add('throw', { from: 0, to: 1, x: floor.metre, bounce: 0.3, spin: 1 });
  const landing = track.at(1, 110);
  close(landing.x, floor.metre);
  close(landing.impact, 5 / 7);
  const hop = track.at(1.15, 110);
  close(hop.x, 1.045 * floor.metre);
  assert.ok(hop.height > 0 && hop.impact < landing.impact);
  const settled = track.at(3, 110);
  assert.equal(settled.height, 0);
  assert.ok(settled.x > hop.x);
  assert.deepEqual(track.at(1.15, 110), hop);
  assert.equal(track.at(0, 110).x, 0);
});

test('box visibility, distance order, a swept cast shadow and round marks', () => {
  const g = new CameraFloor({ y: 4, z: -4 }, 1280, 720);
  const box = { x: -2, z: 2, w: 1, d: 1, h: 1 };
  const panels = g.box(box);
  assert.equal(panels.length, 3);
  assert.ok(panels.every(({ d }) => /^M.*Z$/.test(d)));
  assert.ok(panels.every(({ far }, i) => !i || panels[i - 1].far >= far));
  assert.deepEqual(
    panels.map((p) => p.n).sort(),
    [
      [0, 0, -1],
      [0, 1, 0],
      [1, 0, 0],
    ].sort(),
  );
  assert.equal(g.shadow(box, -0.5, 0.6).split('L').length, 6);
  assert.equal(g.shadow(box, 0, 0).split('L').length, 4);
  assert.equal(g.spot(1, 0, 0.5, { long: 2, dir: 45 }).split('L').length, 20);
  assert.ok(g.ball(0.5, 1, 1, 0.1).includes('a'));
});

test('light follows the sun and hands over to a nearby lamp below the horizon', () => {
  const g = new CameraFloor({ z: -5 }, 1000, 650);
  const sun = light({ az: 90, el: 45, color: '#fff', ambient: '#000', amb: 0 }).on(g);
  close(sun.cast()[0], -1);
  assert.equal(sun.lit('#ccc', [0, 1, 0]), '#909090');
  assert.equal(sun.lit('#ccc', [0, 1, 0], [0, 0, 0], true), '#000000');
  assert.equal(sun.set({ el: -4 }).strength(), 0);
  const bulb = { x: 0, z: 0, y: 2, color: '#ff9000', power: 0.8, reach: 2 };
  sun.set({ lamps: [bulb] });
  assert.equal(sun.near(0, 1), bulb);
  assert.equal(sun.near(3, 5), null);
  assert.equal(sun.across(g, 0, 1, 1).warm, bulb.color);
  assert.ok(sun.bodyShadow(g, 1, 2, 1, 0.3).strength > 0);
  assert.ok(sun.lit('#fff', [0, 1, 0], [0, 0, 0]) !== '#000000');
});

test('depth has an adjustable half-distance and maximum', () => {
  const back = depth({ air: '#fff', half: 5, most: 0.8 });
  assert.equal(back.haze(-4), 0);
  assert.equal(back.tint('#000', 5), '#808080');
  assert.equal(back.haze(100), 0.8);
  assert.equal(back.set({ half: 0 }).haze(10), 0);
});

test('a room preserves other lamps on repeated attachment, including an independently lit window', () => {
  const g = new CameraFloor({ z: -1 }, 800, 450);
  const window = { wall: 'back' as const, at: [0, 2] as const, y: [1, 2] as const };
  const inside = { d: 5, windows: [window, { ...window, wall: 'right' as const, glow: 0.25, at: [2, 4] as const }] };
  const source = light({ sun: 0.5, lamps: [{ x: 0, y: 1, z: 2, power: 0.1 }] });
  room(inside).on(g, source);
  room(inside).on(g, source);
  assert.equal(source.get().lamps.length, 3);
  assert.deepEqual(
    source.get().lamps.map((p) => p.power),
    [0.1, 0.4, 0.2],
  );
  close(source.get().lamps[1].z, 3.4);
  source.set({ el: -4 });
  room(inside).on(g, source);
  assert.deepEqual(
    source.get().lamps.map((p) => p.power),
    [0.1, 0, 0.2],
  );
});

test('a gust integrates to half a rectangle and supports a reverse interval', () => {
  const a = air({ wind: [-2, 1], gusts: [{ at: 1, len: 2, power: 4 }], flutter: 0 });
  assert.equal(a.power(2), 5);
  assert.equal(a.power(0), 1);
  assert.deepEqual(a.wind(2), [-10, 5]);
  assert.deepEqual(a.drift(1, 3), [-12, 6]);
  assert.deepEqual(a.drift(3, 1), [12, -6]);
  const sample = a.set({ flutter: 0.24 }).drift(0.3, 2.6);
  const mid = a.drift(0.3, 1.9);
  close(mid[0] + a.drift(1.9, 2.6)[0], sample[0]);
});

test('a flag keeps segment length, and particle ids and birth times survive seeks', () => {
  const a = air({ seed: 123, wind: [-3, 4] });
  const flag = a.ribbon(0, 1, 2, 3, { long: 10, n: 11 });
  assert.equal(flag.length, 11);
  for (let i = 1; i < flag.length; i++) {
    const [x, y, z] = flag[i - 1];
    close(Math.hypot(flag[i][0] - x, flag[i][1] - y, flag[i][2] - z), 1);
  }
  const smoke = a.smoke(1, 2, 0.5, 1.7);
  const track = (t: number) => ({ x: t, z: 4 - t });
  const dust = a.dust(track, 0.2, 2, 0.6);
  assert.equal(dust.length % 2, 0);
  assert.ok(dust[0].vx! < 0 && dust[0].vz! > 0);
  assert.deepEqual(a.burst(0, 1, 0.3, 0.2), []);
  assert.equal(a.burst(0, 1, 0.3, 0.4, { n: 12 }).length, 12);
  a.smoke(-1, -1, 0, 20);
  assert.deepEqual(a.smoke(1, 2, 0.5, 1.7), smoke);
  assert.deepEqual(a.dust(track, 0.2, 2, 0.6), dust);
  assert.notDeepEqual(a.set({ seed: 124 }).smoke(1, 2, 0.5, 1.7), smoke);
});

test('a shape can use implicit or relative segments, smooth handles and rigid attachments', () => {
  const path = 'm1 2 1 0v2h3q1 2 3 4t3 4z';
  assert.deepEqual(commands(path), [['M', 1, 2], ['L', 2, 2], ['L', 2, 4], ['L', 5, 4], ['Q', 6, 6, 8, 8], ['Q', 10, 10, 11, 12], ['Z']]);
  const shape = warp({ long: [2, 2], tall: [1.5, 1.5] }, { kind: 'bridge' }, 114);
  assert.ok(shape);
  assert.deepEqual(shape.pt([1, -1]), [2, -1.5]);
  assert.equal(outline('M0 0h2v-1Z', shape, true, [1, -1], false, 0, 44).path, 'M1 -0.5L3 -0.5L3 -1.5Z');
  assert.equal(outline('M0 0h2v-1Z', shape, false, undefined, false, 0, 44).path, 'M0 0L4 0L4 -1.5Z');
  assert.deepEqual(commands('M2 2 L!'), []);
});

test('a custom builder shares material choices and the film seed; a palette can link two fills', () => {
  const tools = drawingTools('scene-greenhouse.js', 640, 480);
  let seen = -1;
  tools.add('planter', {
    make(options, kit) {
      seen = kit.seedOf(options);
      assert.equal(kit.inStyle(kit.lookOf('silhouette'), '#ff0000'), 'var(--ink, currentColor)');
      assert.equal(kit.vnoise(11)(0.3), kit.vnoise(11)(0.3));
      return { el: {} as SVGElement };
    },
  });
  const vase = tools({ kind: 'planter' });
  assert.equal(seen, tools.seed + 1009);
  assert.equal(typeof vase.on, 'function');
  const colors = colorsFor([['rim', 'base'], 'stripe'], ['#4499dd', '#edf63c'], 61, 'planter');
  assert.equal(colors.rim, colors.base);
  assert.notEqual(colors.rim, colors.stripe);
  assert.ok(inStyle(preset('fashion'), '#bce').startsWith('color-mix'));
  const plan = markPlanner(tools.frame);
  const brush = { grid: true, tile: 0.32, jit: 5, n: 34 };
  const marks = plan({}, brush, [0, 0, 200, 140], 12, 14, 80, 3);
  assert.ok(marks.join('').includes('Z'));
  assert.deepEqual(marks, plan({}, brush, [0, 0, 200, 140], 12, 14, 80, 3));
  assert.notDeepEqual(marks, plan({}, brush, [0, 0, 200, 140], 12, 24, 80, 3));
});

test('motion sampling restores the drawing after the scan, even on a failed sample', () => {
  let frame = 0,
    angle = 0;
  const matrix = { a: 1, e: 0, f: 0 };
  let samples = 0;
  const subject = {
    view_: 'side',
    version: () => samples,
    el: Object.assign({} as SVGGraphicsElement, { transform: { baseVal: { consolidate: () => ({ matrix }) } } }),
    sway_: undefined as { ear: number; tail: number[]; key: string } | undefined,
    reading_: 0,
    quiet_: 0,
    play(t: number) {
      if (this.reading_) {
        assert.equal(this.quiet_, 0);
        samples++;
      }
      frame = t;
      matrix.e = t * 50;
      matrix.f = 40 * Math.sin(t * 3);
      if (this.sway_) angle = this.sway_.ear;
      return this;
    },
  };
  const play = follow(subject, { to: 2 });
  assert.equal(follow(subject), play);
  play.play(0.6);
  const saved = angle;
  const firstScan = samples;
  assert.equal(firstScan, 241);
  subject.view_ = 'front';
  assert.notEqual(saved, 0);
  play.play(1.8);
  play.play(0.6);
  assert.equal(angle, saved);
  assert.equal(samples, firstScan);
  assert.equal(frame, 0.6);
  assert.equal(subject.reading_, 0);
  assert.equal(subject.quiet_, 0);
  assert.equal(subject.sway_, undefined);
  let first = true;
  const broken = follow({
    ...subject,
    play(t: number) {
      frame = t;
      if (first && t < 0) {
        first = false;
        throw Error('sampling');
      }
      return this;
    },
  });
  assert.throws(() => broken.play(0.8), /sampling/);
  assert.equal(frame, 0.8);
  assert.equal(broken.reading_, 0);
  assert.equal(broken.quiet_, 0);
  assert.doesNotThrow(() => broken.play(0.4));
});
