/** `type.artifact.search`: a built-in editor finds the artifacts on this computer by title; no other type may. */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ArtifactMatches, DaemonState } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('oa-artifact-search-ws-');

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-shell-'), homeDir: tempDir('oa-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const make = (type: string, title: string): string => daemon.store.create({ root: join(workspace, title.toLowerCase().replace(/\W+/g, '-')), type, owner: null, title }).id;

const search = (type: string, id: string, query: string): Promise<Response> =>
  fetch(`${state.url}/api/open-artifacts.type.artifact.search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken(type)}` },
    body: JSON.stringify({ id, query }),
  });

test('a deck finds the others by title, and never itself', async () => {
  const deck = make('slides', 'Menu deck');
  const notes = make('docs', 'Menu notes');
  make('data', 'Bookings');
  const found = (await (await search('slides', deck, 'menu')).json()) as ArtifactMatches;
  assert.deepEqual(found, { results: [{ id: notes, href: `open-artifacts://artifact/${notes}`, title: 'Menu notes', type: 'docs' }] });
});

test('a free page is refused, as is a deck asked for with another type\u2019s token', async () => {
  const page = make('page', 'Free page');
  const refused = await search('page', page, 'menu');
  assert.equal(refused.status, 403);
  const answer = (await refused.json()) as { code: string; results?: unknown };
  assert.equal(answer.code, 'not_granted');
  assert.equal(answer.results, undefined);
  assert.equal((await search('page', make('slides', 'Other deck'), 'menu')).status, 404);
});
