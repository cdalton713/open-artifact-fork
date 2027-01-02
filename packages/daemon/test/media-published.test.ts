/**
 * An agent's `Artifact call media` on an artifact published to a site (Link): the call runs on this computer, with the
 * person's own sources, never on the site, and what it made is kept in the working copy where a sync carries it to the
 * site: each file an upload under `_blobs/`, and its provenance in `_blobs/media-provenance.json`, which the site's page
 * reads back (`provenance()`). The site here is an address nothing answers: a call sent there would fail. The source is
 * the media command fixture (`fixtures/media-source.mjs`, a local program: nothing here reaches a service).
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { linkSynced, MEDIA_PROVENANCE_FILE, type MediaProvenance, type SessionRef } from '@openartifactsai/protocol';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { modelsFile, writeModels } from '../src/models/config.ts';

void TEST_HOME;
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');

let daemon: Daemon;
const workspace = tempDir('open-artifacts-media-published-ws-');
const caller: SessionRef = { harness: 'claude-code', session: 'media-published', workspace };

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  writeModels(
    { providers: {}, media: { sources: { fix: { command: ['node', FIXTURE], kinds: ['speech', 'transcript', 'image'], label: 'Fixture' } }, default: { speech: 'fix', transcript: 'fix', image: 'fix' } } },
    modelsFile(),
  );
});

after(async () => {
  await daemon.close();
});

const call = (args: Record<string, unknown>) => daemon.tools.call('Artifact', args, caller) as Promise<Record<string, unknown>>;

test('media on a published artifact is made here and kept in the working copy, in the paths a sync carries', async () => {
  const root = join(workspace, 'poster');
  mkdirSync(root, { recursive: true });
  const id = daemon.store.create({ root, type: 'page', owner: caller, title: 'Poster' }).id;
  // Published to a site nothing answers at: an action forwarded there would fail with connect_failed.
  daemon.store.update(id, { remote: { name: 'team', host: 'http://127.0.0.1:9', url: `http://127.0.0.1:9/a/${id}`, publishedAt: new Date().toISOString() } } as never);
  const url = `open-artifacts://artifact/${id}`;

  const made = (await call({ action: 'call', url, name: 'media', args: { kind: 'image', prompt: 'A lighthouse at dusk', aspect: '1:1' } })) as { images?: Array<{ ref: string }>; error?: unknown };
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  const ref = made.images?.[0]?.ref;
  assert.match(ref ?? '', /^\/_blob\/[0-9a-f]{32}$/, JSON.stringify(made));

  // The upload is in the working copy, under _blobs/, and so is its provenance: both are paths a sync carries.
  const blob = ref!.slice('/_blob/'.length);
  const blobs = join(root, '_blobs');
  assert.ok(existsSync(blobs), 'the upload is kept here');
  const kept = JSON.parse(readFileSync(join(root, MEDIA_PROVENANCE_FILE), 'utf8')) as { files: Record<string, MediaProvenance> };
  const provenance = kept.files[ref!];
  assert.ok(provenance, 'its provenance is kept with it');
  assert.deepEqual([provenance.kind, provenance.by, provenance.source, provenance.request.prompt], ['image', 'agent', 'Fixture', 'A lighthouse at dusk']);
  assert.equal(linkSynced(MEDIA_PROVENANCE_FILE), true, 'a sync carries the provenance to the site');
  assert.equal(linkSynced(`_blobs/${blob}`), true, 'and the upload');
});

test('media without kind on a published artifact says who makes each kind here', async () => {
  const root = join(workspace, 'notes');
  mkdirSync(root, { recursive: true });
  const id = daemon.store.create({ root, type: 'page', owner: caller, title: 'Notes' }).id;
  daemon.store.update(id, { remote: { name: 'team', host: 'http://127.0.0.1:9', url: `http://127.0.0.1:9/a/${id}`, publishedAt: new Date().toISOString() } } as never);
  const offers = (await call({ action: 'call', url: `open-artifacts://artifact/${id}`, name: 'media' })) as { media?: { image?: { name?: string } }; error?: unknown };
  assert.equal(offers.error, undefined, JSON.stringify(offers.error));
  assert.equal(offers.media?.image?.name, 'fix', "this computer's source");
});
