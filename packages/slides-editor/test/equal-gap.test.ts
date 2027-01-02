import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Rect } from '@openartifactsai/slides-core';
import { evenPlace, peersOf, withEvenPlaces } from '../src/lib/equal-gap.ts';

const REACH = 6;
const at = (x: number, w: number, y = 100, h = 200): Rect => ({ x, y, w, h });
const gaps = (moved: Rect, peers: Rect[], reach = REACH): unknown => {
  const place = evenPlace(moved, peers, 'x', reach);
  return place && [place.shift, place.gaps.map((gap) => [gap.from, gap.to, gap.value])];
};

describe('even places on one axis', () => {
  it('halfway between two neighbours', () => {
    const peers = [at(0, 400), at(1520, 400)];
    assert.deepEqual(gaps(at(796, 320), peers), [4, [[400, 800, 400], [1120, 1520, 400]]]);
    assert.deepEqual(gaps(at(806, 320), peers), [-6, [[400, 800, 400], [1120, 1520, 400]]]);
    assert.equal(gaps(at(807, 320), peers), null);
  });

  it('as far on as the two before it, or the two after it, stand apart', () => {
    assert.deepEqual(gaps(at(503, 100), [at(0, 200), at(240, 220)]), [-3, [[200, 240, 40], [460, 500, 40]]]);
    assert.deepEqual(gaps(at(97, 100), [at(240, 100), at(380, 100)]), [3, [[200, 240, 40], [340, 380, 40]]]);
  });

  it('a box that begins between two neighbours takes their gap away', () => {
    assert.equal(gaps(at(503, 100), [at(0, 200), at(240, 220), { x: 210, y: 250, w: 10, h: 20 }]), null);
  });

  it('only boxes in the same line count, inside the smallest box around it', () => {
    const peers = [at(0, 400), at(1520, 400)];
    assert.equal(gaps(at(796, 320, 300), peers), null);
    assert.equal(gaps(at(796, 320), [...peers, at(600, 700)]), null);
    assert.notEqual(gaps(at(796, 320), [...peers, at(-100, 2200)]), null);
  });

  it('neighbours that touch leave no gap', () => {
    assert.equal(gaps(at(401, 100), [at(0, 400), at(500, 100)]), null);
  });

  it('halfway wins unless another place is clearly nearer', () => {
    const peers = [at(0, 100), at(140, 100), at(424, 100)];
    assert.equal((gaps(at(281, 100), peers) as [number])[0], 1);
    assert.equal((gaps(at(280, 100), peers) as [number])[0], 0);
  });

  it('runs through what the two boxes share', () => {
    const place = evenPlace(at(796, 320), [at(0, 400, 100, 100), at(1520, 400, 160, 400)], 'x', REACH);
    assert.deepEqual(place?.gaps.map((gap) => gap.at), [150, 230]);
  });
});

describe('with guide lines', () => {
  const peers = [at(0, 400), at(1520, 400)].map((box) => ({ ...box, inside: null }));
  const none = { dx: 0, dy: 0, lines: { x: [], y: [] } };
  const both = { x: true, y: true };

  it('the nearer one decides', () => {
    const snap = withEvenPlaces(at(796, 320), { ...none, dx: -2, lines: { x: [794], y: [] } }, peers, REACH, both);
    assert.deepEqual([snap.dx, snap.lines.x, snap.gaps.length], [-2, [794], 0]);
    const far = withEvenPlaces(at(796, 320), { ...none, dx: 5, lines: { x: [801], y: [] } }, peers, REACH, both);
    assert.deepEqual([far.dx, far.lines.x, far.gaps.length], [4, [], 2]);
  });

  it('both are drawn when both hold', () => {
    const snap = withEvenPlaces(at(796, 320), { ...none, dx: 4, lines: { x: [960], y: [] } }, peers, REACH, both);
    assert.deepEqual([snap.dx, snap.lines.x, snap.gaps.length], [4, [960], 2]);
  });

  it('the line is looked for where the other axis snapped to', () => {
    const moved = at(796, 320, 302);
    assert.equal(withEvenPlaces(moved, none, peers, REACH, both).gaps.length, 0);
    assert.equal(withEvenPlaces(moved, { ...none, dy: -4, lines: { x: [], y: [298] } }, peers, REACH, both).gaps.length, 2);
  });

  it('an axis held by Shift stays put', () => {
    const snap = withEvenPlaces(at(796, 320), { ...none, dx: 4, lines: { x: [960], y: [] } }, peers, REACH, { x: false, y: true });
    assert.deepEqual([snap.dx, snap.lines.x, snap.gaps.length], [0, [], 0]);
  });
});

it('what a painted box holds counts only for a box inside it', () => {
  const card = at(0, 500, 0, 500);
  const still = [{ ...card, inside: null }, { ...at(20, 100), inside: card }];
  assert.equal(peersOf(at(200, 100), still).length, 2);
  assert.equal(peersOf(at(450, 100), still).length, 1);
});
