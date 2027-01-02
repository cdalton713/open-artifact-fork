/**
 * The library's list with many artifacts. 2026-12-29: opening any artifact waited seconds behind it: for each of 310
 * artifacts the daemon read every type's folder from disk several times, and answered nothing else until it was done.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ArtifactRecord, ArtifactView } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const MANY = 60;
let daemon: Daemon;
const made: ArtifactRecord[] = [];

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  const works = tempDir('open-artifacts-many-');
  for (let i = 0; i < MANY; i++) {
    const root = join(works, String(i));
    mkdirSync(root);
    writeFileSync(join(root, 'index.html'), `<title>${i}</title>`);
    made.push(daemon.store.create({ root, type: 'page', typeSource: 'builtin', owner: { harness: 'claude-code', session: `s${i % 3}`, workspace: works }, title: `Page ${i}` }));
  }
});
after(() => daemon.close());

async function list(): Promise<ArtifactView[]> {
  const state = (await readDaemon())!;
  const answer = await fetch(`${state.url}/api/open-artifacts.artifacts`, { headers: { Authorization: `Bearer ${state.token}` } });
  assert.equal(answer.status, 200);
  return ((await answer.json()) as { artifacts: ArtifactView[] }).artifacts;
}

/** Runs `work` with the reads of the types counted: the registry asks for the host once in each. */
async function typeReads(work: () => Promise<unknown>): Promise<number> {
  const types = daemon.types as unknown as { host: () => unknown };
  const { host } = types;
  let reads = 0;
  types.host = () => (reads++, host());
  try {
    await work();
  } finally {
    types.host = host;
  }
  return reads;
}

test('the types are read a few times for the whole list, not for each artifact', async () => {
  const reads = await typeReads(list);
  assert.ok(reads > 0 && reads < MANY, `${reads} reads of the types for ${MANY} artifacts`);
});

test('the list says of each artifact what its own view says', async () => {
  const views = await list();
  assert.deepEqual(views.map((view) => view.id), daemon.store.list().map((record) => record.id));
  for (const view of views) {
    const alone = JSON.parse(JSON.stringify(daemon.artifactView(daemon.store.require(view.id)))) as ArtifactView;
    assert.deepEqual({ ...view, owner: null }, { ...alone, owner: null });
    assert.equal(view.owner?.session, alone.owner?.session);
  }
});

test('an artifact deleted while the list is made is not in it', async () => {
  const gone = daemon.store.list().at(-1)!;
  const real = daemon.artifactView.bind(daemon);
  let first = true;
  daemon.artifactView = (...args) => {
    // The first view takes longer than a turn, and the deletion lands before the next.
    if (first) {
      first = false;
      setImmediate(() => daemon.store.remove(gone.id));
      const until = performance.now() + 40;
      while (performance.now() < until);
    }
    return real(...args);
  };
  try {
    const views = await list();
    assert.equal(views.length, MANY - 1);
    assert.ok(!views.some((view) => view.id === gone.id));
  } finally {
    daemon.artifactView = real;
    daemon.store.restore(gone.id);
  }
});
