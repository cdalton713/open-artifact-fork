import assert from 'node:assert/strict';
import { test } from 'node:test';
import { surfaceAt } from '../src/app/embedded.ts';

test('a doc is a page of its own unless its address says another artifact shows it', () => {
  assert.equal(surfaceAt(false, '?open_artifacts_card=read'), 'page');
  assert.equal(surfaceAt(true, ''), 'page', 'the Shell frames the page too');
  assert.equal(surfaceAt(true, '?open_artifacts_card=maybe&open_artifacts_embed=yes'), 'page');
});

test('a card is to read or to edit', () => {
  assert.equal(surfaceAt(true, '?open_artifacts_card=read'), 'read');
  assert.equal(surfaceAt(true, '?open_artifacts_embed=1&open_artifacts_card=read'), 'read');
  assert.equal(surfaceAt(true, '?open_artifacts_card=edit'), 'edit');
  assert.equal(surfaceAt(true, '?open_artifacts_embed=1'), 'edit');
});
