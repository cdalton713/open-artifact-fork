import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delayedNotice, SAVE_NOTICE_DELAY_MS } from '../src/lib/delayed-notice.ts';

test('a notice waits, is not put off by repeats, and says what was reported last', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shown: string[] = [];
  const notice = delayedNotice<string>((value) => shown.push(value), SAVE_NOTICE_DELAY_MS);
  notice.report('first');
  t.mock.timers.tick(700);
  notice.report('second');
  assert.deepEqual(shown, []);
  t.mock.timers.tick(300);
  assert.deepEqual(shown, ['second']);
});

test('a notice taken back in time never shows, and the next one waits in full', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shown: string[] = [];
  const notice = delayedNotice<string>((value) => shown.push(value), SAVE_NOTICE_DELAY_MS);
  notice.report('gone');
  t.mock.timers.tick(900);
  notice.cancel();
  t.mock.timers.tick(5000);
  notice.report('again');
  t.mock.timers.tick(999);
  assert.deepEqual(shown, []);
  t.mock.timers.tick(1);
  assert.deepEqual(shown, ['again']);
});
