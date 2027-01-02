import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { DEFAULT_SETTINGS } from '@openartifactsai/protocol';
import { Inbox } from '../src/inbox.ts';
import { LinkHub } from '../src/link.ts';
import { ArtifactStore } from '../src/store.ts';

process.env.OPEN_ARTIFACTS_LINK_RETRY_MS = '1000';
process.env.OPEN_ARTIFACTS_LINK_RESCAN_MS = '250';

/** A real pull with a directory in the way of the final rename, on every OS. Only the site and clock are fakes. */
function blockedPull(t: TestContext) {
  const store = new ArtifactStore();
  const { id, root } = store.create({ root: tempDir(), type: 'docs', title: 'Draft' });
  const host = 'https://site.example';
  const record = store.update(id, { remote: { name: 'dev', host, url: `${host}/a/${id}`, syncedAt: null, base: {} } });
  const hub = new LinkHub({
    store,
    inbox: new Inbox(),
    settings: () => DEFAULT_SETTINGS,
    wake: async () => ({ via: 'inbox' }),
    archive: async () => new Uint8Array(),
    browse: null,
    log: () => undefined,
    version: '0.0.0-test',
  });
  t.after(() => hub.close());
  hub.remotes.set('dev', { host, user: null, accessToken: null, refreshToken: null, expiresAt: null, lastEventId: null, addedAt: new Date().toISOString() });
  const client = hub.client('dev');
  const path = 'doc/history/draft/2.json';
  const file = join(root, path);
  mkdirSync(file, { recursive: true });
  const bytes = Buffer.from('{"revision":2}');
  const etag = createHash('sha256').update(bytes).digest('hex');
  t.mock.method(client, 'manifest', async () => ({ id, title: record.title, files: { [path]: { etag, size: bytes.length } } }));
  const pull = t.mock.method(client, 'readFile', async () => ({ bytes, etag }));
  t.mock.method(client, 'ack', async () => undefined);
  t.mock.method(Math, 'random', () => 0.5); // No jitter.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  hub.track(id);
  return { hub, id, record, advance, pulls: () => pull.mock.callCount(), file, path };
}

test('a failed pull keeps its backoff through local changes, watch startup and rescans, then recovers', async (t) => {
  const { hub, id, record, advance, pulls, file } = blockedPull(t);
  await advance(1);
  assert.match(hub.artifactStatus(id)?.lastError ?? '', /rename/);
  hub.wrote(record);
  await advance(50);
  assert.equal(pulls(), 1, 'the tool write cannot cancel the first retry');
  await advance(949);
  assert.equal(pulls(), 1, 'still waiting after a rescan and a watch catch-up');
  await advance(1);
  assert.equal(pulls(), 2);
  rmSync(file, { recursive: true });
  await advance(1999);
  assert.equal(pulls(), 2, 'the second wait doubled');
  await advance(1);
  assert.equal(pulls(), 3);
  assert.equal(readFileSync(file, 'utf8'), '{"revision":2}');
  assert.equal(hub.artifactStatus(id)?.lastError, null);
});

test('a change during a failed pull waits for the retry, including one already debounced', async (t) => {
  const { hub, id, record, advance, pulls } = blockedPull(t);
  const running = hub.syncNow(id);
  hub.wrote(record);
  t.mock.timers.tick(50); // Joins the running pass.
  hub.wrote(record); // A second change is still scheduled when the pull fails.
  await running;
  assert.equal(pulls(), 1, 'no immediate repeat of a failed pass');
  await advance(50);
  assert.equal(pulls(), 1, 'the queued change also waits');
  await advance(950);
  assert.equal(pulls(), 2);
});

test('site notifications wait for a failed pull to retry, but Update now can retry immediately', async (t) => {
  const { hub, id, advance, pulls, file, path } = blockedPull(t);
  await advance(1);
  await hub.handleEvent('dev', { id: 'ev_1', type: 'files', artifact: id, author: 'user:test', paths: [path] });
  await hub.handleEvent('dev', { id: 'ev_2', type: 'artifact', artifact: id, title: 'Revised' });
  assert.equal(pulls(), 1);
  rmSync(file, { recursive: true });
  await hub.syncNow(id);
  assert.equal(pulls(), 2);
  assert.equal(hub.artifactStatus(id)?.lastError, null);
});
