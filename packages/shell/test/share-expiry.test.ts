/** When a snapshot's link ends, as the Share panel words it (lib/share-expiry.ts): the menu, a custom time, the dates. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SHARE_EXPIRY_MAX } from '@openartifactsai/protocol';
import { translate } from '../src/lib/i18n.ts';
import type { Said } from '../src/lib/publish.ts';
import { EXPIRY_DRAFT, draftSeconds, durationWords, endsAtText, expiryPresets, timeText } from '../src/lib/share-expiry.ts';

const HOUR = 3600;
const DAY = 24 * HOUR;
const en = (said: Said): string => translate('en', said.key, said.vars);
const zh = (said: Said): string => translate('zh-CN', said.key, said.vars);

describe('when a link ends', () => {
  it('lists the common lengths of time the site takes', () => {
    assert.deepEqual(expiryPresets(), [HOUR, DAY, 7 * DAY, 30 * DAY]);
    assert.deepEqual(expiryPresets(7 * DAY), [HOUR, DAY, 7 * DAY]);
  });

  it('takes any whole number of hours or days within the limits, and nothing else', () => {
    assert.equal(draftSeconds(EXPIRY_DRAFT), 3 * DAY);
    assert.equal(draftSeconds({ amount: 36, unit: 'hours' }), 36 * HOUR);
    assert.equal(draftSeconds({ amount: 3650, unit: 'days' }), SHARE_EXPIRY_MAX);
    for (const amount of [null, 0, -1, 1.5, 3651]) assert.equal(draftSeconds({ amount, unit: 'days' }), null, String(amount));
    assert.equal(draftSeconds({ amount: 8, unit: 'days' }, 7 * DAY), null);
  });

  it('words a length of time and its end, in English and Chinese', () => {
    assert.deepEqual([HOUR, 36 * HOUR, DAY, 7 * DAY].map((s) => en(durationWords(s))), ['1 hour', '36 hours', '1 day', '7 days']);
    assert.deepEqual([HOUR, 36 * HOUR, DAY, 7 * DAY].map((s) => zh(durationWords(s))), ['1 小时', '36 小时', '1 天', '7 天']);
    const now = new Date(2027, 0, 6, 9, 30).getTime();
    assert.match(endsAtText(DAY, now, 'en'), /^Jan 7, 2027, 9:30\sAM$/);
    assert.match(endsAtText(DAY, now, 'zh-CN'), /^2027年1月7日 0?9:30$/);
    assert.equal(timeText('soon'), '');
  });
});
