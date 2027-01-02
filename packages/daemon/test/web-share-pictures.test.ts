/**
 * The pictures made for a snapshot (`web-share-pictures.ts`), at `_pictures/<key>.png`: made by the type's own export,
 * kept by key, sent beside the artifact's files, no change of the artifact, in no copy of the snapshot, and never the
 * reason a share fails or waits.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_SETTINGS, type ArtifactRecord } from '@openartifactsai/protocol';
import { ArtifactStore } from '../src/store.ts';
import type { TypeInfo } from '../src/types.ts';
import { WebShareHub, type WebShareHubOptions } from '../src/web-share.ts';
import { listingDigest, sharedPicture } from '../src/web-share-files.ts';
import { copyPlan, snapshotListing, snapshotPlan } from '../src/web-share-flatten.ts';
import { pictureFolder, prunePictures, sharePictures, type SharePicturesServices } from '../src/web-share-pictures.ts';
import { startFakeShareServer, type FakeShareOptions, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const KEY = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const store = new ArtifactStore();
const servers: FakeShareServer[] = [];
const hubs: WebShareHub[] = [];

after(async () => {
  for (const hub of hubs) hub.close();
  for (const server of servers) await server.close();
});

function folder(files: Record<string, string>): string {
  const root = tempDir('open-artifacts-share-pictures-');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const artifact = (files: Record<string, string>, type = 'docs'): string => store.create({ root: folder(files), type, title: 'Report', typeRelease: '1.0.0' }).id;
const picture = (key: string, bytes = `png of ${key}`) => sharedPicture(folder({ [`${key}.png`]: bytes }), key)!;

async function rig(pictures: WebShareHubOptions['pictures'], fakeOptions: FakeShareOptions = {}) {
  const fake = await startFakeShareServer(fakeOptions);
  servers.push(fake);
  const hub = new WebShareHub({ store, settings: () => ({ ...DEFAULT_SETTINGS, share: { endpoint: fake.origin } }), version: '0.30.0', browse: null, log: () => undefined, watch: false, retryMs: 5, autoDelayMs: 60, autoMinIntervalMs: 0, ...(pictures ? { pictures } : {}) });
  hubs.push(hub);
  await hub.signIn({ browse: false });
  fake.approve();
  await hub.signInResult(undefined, 5000);
  const live = (id: string) => fake.shares.get(store.require(id).share!.id)!.live!.files.map((f) => f.path).sort();
  return { fake, hub, live };
}

test('a revision carries the pictures; they are no change of the artifact, whether they are kept here or not', async () => {
  let made = [picture(KEY), picture(OTHER)];
  const { fake, hub, live } = await rig(async () => made);
  const id = artifact({ 'doc/doc.json': '{}' });
  await hub.share(id);
  assert.deepEqual(live(id), [`_pictures/${KEY}.png`, `_pictures/${OTHER}.png`, 'doc/doc.json']);
  assert.equal(fake.shares.get(store.require(id).share!.id)!.live!.files.find((f) => f.path.startsWith('_pictures/'))!.source ?? null, null);
  assert.equal(hub.status(id).behind, false, 'the status lists none of them, and says nothing changed');
  made = [];
  assert.equal(hub.status(id).behind, false);

  // An update sends what changed, and takes off a picture the doc no longer has.
  made = [picture(KEY)];
  writeFileSync(join(store.require(id).root, 'doc/doc.json'), '{"rev":2}');
  assert.equal(hub.status(id).behind, true);
  const sent = fake.uploads.length;
  await hub.update(id);
  assert.deepEqual(fake.uploads.slice(sent).map((u) => u.path), ['doc/doc.json']);
  assert.deepEqual(live(id), [`_pictures/${KEY}.png`, 'doc/doc.json']);
  assert.equal((await hub.facts(id)).files, 1, 'the person is told of the artifact’s own files');
});

test('a share goes up without them when making them fails, when there is no room, and when it is stopped meanwhile', async () => {
  const failing = await rig(() => Promise.reject(new Error('no Chrome')));
  const first = artifact({ 'doc/doc.json': '{}' });
  await failing.hub.share(first);
  assert.deepEqual(failing.live(first), ['doc/doc.json']);

  // Over the service's own limit, known before anything is sent.
  const full = await rig(async () => [picture(KEY), picture(OTHER)], { limits: { files: 2 } });
  const second = artifact({ 'doc/doc.json': '{}' });
  await full.hub.share(second);
  assert.deepEqual(full.live(second), ['doc/doc.json']);

  // Over what the account has left, which only the service knows.
  const short = await rig(async () => [picture(KEY, 'x'.repeat(5000))]);
  short.fake.failNext('POST', /^\/api\/v1\/shares$/, { status: 413, code: 'quota_exceeded', message: 'No room left.' });
  const third = artifact({ 'doc/doc.json': '{}' });
  await short.hub.share(third);
  assert.deepEqual(short.live(third), ['doc/doc.json']);

  // Still being made when the person stops: nothing waits for them.
  const slow = await rig(() => new Promise(() => undefined));
  const fourth = artifact({ 'doc/doc.json': '{}' });
  const sharing = slow.hub.share(fourth);
  setTimeout(() => slow.hub.close(), 50);
  await assert.rejects(sharing, { code: 'cancelled' });
});

test('a file of the folder at a picture’s address is not the artifact’s to share', () => {
  const root = folder({ 'doc/doc.json': '{}', [`_pictures/${KEY}.png`]: 'its own', '_pictures/note.txt': 'n' });
  const plan = snapshotPlan({ type: 'docs', typeRelease: null }, { type: null, flatten: null, template: true });
  const caches = () => ({ own: new Map(), type: new Map() });
  const listing = snapshotListing(root, plan, caches());
  assert.deepEqual(listing.files.map((f) => f.path), ['_pictures/note.txt', 'doc/doc.json']);
  assert.equal(listing.leftOut.hidden, 1);
  const withMade = snapshotListing(root, plan, caches(), [picture(KEY, 'made')]);
  assert.deepEqual(withMade.files.map((f) => f.path), [`_pictures/${KEY}.png`, '_pictures/note.txt', 'doc/doc.json']);
  assert.equal(withMade.bytes, listing.bytes + 'made'.length);
  assert.equal(listingDigest(withMade.files), listingDigest(listing.files));
  assert.notEqual(listingDigest(listing.files.slice(1)), listingDigest(listing.files));
  assert.equal(sharedPicture(root, '../../secret'), null);
  assert.equal(sharedPicture(root, OTHER), null, 'no such file');
});

test('a copy of a snapshot has none of them', () => {
  for (const origin of [null, { type: 'docs', release: null, template: { slug: 'x', uid: null, version: null, source: null } }]) {
    const { keep } = copyPlan({ type: 'docs' }, origin as Parameters<typeof copyPlan>[1]);
    assert.equal(keep(`_pictures/${KEY}.png`), false);
    assert.equal(keep('_pictures/note.txt'), true);
    assert.equal(keep('doc/doc.json'), true);
  }
});

/** Services with a type whose export action takes `formats`, and that makes `keys`. */
function services(formats: string[], keys: string[] = []) {
  const calls: Array<{ path: string; args: { format: string; pictures: { types: string[]; made: string } }; timeout: number | undefined }> = [];
  const logs: string[] = [];
  const o: SharePicturesServices = {
    store,
    typeOf: () => ({ id: 'docs' }) as TypeInfo,
    openPage: async () => undefined,
    log: (line) => logs.push(line),
    servers: {
      actions: async () => [{ name: 'export', title: 'Export', effect: 'read', schema: { type: 'object', properties: { format: { type: 'string', enum: formats } } } }],
      call: (async (_type: TypeInfo, _method: string, path: string, body: { args: (typeof calls)[number]['args'] }, _query: unknown, timeout?: number) => {
        calls.push({ path, args: body.args, timeout });
        const { made } = body.args.pictures;
        mkdirSync(made, { recursive: true });
        for (const key of keys) writeFileSync(join(made, `${key}.png`), key);
        return { ok: true, pictures: [...keys.map((key) => ({ key })), { key: '../../../etc/passwd' }, { key: 'f'.repeat(32) }, {}] };
      }) as SharePicturesServices['servers']['call'],
    },
  };
  return { o, calls, logs };
}

test('the type makes them, into a folder this computer keeps; a type with no such export is not asked', async () => {
  const record = store.require(artifact({ 'doc/doc.json': '{}' }));
  const none = services(['markdown']);
  assert.deepEqual(await sharePictures(record, none.o), []);
  assert.deepEqual(none.calls, []);

  const docs = services(['markdown', 'article'], [KEY]);
  const pictures = await sharePictures(record, docs.o);
  assert.deepEqual(pictures.map((f) => [f.path, f.size]), [[`_pictures/${KEY}.png`, KEY.length]]);
  const kept = pictureFolder(record, record.root);
  assert.equal(pictures[0]!.file, join(kept, `${KEY}.png`));
  assert.deepEqual(docs.calls.map(({ path, args }) => [path, args]), [['/__open-artifacts/actions/export', { format: 'article', pictures: { types: ['image/png'], made: kept } }]]);
  assert.ok(docs.calls[0]!.timeout! <= 60_000);
  assert.ok(!kept.startsWith(record.root), 'beside the settings, not in the artifact');

  // An artifact whose type server may write in its workspace alone keeps them in the folder nothing shares.
  const confined = { ...record, workspaceDirectory: { root: record.root, device: '1', inode: '1' } } as ArtifactRecord;
  assert.equal(pictureFolder(confined, record.root), join(record.root, '_agent', 'pictures'));

  const broken = services(['article']);
  broken.o.servers.call = () => Promise.reject(new Error('timed out'));
  assert.deepEqual(await sharePictures(record, broken.o), []);
  assert.equal(broken.logs.length, 1);
  assert.match(broken.logs[0]!, /timed out/);
  rmSync(kept, { recursive: true, force: true });
});

test('a picture no share used for a month is removed, one in use stays', async () => {
  const record = store.require(artifact({ 'doc/doc.json': '{}' }));
  const kept = pictureFolder(record, record.root);
  mkdirSync(kept, { recursive: true });
  const old = new Date(Date.now() - 40 * 24 * 60 * 60_000);
  for (const name of [`${KEY}.png`, `${OTHER}.png`, `${OTHER}.ab12cd34.tmp`, 'notes.txt']) {
    writeFileSync(join(kept, name), 'x');
    utimesSync(join(kept, name), old, old);
  }
  const { o } = services(['article'], [KEY]);
  await sharePictures(record, o);
  assert.deepEqual(readdirSync(kept).sort(), [`${KEY}.png`, 'notes.txt']);
  assert.ok(Date.now() - statSync(join(kept, `${KEY}.png`)).mtimeMs < 60_000, 'used now');
  prunePictures(join(kept, 'nowhere'));
  assert.ok(existsSync(join(kept, `${KEY}.png`)));
});
