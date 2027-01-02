import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportAtRisk, exportPending, lostNotice, ringPercent, spokenProgress } from '../src/export/session.ts';
import type { ExportStep, Progress } from '../src/export/store.ts';

function during(phase: Progress['phase']): ExportStep {
  return { kind: 'running', format: 'video', progress: { phase, done: 23, total: 40 } };
}

test('protect active encodes, but never say a handed-off save was interrupted', () => {
  assert.equal(exportAtRisk(during('audio'), false), true);
  assert.equal(exportPending(during('save')), true);
  assert.equal(exportAtRisk(during('save'), true), false);
  assert.equal(exportPending({ kind: 'options' }), false);
  const warning: ExportStep = { kind: 'warning', format: 'video', at: 3, approve() {} };
  assert.equal(exportAtRisk(warning, true), true);
  assert.equal(exportPending(warning), true);
});

test('a recent lost-file notice expires at four hours, ignores bad dates and is consumed exactly once', () => {
  let saved: string | null = null;
  const store = { getItem: () => saved, removeItem: () => { saved = null; } };
  for (const [time, expected] of [['4',true],['5',false],['broken',false],['-14399996',false],['-14399995',true],[null,false]] as const) {
    saved = time;
    assert.equal(lostNotice(store, 4), expected);
    assert.equal(lostNotice(store, 4), false);
  }
  assert.equal(lostNotice({ ...store, getItem() { throw Error('access denied'); } }, 0), false);
});

test('the toolbar reports whole percentages even before the first sample or during delivery', () => {
  assert.equal(ringPercent({ phase: null, done: 0, total: 0 }), 0);
  assert.equal(ringPercent({ phase: 'frames', done: 24, total: 41 }), 59);
  assert.equal(ringPercent({ phase: 'save', done: 0, total: 0 }), 100);
});

test('the export button speaks current progress on focus and only changes its name in new quarters', () => {
  assert.equal(spokenProgress(null, 13), 13);
  assert.equal(spokenProgress(13, 24), 13);
  assert.equal(spokenProgress(13, 25), 25);
  assert.equal(spokenProgress(25, 49), 25);
  assert.equal(spokenProgress(25, 53), 53);
  assert.equal(spokenProgress(53, 74), 53);
  assert.equal(spokenProgress(53, 75), 75);
  assert.equal(spokenProgress(75, 100), 100);
  assert.equal(spokenProgress(100, null), null);
});
