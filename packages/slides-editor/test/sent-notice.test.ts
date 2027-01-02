import assert from 'node:assert/strict';
import { it } from 'node:test';
import { showSendOutcome, type Toasts } from '../src/lib/sent-notice.ts';

function recorder(): Toasts & { shown: { title: string; timeout?: number }[]; closed: string[] } {
  const shown: { title: string; timeout?: number }[] = [];
  const closed: string[] = [];
  return { shown, closed, add: (message) => `t${shown.push(message)}`, close: (id) => void closed.push(id) };
}

it('a request that got through is told for six seconds, whatever window is in front', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const toasts = recorder();
  showSendOutcome(toasts, { title: 'Sent' }, false);
  assert.deepEqual(toasts.shown, [{ title: 'Sent', timeout: 0 }]);
  t.mock.timers.tick(5999);
  assert.deepEqual(toasts.closed, []);
  t.mock.timers.tick(1);
  assert.deepEqual(toasts.closed, ['t1']);
});

it('one that failed is left to the toasts', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const toasts = recorder();
  showSendOutcome(toasts, { title: 'Could not reach the agent' }, true);
  t.mock.timers.tick(60_000);
  assert.deepEqual(toasts.shown, [{ title: 'Could not reach the agent' }]);
  assert.deepEqual(toasts.closed, []);
});
