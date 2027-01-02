import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockCues } from '../src/motifs/blocks.ts';
import { stripCamera, stripLayout } from '../src/motifs/calendar.ts';
import { joinItems } from '../src/motifs/join.ts';
import { burstTimes, scatter } from '../src/motifs/particles.ts';
import { shutterPlan } from '../src/motifs/shutter.ts';

test('the calendar can travel backwards and seek without playing the intervening frames', () => {
  const strip = stripLayout(1920, 1080, { days: 4, start: '2027-01-30', from: 3, to: 0, zoom: 0.6 });
  const cam = stripCamera(strip, { t0: 1, zoomOut: 1, pan: 2, zoomIn: 1 });
  const mid = cam(3);
  assert.equal(mid.cx, (cam(0).cx + cam(6).cx) / 2);
  assert.equal(mid.z, 0.6);
  assert.ok(mid.v < 0);
  assert.deepEqual([0, 1, 2, 4, 5].map(t => cam(t).phase), [0, 1, 2, 3, 4]);
  assert.equal(cam(6).z, cam(0).z);
  assert.deepEqual(cam(3), mid);
});

test('a calendar rejects a date or content that cannot be put on the strip', () => {
  assert.throws(() => stripLayout(1920, 1080, { start: 'today' }), /start/);
  assert.throws(() => stripLayout(1920, 1080, { days: 4, screens: { 4: {} } }), /screens/);
  assert.throws(() => stripLayout(1920, 1080, { from: -1 }), /from/);
  assert.throws(() => stripLayout(1920, 1080, { days: 0 }), /days/);
});

test('a block can grow from one point to several targets in order', () => {
  const [first, second] = blockCues([
    { at: 4, from: '#photo', to: '#box' },
    { at: 1, grow: true, from: [10, 25], to: ['#a', '#b', '#c'], stagger: 0.5 },
  ]);
  assert.equal(first.count, 3);
  assert.deepEqual(first.sources, [[10, 25]]);
  assert.equal(first.move, 1);
  assert.equal(first.land, 1.4);
  assert.ok(Math.abs(first.end - 2.72) < 1e-8);
  assert.equal(second.move, 4.12);
  assert.equal(second.land, 4.62);
  assert.throws(() => blockCues([{ at: 1, to: '#a' }]), /from/);
});

test('the shutter reports the last sheet to finish and the mark to appear', () => {
  const plan = shutterPlan({ stagger: 0.25, pop: 0.5 }, [
    { part: { at: 1, dur: 1 } }, { close: { at: 4, dur: 1 } },
    { iris: { at: 3, dur: 0.5 } }, { logo: { at: 5 } },
  ]);
  assert.deepEqual(plan.timeline, { part: [1, 2.25], iris: [3, 3.75], close: [4, 5], logo: 5 });
  assert.deepEqual(plan.slides.map(slide => slide.kind), ['part', 'iris', 'close']);
  assert.equal(plan.end, 5.5);
  assert.throws(() => shutterPlan({}, [{ part: {} }]), /at/);
});

test('bursts keep their trajectories when revisiting a shot', () => {
  assert.deepEqual(burstTimes(3), [3]);
  assert.deepEqual(burstTimes([0, 2]), [0, 2]);
  assert.throws(() => burstTimes([3, NaN]), /seconds/);
  assert.throws(() => burstTimes([]), /time/);
  const fragments = scatter(1, 20);
  assert.equal(fragments.length, 20);
  assert.notDeepEqual(fragments, scatter(2, 20));
  assert.deepEqual(fragments, scatter(1, 20));
});

test('a wheel and calendar need enough stops to read as a sequence', () => {
  const items = ['North', 'East', 'South', 'West'];
  assert.deepEqual(joinItems('wheel', { items }), items);
  assert.deepEqual(joinItems('calendar', { items }), items);
  assert.deepEqual(joinItems('calendar', {}, true), []);
  assert.throws(() => joinItems('wheel', { items: items.slice(0, 2) }), /wheel/);
  assert.throws(() => joinItems('calendar', { items: items.slice(0, 3) }), /calendar/);
});
