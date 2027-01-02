import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_VIDEO_FLAGS, readVideoFlags } from '@openartifactsai/motion-core';
import { BAR_PX, BARS_IN_S, SWELL_S, barJitter, barsAt, swellAt } from '../src/presence/bars.ts';
import { settleCompile, type CompileProbe } from '../src/presence/gpu.ts';
import { parseColor } from '../src/presence/paint.ts';
import { MOST_AIMED, aimAfter, stageMayLand, type StageLandInputs } from '../src/presence/rules.ts';
import { GRAINS_SHADER, REVEAL_S, REVEAL_SHADER } from '../src/presence/shaders.ts';
import { AFTER_LANDING_S, LEAVE_S, dismiss, newSpot, spotGone, stayed, stepSpot, wish, type Spot } from '../src/presence/spots.ts';

/** Runs `spot` on from `from` to `to` seconds in frames of `dt`. */
function run(spot: Spot, from: number, to: number, dt = 1 / 60): Spot {
  let out = spot;
  for (let t = from + dt; t <= to + 1e-9; t += dt) out = stepSpot(out, t, dt);
  return out;
}

describe('presence: the switch', () => {
  it('is off unless asked for', () => {
    assert.equal(DEFAULT_VIDEO_FLAGS.presenceEffects, false);
    assert.equal(readVideoFlags({ presenceEffects: true }).presenceEffects, true);
  });
});

describe('presence: linking the GPU programs', () => {
  const probe = (steps: { finished: boolean[]; linked: boolean; lost?: boolean }): CompileProbe & { asked: number } => {
    const state = { asked: 0 };
    return Object.assign(state, {
      finished: () => steps.finished[Math.min(state.asked++, steps.finished.length - 1)] ?? true,
      linked: () => steps.linked,
      lost: () => steps.lost === true,
    });
  };
  const hooks = () => {
    const queue: (() => void)[] = [];
    const seen: string[] = [];
    return {
      queue,
      seen,
      hooks: { later: (next: () => void) => void queue.push(next), ready: () => void seen.push('ready'), failed: () => void seen.push('failed') },
      drain() {
        while (queue.length > 0) queue.shift()?.();
      },
    };
  };

  it('settles at once where programs link in the foreground', () => {
    const h = hooks();
    assert.equal(settleCompile(probe({ finished: [], linked: true }), false, h.hooks), 'ready');
    assert.equal(settleCompile(probe({ finished: [], linked: false }), false, h.hooks), 'failed');
    assert.deepEqual(h.seen, []);
    assert.equal(h.queue.length, 0);
  });

  it('asks again until the background link is done, then says how it went', () => {
    const h = hooks();
    const p = probe({ finished: [false, false, true], linked: true });
    assert.equal(settleCompile(p, true, h.hooks), 'linking');
    h.drain();
    assert.equal(p.asked, 3);
    assert.deepEqual(h.seen, ['ready']);
    const failing = hooks();
    settleCompile(probe({ finished: [true], linked: false }), true, failing.hooks);
    failing.drain();
    assert.deepEqual(failing.seen, ['failed']);
  });

  it('stops without a word when the context is lost while linking', () => {
    const h = hooks();
    settleCompile(probe({ finished: [false], linked: true, lost: true }), true, h.hooks);
    h.drain();
    assert.deepEqual(h.seen, []);
  });

  it('declares every value the canvas sets', () => {
    const declared = (source: string): Set<string> =>
      new Set([...source.matchAll(/uniform\s+\w+\s+([^;]+);/g)].flatMap((match) => (match[1] ?? '').split(',').map((name) => name.trim())));
    const reveal = declared(REVEAL_SHADER);
    for (const name of ['uAt', 'uRes', 'uSize', 'uEdge', 'uInk', 'uDark', 'uRadius', 'uTime', 'uLand', 'uOn', 'uLine', 'uLit', 'uCover', 'uAhead', 'uPlain', 'uFrom', 'uTo'])
      assert.ok(reveal.has(name), name);
    const grains = declared(GRAINS_SHADER);
    for (const name of ['uAt', 'uRes', 'uSize', 'uInk', 'uDark', 'uTime', 'uSeed']) assert.ok(grains.has(name), name);
  });
});

describe('presence: the light on a box', () => {
  it('eases the outline and glow in while the agent works on it, and out when it stops', () => {
    let spot = newSpot({ wanted: true, coming: false, lands: null });
    spot = run(spot, 0, 0.2);
    assert.ok(spot.line > 0.5 && spot.line < 0.6, `line ${spot.line}`);
    assert.ok(spot.lit > 0.45 && spot.lit < 0.55, `lit ${spot.lit}`);
    assert.equal(spot.litAt, 1 / 60);
    spot = run(spot, 0.2, 1);
    assert.equal(spot.line, 1);
    assert.equal(spot.lit, 1);
    spot = run(wish(spot, { wanted: false, coming: false, lands: null }), 1, 1.5);
    assert.equal(spot.line, 0);
    assert.ok(spotGone(spot, 1.5));
  });

  it('draws a box made next, once wanted, as a quieter outline with no glow', () => {
    const spot = run(newSpot({ wanted: false, coming: true, lands: null }), 0, 1);
    assert.equal(spot.ahead, 1);
    assert.equal(spot.lit, 0);
    assert.equal(spot.line, 0, 'nothing is wanted of it yet');
    const worked = run(wish(spot, { wanted: true, coming: true, lands: null }), 1, 2);
    assert.equal(worked.line, 1);
    assert.equal(worked.ahead, 1);
  });

  it('lights a landed box, plays the reveal, then leaves and fades', () => {
    let spot = newSpot({ wanted: false, coming: false, lands: 0 });
    assert.equal(spot.ends, REVEAL_S + AFTER_LANDING_S);
    spot = run(spot, 0, REVEAL_S);
    assert.equal(spot.lit, 1);
    spot = run(spot, REVEAL_S, REVEAL_S + 0.6);
    assert.ok(spot.lit < 1, 'the glow goes once the reveal has played');
    spot = run(spot, REVEAL_S + 0.6, spot.ends + 0.1);
    assert.notEqual(spot.left, null);
    assert.equal(stayed(spot, (spot.left ?? 0) + LEAVE_S), 0);
    spot = run(spot, spot.ends + 0.1, spot.ends + 1);
    assert.ok(spotGone(spot, spot.ends + 1));
  });

  it('starts the light again for a new landing on the same box', () => {
    let spot = run(newSpot({ wanted: false, coming: false, lands: 0 }), 0, 4);
    assert.notEqual(spot.left, null);
    spot = wish(spot, { wanted: false, coming: false, lands: 4 });
    assert.equal(spot.left, null);
    assert.equal(spot.ends, 4 + REVEAL_S + AFTER_LANDING_S);
  });

  it('leaves at once when the person acts on it', () => {
    const spot = dismiss(run(newSpot({ wanted: false, coming: false, lands: 0 }), 0, 0.5), 0.5);
    assert.equal(spot.left, 0.5);
    assert.ok(stayed(spot, 0.6) < 1);
    assert.equal(stayed(spot, 0.5 + LEAVE_S), 0);
    assert.ok(spotGone(run(spot, 0.5, 1.5), 1.5));
  });

  it('keeps a box the agent is still on lit past its landing, and ends only the reveal', () => {
    let spot = run(newSpot({ wanted: true, coming: false, lands: 0 }), 0, REVEAL_S + AFTER_LANDING_S + 1);
    assert.equal(spot.lands, null, 'the reveal is over');
    assert.equal(spot.line, 1);
    assert.equal(spot.lit, 1);
    spot = wish(spot, { wanted: true, coming: false, lands: 10 });
    spot = dismiss(run(spot, 10, 10.5), 10.5);
    spot = run(spot, 10.5, 11);
    assert.equal(spot.lands, null, 'pressing ends the reveal');
    assert.equal(spot.lit, 1, 'but not the light');
    assert.ok(!spotGone(spot, 11));
  });
});

describe('presence: the empty timeline', () => {
  it('fills the width with bars about a bar wide, and shows them over a moment', () => {
    const bars = barsAt(480, 0);
    assert.equal(bars.length, 480 / BAR_PX);
    assert.ok(bars.every((bar) => bar.alpha === 0));
    const later = barsAt(480, BARS_IN_S);
    assert.ok(later.every((bar) => bar.alpha >= 0.028 - 1e-9 && bar.alpha <= 0.158 + 1e-9));
    assert.deepEqual(barsAt(0, 1), []);
  });

  it('sweeps its swell left to right once a run, starting and ending past the edges', () => {
    const width = 600;
    const spread = width * 0.196;
    assert.ok(swellAt(0, width, spread) < 0);
    assert.ok(swellAt(0.999, width, spread) > width);
    for (let phase = 0.1; phase < 1; phase += 0.1) assert.ok(swellAt(phase, width, spread) > swellAt(phase - 0.1, width, spread));
    const heaviest = (time: number): number => barsAt(width, time).reduce((best, bar) => (bar.weight > best.weight ? bar : best)).x;
    assert.ok(heaviest(SWELL_S * 0.3) < heaviest(SWELL_S * 0.6));
  });

  it('places each bar the same way every time', () => {
    assert.equal(barJitter(5), barJitter(5));
    assert.ok(barJitter(1) >= 0 && barJitter(1) < 1);
  });
});

describe('presence: which changes show', () => {
  it('keeps the latest scenes the agent changed', () => {
    assert.deepEqual(aimAfter([], ['a']), ['a']);
    assert.deepEqual(aimAfter(['a', 'b'], ['a']), ['b', 'a']);
    assert.deepEqual(aimAfter(['a', 'b', 'c'], ['d']), ['b', 'c', 'd']);
    assert.equal(aimAfter([], ['a', 'b', 'c', 'd', 'e']).length, MOST_AIMED);
  });

  it('reveals a change on the stage only on a still picture of the scene on show that a still can hold', () => {
    const fine: StageLandInputs = { onShow: true, playing: false, ready: true, hidden: false, busyHands: false, lessMotion: false, gpu: true, moving: false };
    assert.equal(stageMayLand(fine), true);
    assert.equal(stageMayLand({ ...fine, onShow: false }), false);
    assert.equal(stageMayLand({ ...fine, playing: true }), false);
    assert.equal(stageMayLand({ ...fine, ready: false }), false);
    assert.equal(stageMayLand({ ...fine, hidden: true }), false);
    assert.equal(stageMayLand({ ...fine, busyHands: true }), false);
    assert.equal(stageMayLand({ ...fine, lessMotion: true }), false);
    assert.equal(stageMayLand({ ...fine, gpu: false }), false);
    assert.equal(stageMayLand({ ...fine, moving: true }), false);
  });

  it('reads the colours the page gives', () => {
    assert.deepEqual(parseColor('#257de0'), { rgb: [0x25 / 255, 0x7d / 255, 0xe0 / 255], alpha: 1 });
    assert.deepEqual(parseColor('#fff'), { rgb: [1, 1, 1], alpha: 1 });
    assert.deepEqual(parseColor('rgba(0, 0, 0, 0)'), { rgb: [0, 0, 0], alpha: 0 });
    assert.deepEqual(parseColor('rgb(255 0 0 / 50%)'), { rgb: [1, 0, 0], alpha: 0.5 });
    assert.equal(parseColor('transparent')?.alpha, 0);
    assert.equal(parseColor('color(srgb 1 0 0)'), null);
  });
});
