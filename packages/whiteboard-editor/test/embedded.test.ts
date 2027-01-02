/** Whether another artifact shows the board inside itself, by its address. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { embeddedAt, insideAnotherAt } from '../src/lib/embedded.ts';

it('counts as embedded with open_artifacts_embed=1 or in a card to read', () => {
  assert.equal(embeddedAt('?open_artifacts_embed=1'), true);
  assert.equal(embeddedAt('?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read'), true);
  assert.equal(embeddedAt('?toolbar=0&open_artifacts_card=read'), true);
  for (const search of ['', '?', '?open_artifacts_embed=0', '?open_artifacts_embed', '?open_artifacts_embed=true', '?open_artifacts_card=edit', '?embed=1']) assert.equal(embeddedAt(search), false, search);
});

it('is inside another artifact in a card that may be edited too', () => {
  for (const search of ['?open_artifacts_embed=1', '?toolbar=0&open_artifacts_card=read', '?ask=0&toolbar=0&open_artifacts_card=edit']) assert.equal(insideAnotherAt(search), true, search);
  for (const search of ['', '?open_artifacts_embed=0', '?open_artifacts_card=1', '?card=edit']) assert.equal(insideAnotherAt(search), false, search);
});
