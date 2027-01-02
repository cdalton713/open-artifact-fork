import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ChromeSaved } from '@openartifactsai/protocol';
import { untilSaved } from '../src/shell/saved.ts';
import { useShell } from '../src/shell/store.ts';

const before = useShell.getState().report;
afterEach(() => useShell.setState({ report: before }));
const say = (saved: ChromeSaved, leaveLosesWork = false): void => useShell.setState({ report: { ...before, saved, leaveLosesWork } });

test('a switch waits until what was typed is saved, and is told when it is not', async () => {
  for (const saved of ['saved', 'readonly', 'reconnecting'] as const) {
    say(saved);
    assert.equal(await untilSaved(0), true, saved);
  }
  for (const saved of ['saving', 'waiting', 'unsaved'] as const) {
    say(saved);
    assert.equal(await untilSaved(5), false, saved);
  }
  say('saved', true);
  assert.equal(await untilSaved(5), false, 'the page says that leaving loses work');
  say('saving');
  const waits = untilSaved(5_000);
  setTimeout(() => say('saved'), 10);
  assert.equal(await waits, true);
});
