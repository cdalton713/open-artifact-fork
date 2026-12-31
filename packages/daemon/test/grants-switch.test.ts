/**
 * `grants.revoke` with `provider`: the AI models panel and the settings page change a tier's source without a dialog.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { GrantStore } from '../src/models/grants.ts';

test('a tier is recorded again with the new source; an artifact keeps its images', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  grants.allow('artifact', { artifactId: 'art_a', typeId: 'sheets' }, 'old', true);
  assert.equal(grants.revoke({ scope: 'artifact', artifactId: 'art_a', provider: 'new' }), true);
  const own = grants.read().artifacts?.art_a?.sample;
  assert.ok(own && 'provider' in own);
  assert.equal(own.provider, 'new');
  assert.equal(own.images, true);

  // A page allowed only by its type gets its own permission, without images.
  grants.allow('type', { artifactId: 'art_b', typeId: 'docs' }, 'typed', false);
  grants.revoke({ scope: 'artifact', artifactId: 'art_b', provider: 'mine' });
  assert.equal((grants.lookup('art_b', 'docs', false) as { scope: string }).scope, 'artifact');
  assert.equal(grants.read().types?.docs?.sample?.provider, 'typed');

  // A denial becomes a permission with the source.
  grants.revoke({ scope: 'artifact', artifactId: 'art_c', deny: true });
  grants.revoke({ scope: 'artifact', artifactId: 'art_c', provider: 'p' });
  assert.equal(grants.lookup('art_c', 'docs', false).state, 'granted');

  grants.revoke({ scope: 'type', typeId: 'docs', provider: 'typed-2' });
  assert.equal(grants.read().types?.docs?.sample?.provider, 'typed-2');
  grants.revoke({ scope: 'all', provider: 'everyone' });
  assert.equal(grants.read().all?.sample?.provider, 'everyone');
});

test('images: true records an artifact permission with images (the dialog said so); the type and all tiers have none', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  grants.revoke({ scope: 'artifact', artifactId: 'art_i', provider: 'p', images: true });
  const own = grants.read().artifacts?.art_i?.sample;
  assert.ok(own && 'provider' in own && own.images === true);
  // A page that declares images is let through without asking again.
  assert.equal(grants.lookup('art_i', 'docs', true).state, 'granted');
  // Without it, a page that declares images asks again (the person was not told).
  grants.revoke({ scope: 'artifact', artifactId: 'art_j', provider: 'p' });
  assert.deepEqual(grants.lookup('art_j', 'docs', true), { state: 'none', reask: 'images' });
  // A later source change keeps the images.
  grants.revoke({ scope: 'artifact', artifactId: 'art_i', provider: 'q' });
  const switched = grants.read().artifacts?.art_i?.sample;
  assert.ok(switched && 'provider' in switched && switched.provider === 'q' && switched.images === true);
});

test('a permission covers web search only when the person was told of it, at every tier', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  const searching = (id: string, images = false) => grants.lookup(id, 'page', images, false, true);
  for (const scope of ['artifact', 'type', 'all'] as const) {
    grants.revoke({ scope: 'all' });
    grants.revoke({ scope: 'type', typeId: 'page' });
    grants.allow(scope, { artifactId: 'art_s', typeId: 'page' }, 'p', false);
    assert.equal(grants.lookup('art_s', 'page', false).state, 'granted', scope);
    assert.deepEqual(searching('art_s'), { state: 'none', reask: 'webSearch' }, scope);
    grants.allow(scope, { artifactId: 'art_s', typeId: 'page' }, 'p', false, undefined, true);
    assert.equal((searching('art_s') as { scope?: string }).scope, scope);
    // Another source, chosen in the panel, keeps what the person was told.
    const target = scope === 'artifact' ? { artifactId: 'art_s' } : scope === 'type' ? { typeId: 'page' } : {};
    grants.revoke({ scope, ...target, provider: 'q' });
    assert.equal(searching('art_s').state, 'granted', scope);
    grants.revoke({ scope: 'artifact', artifactId: 'art_s' });
  }
  // Images are asked about first; a wider permission that covers the page lets it through all the same.
  grants.revoke({ scope: 'all' });
  grants.allow('artifact', { artifactId: 'art_t', typeId: 'page' }, 'p', false);
  assert.deepEqual(searching('art_t', true), { state: 'none', reask: 'images' });
  grants.revoke({ scope: 'all', provider: 'p', webSearch: true });
  assert.equal((searching('art_t', true) as { scope?: string }).scope, 'all');
  grants.revoke({ scope: 'artifact', artifactId: 'art_t', deny: true });
  assert.equal(searching('art_t').state, 'denied');
});

test('a source change needs a source, a target, and no deny', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  assert.throws(() => grants.revoke({ scope: 'all', provider: '' }), /provider/);
  assert.throws(() => grants.revoke({ scope: 'artifact', artifactId: 'a', provider: 'p', deny: true }), /deny/);
  assert.throws(() => grants.revoke({ scope: 'artifact', provider: 'p' }), /artifactId/);
  assert.throws(() => grants.revoke({ scope: 'type', provider: 'p' }), /typeId/);
});
