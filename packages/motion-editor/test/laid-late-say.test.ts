import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAnnouncer } from '@openartifactsai/editor-kit';
import { useCameUp } from '../src/engine/came-up.ts';
import { LATE_SAY_MS, SETTLE_SAY_MS, sayOnceShown } from '../src/laid/late-say.ts';

test('a laid change is said once the film with it comes up, or after a while if it never does', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = (): string => useAnnouncer.getState().message;
  useCameUp.setState({ revision: 3 });
  useAnnouncer.setState({ message: '', serial: 0 });

  sayOnceShown('Moved Shape');
  t.mock.timers.tick(1000);
  assert.equal(said(), '', 'not while the old film is on show');
  useCameUp.setState({ revision: 4 });
  t.mock.timers.tick(SETTLE_SAY_MS - 1);
  assert.equal(said(), '');
  t.mock.timers.tick(1);
  assert.equal(said(), 'Moved Shape');

  sayOnceShown('Deleted Shape');
  sayOnceShown('Renamed Shape');
  t.mock.timers.tick(LATE_SAY_MS);
  assert.equal(said(), 'Renamed Shape', 'the later line replaces the one waiting');
  assert.equal(useAnnouncer.getState().serial, 2);
});
