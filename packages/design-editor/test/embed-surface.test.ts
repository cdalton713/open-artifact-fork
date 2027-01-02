import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cameraMoved, embedSurface } from '../src/lib/embed-surface.ts';

test('a canvas on its own page, or framed by a host, is the whole editor', () => {
  assert.equal(embedSurface(false, '', true), 'full');
  assert.equal(embedSurface(false, '?open_artifacts_card=read', true), 'full');
  assert.equal(embedSurface(true, '', true), 'full');
  assert.equal(embedSurface(true, '?open_artifacts_shell=http://127.0.0.1&open_artifacts_id=a', false), 'full');
  assert.equal(embedSurface(true, '?open_artifacts_embed=0', true), 'full');
});

test('in a card or a page artifact it is for reading unless it may be edited', () => {
  assert.equal(embedSurface(true, '?open_artifacts_card=read', true), 'view');
  assert.equal(embedSurface(true, '?open_artifacts_embed=1&open_artifacts_card=read', true), 'view');
  assert.equal(embedSurface(true, '?open_artifacts_card=edit', true), 'edit');
  assert.equal(embedSurface(true, '?open_artifacts_card=edit', false), 'view');
  assert.equal(embedSurface(true, '?open_artifacts_embed=1', true), 'edit');
  assert.equal(embedSurface(true, '?open_artifacts_embed=1', false), 'view');
});

test('rounding does not count as moving the camera', () => {
  const at = { x: 10, y: 20, zoom: 0.5 };
  assert.equal(cameraMoved(at, { x: 10.2, y: 19.8, zoom: 0.5001 }), false);
  assert.equal(cameraMoved(at, { x: 12, y: 20, zoom: 0.5 }), true);
  assert.equal(cameraMoved(at, { x: 10, y: 20, zoom: 0.55 }), true);
});
