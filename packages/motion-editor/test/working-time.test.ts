import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { advanceEstimate, stableMinutes, timeLeft, type WorkCount } from '../src/player/work-estimate.ts';
import { progressText, sceneNews } from '../src/player/work-report.ts';

const work = (toCome: number): WorkCount => ({ what: 'making', toCome, of: 6 });

test('time remaining resists small swings and excludes the wait for the first result', () => {
  assert.equal(stableMinutes(2, 88), 2);
  assert.equal(stableMinutes(2, 79), 1);
  assert.equal(stableMinutes(2, 180), 2);
  assert.equal(stableMinutes(2, 200), 3);
  const first = advanceEstimate(null, work(6), 0)!;
  assert.equal(progressText(first, 0)?.say, 'Making your video, usually 3 to 5 minutes');
  const timed = advanceEstimate(first, work(5), 110_000)!;
  assert.equal(timed.timed, 0);
  assert.equal(timed.spent, 0);
  const late = advanceEstimate(timed, work(5), 180_000)!;
  assert.equal(late.display, 'late');
  const caughtUp = advanceEstimate(late, work(4), 210_000)!;
  assert.equal(caughtUp.timed, 1);
  assert.equal(caughtUp.spent, 42);
  assert.equal(caughtUp.display, 3);
});

test('a return to the player needs a fresh timed scene after a five second grace period', () => {
  const first = advanceEstimate(null, work(6), 1_000);
  const hidden = advanceEstimate(first, work(6), 20_000, true);
  const back = advanceEstimate(hidden, work(6), 322_000);
  const early = advanceEstimate(back, work(4), 327_000)!;
  assert.equal(timeLeft(early, 327_000).kind, 'silent');
  const observed = advanceEstimate(early, work(3), 355_000)!;
  assert.equal(timeLeft(observed, 355_000).kind, 'left');
  assert.equal(observed.timed, 0);
  const closing = advanceEstimate(observed, { ...work(0), what: 'finalizing' }, 375_000)!;
  assert.equal(closing.closing, true);
  assert.equal(closing.work.what, 'making');
  assert.equal(progressText(closing, 375_000)?.lead, 'Finishing up');
});

test('scene progress follows identities when scenes move, ignoring an inserted local video', () => {
  const first = { id: 'dawn', state: 'final' } as const;
  const waiting = { id: 'noon', state: 'todo' } as const;
  const added = { id: 'video-q4d3fg', state: 'final' } as const;
  const rough = { ...waiting, state: 'rough' } as const;
  assert.equal(sceneNews([first, waiting], [added, waiting, first]), null);
  assert.equal(sceneNews([first, waiting], [rough, first]), '2 of 2 scenes ready');
  assert.equal(sceneNews([rough, first], [first, { ...rough, state: 'final' }]), '2 of 2 scenes finalized');
});
