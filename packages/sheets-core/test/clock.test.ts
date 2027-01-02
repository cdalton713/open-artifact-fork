/**
 * The clock the engine is told: a reading in the workbook's time zone, and that reading carried on by a page that heard
 * it some time ago.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clockReading, clockReadingLater } from '../src/agent/clock.ts';

const HOUR = 3_600_000;

describe('clockReading', () => {
  it('reads the offset of the zone at that moment', () => {
    assert.deepEqual(clockReading('America/New_York', new Date('2026-07-01T12:00:00Z')), { unixMilliseconds: Date.parse('2026-07-01T12:00:00Z'), utcOffsetInMinutes: -240, timeZone: 'America/New_York' });
    assert.equal(clockReading('America/New_York', new Date('2026-12-01T12:00:00Z')).utcOffsetInMinutes, -300);
    assert.equal(clockReading('Asia/Kathmandu', new Date('2026-12-01T12:00:00Z')).utcOffsetInMinutes, 345);
    assert.equal(clockReading('UTC', new Date('2026-12-01T12:00:00Z')).utcOffsetInMinutes, 0);
  });

  it("takes this computer's offset for no zone and for one it does not know", () => {
    const now = new Date('2026-12-01T12:00:00Z');
    assert.deepEqual(clockReading(null, now), { unixMilliseconds: now.getTime(), utcOffsetInMinutes: -now.getTimezoneOffset(), timeZone: null });
    assert.deepEqual(clockReading('Nowhere/Land', now), { unixMilliseconds: now.getTime(), utcOffsetInMinutes: -now.getTimezoneOffset(), timeZone: 'Nowhere/Land' });
  });
});

describe('clockReadingLater', () => {
  it('moves on by the time gone, in the same zone', () => {
    const told = clockReading('Asia/Shanghai', new Date('2026-12-17T15:30:00Z'));
    assert.deepEqual(clockReadingLater(told, HOUR + 0.4), { unixMilliseconds: Date.parse('2026-12-17T16:30:00Z'), utcOffsetInMinutes: 480, timeZone: 'Asia/Shanghai' });
    assert.deepEqual(clockReadingLater(told, -5), told);
  });

  it('takes the offset the zone changes to when daylight saving time starts or ends', () => {
    // New York leaves daylight saving time at 06:00 UTC on 2026-11-01 and enters it at 07:00 UTC on 2026-03-08.
    assert.equal(clockReadingLater(clockReading('America/New_York', new Date('2026-11-01T05:30:00Z')), HOUR).utcOffsetInMinutes, -300);
    assert.equal(clockReadingLater(clockReading('America/New_York', new Date('2026-03-08T06:30:00Z')), HOUR).utcOffsetInMinutes, -240);
  });

  it('keeps the offset it was told when this computer reads the zone otherwise, or does not know it', () => {
    const at = Date.parse('2026-11-01T05:30:00Z');
    const strange = -new Date(at).getTimezoneOffset() + 7;
    assert.equal(clockReadingLater({ unixMilliseconds: at, utcOffsetInMinutes: strange, timeZone: null }, HOUR).utcOffsetInMinutes, strange);
    assert.equal(clockReadingLater({ unixMilliseconds: at, utcOffsetInMinutes: -180, timeZone: 'America/New_York' }, HOUR).utcOffsetInMinutes, -180);
    assert.equal(clockReadingLater({ unixMilliseconds: at, utcOffsetInMinutes: 90, timeZone: 'Nowhere/Land' }, HOUR).utcOffsetInMinutes, 90);
  });
});
