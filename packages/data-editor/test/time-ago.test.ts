import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setUiLanguage } from '@openartifactsai/ui/language';

it('never starts a past time with a sign, and has a word for this moment', async () => {
  setUiLanguage({ lang: 'fr-FR', messages: {} });
  const { formatTimeAgo } = await import('../src/data/status.ts');
  const now = 400 * 86_400_000;
  assert.equal(formatTimeAgo(now - 5 * 60_000, now).replace(/\s/g, ' '), 'il y a 5 min');
  for (const seconds of [90, 7_200, 200_000, 900_000, 9_000_000, 34_000_000]) assert.match(formatTimeAgo(now - seconds * 1000, now), /^il y a /);
  assert.equal(formatTimeAgo(now - 1000, now), 'maintenant');
});
