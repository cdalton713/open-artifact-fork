/** Tests of what the timer says: the shared timer, or the timer on a board that is one person's. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeTimer } from '@openartifactsai/whiteboard-core';
import { timerActionWords, timerLeftWords, timerName, timerSetWords } from '../src/lib/timer-words.ts';

describe('timer words', () => {
  it('speak of the shared timer where others have the board', () => {
    assert.equal(timerName(false), 'Shared timer');
    assert.equal(timerActionWords('pause', 0, false), 'Shared timer paused');
    assert.equal(timerActionWords('reset', 0, false), 'Shared timer reset');
    assert.equal(timerActionWords('start', 30_000, false), 'Shared timer started, less than a minute');
    assert.equal(timerActionWords('start', 3 * 60_000, false), 'Shared timer started, 3 minutes');
    assert.equal(timerSetWords(5 * 60_000, false), 'Shared timer set to 5 minutes');
    assert.equal(timerLeftWords(4 * 60_000, false), 'Shared timer, 4 minutes left');
    assert.equal(describeTimer(0, true), 'Shared timer, time’s up');
  });

  it('speak of the timer on a board that is one person’s', () => {
    assert.equal(timerName(true), 'Timer');
    assert.equal(timerActionWords('pause', 0, true), 'Timer paused');
    assert.equal(timerActionWords('reset', 0, true), 'Timer reset');
    assert.equal(timerActionWords('start', 59_000, true), 'Timer started, less than a minute');
    assert.equal(timerActionWords('start', 60_000, true), 'Timer started, 1 minute');
    assert.equal(timerActionWords('start', 61_000, true), 'Timer started, 2 minutes');
    assert.equal(timerSetWords(10 * 60_000, true), 'Timer set to 10 minutes');
    assert.equal(timerLeftWords(90_000, true), 'Timer, 1 minute 30 seconds left');
    assert.equal(describeTimer(0, true, true), 'Timer, time’s up');
    assert.equal(describeTimer(30_000, false, true), 'Timer, less than a minute, paused');
    assert.equal(describeTimer(2 * 60_000, true, true), 'Timer, 2 minutes, running');
  });
});
