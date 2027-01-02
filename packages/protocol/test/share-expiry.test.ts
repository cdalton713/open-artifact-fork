/** How long a snapshot's link lasts: what a person may type, its limits, its words, and what a site says it takes. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SHARE_EXPIRY_MAX,
  SHARE_EXPIRY_MIN,
  SHARE_EXPIRY_PRESETS,
  parseShareExpiry,
  readSiteDiscovery,
  shareExpiryAmount,
  shareExpiryFits,
  shareExpirySeconds,
  shareExpiryWords,
  shareLapsed,
  siteCapsOf,
  withAccountCaps,
} from '../src/index.ts';

const HOUR = 3600;
const DAY = 86_400;

test('--expires: any whole number of hours or days, or never; anything else is not a time', () => {
  assert.equal(parseShareExpiry('never'), null);
  assert.equal(parseShareExpiry(' Never '), null);
  assert.equal(parseShareExpiry('1h'), HOUR);
  assert.equal(parseShareExpiry('36h'), 36 * HOUR);
  assert.equal(parseShareExpiry('7d'), 7 * DAY);
  assert.equal(parseShareExpiry('45D'), 45 * DAY);
  assert.equal(parseShareExpiry('10 d'), 10 * DAY);
  for (const text of ['', '7', 'd', '0h', '0d', '-1d', '1.5d', '7w', '30m', '7d12h', '2027-01-07', '9999999999d']) assert.equal(parseShareExpiry(text), undefined, text);
});

test('the limits: an hour at least, 3650 days at most, or what the site says', () => {
  assert.ok(shareExpiryFits(SHARE_EXPIRY_MIN));
  assert.ok(shareExpiryFits(SHARE_EXPIRY_MAX));
  assert.ok(!shareExpiryFits(SHARE_EXPIRY_MIN - 1));
  assert.ok(!shareExpiryFits(SHARE_EXPIRY_MAX + 1));
  assert.ok(!shareExpiryFits(3600.5));
  assert.ok(!shareExpiryFits(Number.NaN));
  assert.ok(!shareExpiryFits(8 * DAY, 7 * DAY));
  for (const seconds of SHARE_EXPIRY_PRESETS) assert.ok(shareExpiryFits(seconds));
});

test('amounts and words', () => {
  assert.equal(shareExpirySeconds(3, 'days'), 3 * DAY);
  assert.equal(shareExpirySeconds(3, 'hours'), 3 * HOUR);
  assert.equal(shareExpirySeconds(0, 'days'), null);
  assert.equal(shareExpirySeconds(1.5, 'days'), null);
  assert.deepEqual(shareExpiryAmount(36 * HOUR), { amount: 36, unit: 'hours' });
  assert.deepEqual(shareExpiryAmount(48 * HOUR), { amount: 2, unit: 'days' });
  assert.equal(shareExpiryWords(HOUR), '1 hour');
  assert.equal(shareExpiryWords(DAY), '1 day');
  assert.equal(shareExpiryWords(30 * DAY), '30 days');
});

test('a time is over at its second; no time, or one that cannot be read, never is', () => {
  const at = Date.parse('2027-01-07T09:30:00.000Z');
  assert.equal(shareLapsed('2027-01-07T09:30:00.000Z', at - 1), false);
  assert.equal(shareLapsed('2027-01-07T09:30:00.000Z', at), true);
  assert.equal(shareLapsed(undefined, at), false);
  assert.equal(shareLapsed(null, at), false);
  assert.equal(shareLapsed('soon', at), false);
});

test('what a site says it takes: snapshot.expires, in its discovery document and in the account’s capabilities', () => {
  const origin = 'https://team.example.com';
  const caps = (expires: unknown) => {
    const read = readSiteDiscovery({ open_artifacts: 1, site: { name: 'Team' }, snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], ...(expires === undefined ? {} : { expires }) } }, origin);
    assert.ok(!('problem' in read), JSON.stringify(read));
    return siteCapsOf(read.discovery);
  };
  assert.deepEqual(caps({ max: 7 * DAY }).snapshot?.expires, { max: 7 * DAY });
  assert.deepEqual(caps(true).snapshot?.expires, {});
  assert.deepEqual(caps({}).snapshot?.expires, {});
  assert.deepEqual(caps({ max: SHARE_EXPIRY_MAX * 2 }).snapshot?.expires, { max: SHARE_EXPIRY_MAX }, 'never more than this client sends');
  for (const other of [undefined, false, null, 'yes', { max: '7d' }, { max: 60 }, { max: 3600.5 }]) assert.equal(caps(other).snapshot?.expires, undefined, JSON.stringify(other));
  // The account's word replaces the site's: a plan without it, and one with a shorter limit.
  const site = caps({ max: 30 * DAY });
  assert.equal(withAccountCaps(site, { snapshot: { access: ['link'], roles: ['viewer'] } }, origin).snapshot?.expires, undefined);
  assert.deepEqual(withAccountCaps(site, { snapshot: { access: ['link'], roles: ['viewer'], expires: { max: DAY } } }, origin).snapshot?.expires, { max: DAY });
});
