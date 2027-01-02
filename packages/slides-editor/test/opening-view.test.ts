import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { BREATH_MS, breathing, firstDimAfter } from '../src/lib/breathing.ts';
import { sayWhileOpening } from '../src/lib/opening-voice.ts';
import { fitScale, stageSide } from '../src/lib/stage-fit.ts';

it('a slow opening is said after 100 ms and again after 20 s', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said: string[] = [];
  sayWhileOpening((words) => said.push(words));
  t.mock.timers.tick(99);
  assert.deepEqual(said, []);
  t.mock.timers.tick(1);
  assert.deepEqual(said, ['Loading']);
  t.mock.timers.tick(19_899);
  assert.equal(said.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(said, ['Loading', 'Still loading this presentation.']);
});

it('once the deck shows, nothing more is said', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said: string[] = [];
  const stop = sayWhileOpening((words) => said.push(words));
  t.mock.timers.tick(5000);
  stop();
  t.mock.timers.tick(60_000);
  assert.deepEqual(said, ['Loading']);
});

it('a placeholder stays lit for its first two breaths, and the rows dim 90 ms apart', () => {
  assert.equal(firstDimAfter(), 4000);
  assert.deepEqual([0, 1, 2].map((row) => breathing(row).animationDelay), ['4000ms', '4090ms', '4180ms']);
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`\\.oa-breathe \\{\\s*animation: oa-breathe ${BREATH_MS / 1000}s ease-in-out infinite;`));
});

it('the slide fits what the cards, the toolbar and the sides leave', () => {
  const slide = { w: 1920, h: 1080 };
  assert.equal(fitScale({ w: 1008, h: 2000 }, slide, { top: 60, bottom: 84, side: stageSide(false) }), 0.5);
  assert.equal(fitScale({ w: 4000, h: 684 }, slide, { top: 60, bottom: 84, side: 24 }), 0.5);
  assert.equal(fitScale({ w: 10, h: 10 }, slide, { top: 60, bottom: 84, side: 24 }), 0.05);
  assert.ok(stageSide(true) >= stageSide(false));
});
