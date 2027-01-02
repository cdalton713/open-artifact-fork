/**
 * What a snapshot carries beyond the folder's own files (`web-share-flatten.ts`): an artifact of a type with a page of
 * its own flattened into a page (the type's `index.html` and `artifact-type/` win over the artifact's own at those
 * paths; its data and uploads go as always; `_artifact.json` names the type, its uid and source, the capabilities its
 * page declares and the sites it may reach), the template named or not, and a copy of such a share made into an
 * artifact again (that type's artifact where it is here, else a page that says where to get it). And the protocol's
 * reader of `_artifact.json`, which keeps only well-formed fields.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { WEB_SHARE_ORIGIN_PATH, readWebShareOrigin, type ArtifactTemplateRef, type WebShareOrigin } from '@openartifactsai/protocol';
import { listSharedFiles, listingDigest, manifestFiles, readShared } from '../src/web-share-files.ts';
import { COPIED_PAGE_CAPABILITIES } from '../src/restriction.ts';
import {
  copyPlan,
  copyTypeFinder,
  flattenedFacts,
  flattensFor,
  keptOrigin,
  snapshotListing,
  snapshotPlan,
  type FlattenType,
  type SnapshotCaches,
} from '../src/web-share-flatten.ts';

const BLOB = '0123456789abcdef0123456789abcdef';
const UID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const TEMPLATE: ArtifactTemplateRef = { slug: 'menu-card', uid: 'tpl-uid-1', version: '1.0.0', source: 'https://market.example.com/t/menu-card' };

function folder(files: Record<string, string>, prefix = 'open-artifacts-flatten-'): string {
  const root = tempDir(prefix);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const PAGE = '<!doctype html><title>Poll</title><link rel="stylesheet" href="artifact-type/app.css">\n<script>\n// artifact.json\nvar key = "pollster";\nvar capabilities = { "db": { "rules": [{ "path": "votes", "write": "view" }] }, "user": {}, "sample": {} };\nvar monitoring = {};\n// end\n</script>\n';

/** A type with a page of its own, as the registry lists it. */
function pollster(extra: Record<string, string> = {}): FlattenType {
  const dir = folder({ 'artifact-type.json': '{}', 'SKILL.md': 'skill', 'index.html': PAGE, 'artifact-type/app.css': 'body{}', 'artifact-type/fonts/a.woff2': 'font', 'artifact-type/.DS_Store': 'x', ...extra }, 'open-artifacts-flatten-type-');
  return { id: 'pollster', uid: UID, scope: 'user', dir, formatVersion: '2.0.0', network: ['https://api.example.com'], title: 'Pollster', runtime: 'frame', openArtifacts: {} };
}

const record = (over: Record<string, unknown> = {}) => ({ id: 'art_flat0000001', title: 'Lunch poll', type: 'pollster', typeRelease: '1.0.0', typeUid: UID, template: null, ...over });
const caches = (): SnapshotCaches => ({ own: new Map(), type: new Map() });

test('flattened: the type’s index.html and artifact-type/ win over the artifact’s own; data, uploads and _artifact.json go too', () => {
  const type = pollster();
  const root = folder({
    'index.html': '<p>the artifact’s own, never served by the type</p>',
    'artifact-type/app.css': 'mine',
    'artifact-type/extra.css': 'mine too',
    'ARTIFACT-TYPE/upper.css': 'mine, in another case',
    'db/votes/a.json': '{"choice":"soup"}',
    [`_blobs/${BLOB}.png`]: 'png',
    'notes.txt': 'n',
    [WEB_SHARE_ORIGIN_PATH]: '{"type":"slides","note":"the folder’s own"}',
    '.artifact.json': '{}',
  });
  const plan = snapshotPlan(record(), { type, flatten: type, template: true });
  assert.equal(plan.type, 'page');
  assert.equal(plan.release, null);
  const listing = snapshotListing(root, plan, caches());
  assert.deepEqual(
    listing.files.map((f) => f.path),
    [WEB_SHARE_ORIGIN_PATH, `_blob/${BLOB}`, 'artifact-type/app.css', 'artifact-type/fonts/a.woff2', 'db/votes/a.json', 'index.html', 'notes.txt'],
    'sorted by path; no dot file of the type; the artifact’s own at the type’s paths left out',
  );
  const byPath = new Map(listing.files.map((f) => [f.path, f]));
  assert.equal(Buffer.from(readShared(byPath.get('index.html')!).bytes).toString('utf8'), PAGE, 'the type’s page');
  assert.equal(Buffer.from(readShared(byPath.get('artifact-type/app.css')!).bytes).toString('utf8'), 'body{}');
  assert.equal(byPath.get(`_blob/${BLOB}`)!.source, `_blobs/${BLOB}.png`, 'an upload at its web address');
  assert.equal(listing.shadowed, 4, 'its own index.html and three files under artifact-type/ (any case)');
  assert.equal(listing.typeFiles, 3);
  assert.equal(listing.typeBytes, PAGE.length + 'body{}'.length + 'font'.length);
  assert.equal(listing.leftOut.hidden, 2, 'its own .artifact.json, and its own _artifact.json (the client’s name)');
  const origin = JSON.parse(Buffer.from(readShared(byPath.get(WEB_SHARE_ORIGIN_PATH)!).bytes).toString('utf8')) as WebShareOrigin;
  assert.deepEqual(origin, {
    type: 'page',
    release: null,
    capabilities: { db: { rules: [{ path: 'votes', write: 'view' }] }, user: {}, sample: {} },
    flattenedFrom: { type: 'pollster', uid: UID, source: 'local', release: '2.0.0', network: ['https://api.example.com'] },
  });
  assert.equal(manifestFiles(listing.files).some((f) => 'data' in f || 'file' in f), false, 'the manifest carries no bytes or folder path');
  const facts = flattenedFacts(plan, listing)!;
  assert.deepEqual(facts, { type: 'pollster', title: 'Pollster', files: 3, bytes: listing.typeBytes, shadowed: 4, capabilities: ['db', 'user', 'sample'], network: ['https://api.example.com'] });
});

test('flattened: a link in the type folder is not followed; a change to the type’s page changes the digest', () => {
  const outside = folder({ 'secret.txt': 'secret' });
  const type = pollster();
  symlinkSync(join(outside, 'secret.txt'), join(type.dir, 'artifact-type', 'leak.txt'));
  const root = folder({ 'db/votes/a.json': '{}' });
  const plan = snapshotPlan(record(), { type, flatten: type, template: true });
  const kept = caches();
  const first = snapshotListing(root, plan, kept);
  assert.ok(!first.files.some((f) => f.path.includes('leak')), 'the link is left out');
  const digest = listingDigest(first.files);
  assert.equal(listingDigest(snapshotListing(root, plan, kept).files), digest, 'nothing changed: the same digest');
  writeFileSync(join(type.dir, 'artifact-type', 'app.css'), 'body{color:red}');
  const later = new Date(Date.now() + 5000);
  utimesSync(join(type.dir, 'artifact-type', 'app.css'), later, later);
  assert.notEqual(listingDigest(snapshotListing(root, plan, kept).files), digest, 'a new version of the type: the share is behind');
});

test('not flattened: nothing to say is the folder’s own listing; a template is named unless left out', () => {
  const root = folder({ 'project/deck.json': '{}', 'assets/a.svg': '<svg/>' });
  const plain = snapshotPlan(record({ type: 'slides', typeUid: undefined }), { type: null, flatten: null, template: true });
  assert.equal(plain.origin, null);
  const listing = snapshotListing(root, plain, caches());
  assert.deepEqual(listing.files, listSharedFiles(root).files, 'exactly what was always shared');
  const made = record({ type: 'slides', typeUid: undefined, template: TEMPLATE });
  const named = snapshotPlan(made, { type: null, flatten: null, template: true });
  assert.deepEqual(named.origin, { type: 'slides', release: '1.0.0', template: TEMPLATE });
  const withOrigin = snapshotListing(root, named, caches());
  assert.deepEqual(withOrigin.files.map((f) => f.path), [WEB_SHARE_ORIGIN_PATH, 'assets/a.svg', 'project/deck.json']);
  assert.equal(snapshotPlan(made, { type: null, flatten: null, template: false }).origin, null, 'left out: nothing to say');
  // A type with a uid that the service shows: named with its source, when the type here is that uid.
  const type = pollster();
  const own = snapshotPlan(record({ template: TEMPLATE }), { type, flatten: null, template: true });
  assert.deepEqual(own.origin, { type: 'pollster', release: '1.0.0', typeUid: UID, typeSource: 'local', template: TEMPLATE });
  // Flattened and made with a template: both, unless left out.
  assert.deepEqual(snapshotPlan(record({ template: TEMPLATE }), { type, flatten: type, template: true }).origin?.template, TEMPLATE);
  assert.equal(snapshotPlan(record({ template: TEMPLATE }), { type, flatten: type, template: false }).origin?.template, undefined);
});

test('flattensFor: only a type with a page of its own, the one it was made with, to a service that shows pages but not it', () => {
  const type = pollster();
  assert.equal(flattensFor(record(), type, ['slides', 'page'])?.id, 'pollster');
  assert.equal(flattensFor(record(), type, ['slides', 'page', 'pollster']), null, 'a service that shows the type takes it as it is');
  assert.equal(flattensFor(record(), type, ['slides']), null, 'a service that shows no pages');
  assert.equal(flattensFor(record(), null, ['page']), null, 'no such type here');
  assert.equal(flattensFor(record({ typeUid: 'another-uid' }), type, ['page']), null, 'another type of that id');
  assert.equal(flattensFor(record(), { ...type, runtime: 'static' }, ['page']), null, 'a static type');
  assert.equal(flattensFor(record(), { ...type, openArtifacts: { style: 'page' } }, ['page']), null, 'a page type');
  assert.equal(flattensFor(record(), { ...type, scope: 'builtin' }, ['page']), null, 'a built-in type');
  assert.equal(flattensFor(record({ typeUid: undefined }), { ...type, uid: null }, ['page'])?.id, 'pollster', 'a type with no uid, for an artifact that recorded none');
});

test('copyPlan: no _artifact.json is a copy as always; _artifact.json itself is never kept', () => {
  const plan = copyPlan({ type: 'slides', type_release: '1.2.0' }, null);
  assert.deepEqual(plan.marker, { type: 'slides', release: '1.2.0' });
  assert.equal(plan.keep('index.html'), true);
  assert.equal(plan.keep(WEB_SHARE_ORIGIN_PATH), false);
  assert.deepEqual(plan.notes, []);
  const named = copyPlan({ type: 'slides', type_release: '1.2.0' }, { type: 'slides', release: '1.2.0', template: TEMPLATE });
  assert.deepEqual(named.marker, { type: 'slides', release: '1.2.0', template: TEMPLATE }, 'the template it was made with stays in its marker');
  const other = copyPlan({ type: 'slides' }, { type: 'docs', release: null, typeUid: 'x', typeSource: 'y' });
  assert.deepEqual(other.marker, { type: 'slides' }, 'a uid said for another type than the share’s is not taken');
});

test('copyPlan: flattened, with the type here it is that type’s artifact again, without the type’s files', () => {
  const origin: WebShareOrigin = {
    type: 'page',
    release: null,
    capabilities: { db: {}, sample: {} },
    flattenedFrom: { type: 'pollster', uid: UID, source: 'https://types.example.com/pollster.oatype', release: '2.0.0' },
    template: TEMPLATE,
  };
  const asked: unknown[] = [];
  const plan = copyPlan({ type: 'page' }, origin, (from) => {
    asked.push(from);
    return { id: 'polls' };
  });
  assert.deepEqual(asked, [origin.flattenedFrom]);
  assert.equal(plan.restored, 'polls');
  assert.deepEqual(plan.marker, { type: 'polls', release: '2.0.0', typeUid: UID, typeSource: 'https://types.example.com/pollster.oatype', template: TEMPLATE });
  for (const path of ['index.html', 'INDEX.HTML', 'artifact-type/app.css', 'Artifact-Type/x.css', WEB_SHARE_ORIGIN_PATH]) assert.equal(plan.keep(path), false, path);
  for (const path of ['db/votes/a.json', `_blobs/${BLOB}.png`, 'notes.txt', 'artifact-types/x']) assert.equal(plan.keep(path), true, path);
  assert.deepEqual(plan.notes, []);
});

test('copyPlan: flattened, without the type here it is a page: the type’s files kept, its safe capabilities, notes on where to get it', () => {
  const origin: WebShareOrigin = {
    type: 'page',
    release: null,
    capabilities: { db: { rules: [] }, user: {}, sample: { images: true }, mcp: { servers: [] }, network: {}, comments: {} },
    flattenedFrom: { type: 'pollster', uid: UID, source: 'https://types.example.com/pollster.oatype', release: '2.0.0', network: ['https://api.example.com'] },
  };
  const plan = copyPlan({ type: 'page' }, origin, () => null);
  assert.equal(plan.restored, null);
  assert.deepEqual(plan.marker, { type: 'page', capabilities: { db: { rules: [] }, user: {}, comments: {} }, flattenedFrom: origin.flattenedFrom });
  assert.equal(plan.keep('index.html'), true);
  assert.equal(plan.keep('artifact-type/app.css'), true);
  assert.equal(plan.keep(WEB_SHARE_ORIGIN_PATH), false);
  assert.equal(plan.notes.length, 3, plan.notes.join('\n'));
  assert.match(plan.notes[0]!, /the type pollster \(uid 5d1c2b3a-[^)]+\), which this computer does not have: the copy is a page/);
  assert.match(plan.notes[0]!, /open-artifacts types install https:\/\/types\.example\.com\/pollster\.oatype\), then import the link again/);
  assert.match(plan.notes[1]!, /asked for sample, mcp, network, which a copied page does not get/);
  assert.match(plan.notes[2]!, /may reach https:\/\/api\.example\.com; the copied page reaches none/);
  for (const name of ['sample', 'mcp', 'network']) assert.ok(!COPIED_PAGE_CAPABILITIES.includes(name), name);
  // A type of a local folder: no address to give.
  const local = copyPlan({ type: 'page' }, { ...origin, capabilities: {}, flattenedFrom: { type: 'pollster', uid: null, source: 'local', release: null } });
  assert.equal(local.notes.length, 1);
  assert.match(local.notes[0]!, /Get that type from whoever shared it/);
  assert.deepEqual(local.marker, { type: 'page', flattenedFrom: { type: 'pollster', uid: null, source: 'local', release: null } });
  // A page that says it was flattened only as a page: another type of share is copied as that type.
  assert.deepEqual(copyPlan({ type: 'slides' }, origin, () => ({ id: 'polls' })).marker, { type: 'slides' });
});

test('copyPlan and copyTypeFinder: a type that is here but turned off is a page, with how to turn it on', () => {
  const origin: WebShareOrigin = {
    type: 'page',
    release: null,
    capabilities: { db: {} },
    flattenedFrom: { type: 'pollster', uid: UID, source: 'https://types.example.com/pollster.oatype', release: '2.0.0' },
    template: TEMPLATE,
  };
  const plan = copyPlan({ type: 'page' }, origin, () => ({ id: 'polls', off: true }));
  assert.equal(plan.restored, null);
  assert.deepEqual(plan.marker, { type: 'page', capabilities: { db: {} }, flattenedFrom: origin.flattenedFrom, template: TEMPLATE });
  assert.equal(plan.keep('index.html'), true);
  assert.equal(plan.notes.length, 1, plan.notes.join('\n'));
  assert.match(plan.notes[0]!, /the type pollster \(uid 5d1c2b3a-[^)]+\), which is turned off on this computer: the copy is a page/);
  assert.match(plan.notes[0]!, /Turn the type on \(open-artifacts types enable polls, or Settings → Types\), then import the link again to have it as a pollster artifact\./);
  // The finder: the type of the uid, answered off while settings turn it off.
  const listed = (enabled: boolean) => [{ id: 'polls', uid: UID, enabled, scope: 'user', runtime: 'frame', openArtifacts: {} }, { id: 'pollster', uid: null, enabled: true, scope: 'user', runtime: 'frame', openArtifacts: {} }];
  let on = false;
  const find = copyTypeFinder({ list: () => listed(on) as never }, null);
  assert.deepEqual(find(origin.flattenedFrom!), { id: 'polls', off: true });
  on = true;
  assert.deepEqual(find(origin.flattenedFrom!), { id: 'polls' });
});

test('readWebShareOrigin keeps only well-formed fields of someone else’s file', () => {
  assert.equal(readWebShareOrigin('not json'), null);
  assert.equal(readWebShareOrigin('[]'), null);
  assert.equal(readWebShareOrigin('{"release":"1"}'), null, 'no type');
  assert.equal(readWebShareOrigin('{"type":"../x"}'), null, 'not a type id');
  const read = readWebShareOrigin(
    JSON.stringify({
      type: 'page',
      release: 7,
      typeUid: 'u\u0007',
      capabilities: ['db'],
      flattenedFrom: { type: 'pollster', uid: UID, source: 'local', release: '2.0.0', network: ['https://ok.example.com', 'http://plain.example.com', 'https://x.example.com/path', 42] },
      template: { slug: 'menu', uid: null, version: 1, source: 'local' },
      extra: { anything: true },
    }),
  );
  assert.deepEqual(read, {
    type: 'page',
    release: null,
    flattenedFrom: { type: 'pollster', uid: UID, source: 'local', release: '2.0.0', network: ['https://ok.example.com'] },
    template: { slug: 'menu', uid: null, version: null, source: 'local' },
  });
});

test('keptOrigin puts back a page’s flattenedFrom and a template that adding the folder did not write', () => {
  const from = { type: 'pollster', uid: UID, source: 'local', release: '2.0.0' };
  assert.deepEqual(keptOrigin({ type: 'page', flattenedFrom: from, template: TEMPLATE }, { type: 'page', id: 'art_x', release: null }), {
    type: 'page',
    id: 'art_x',
    release: null,
    flattenedFrom: from,
    template: TEMPLATE,
  });
  assert.equal(keptOrigin({ type: 'page' }, { type: 'page', id: 'art_x' }), null, 'nothing to put back');
  assert.deepEqual(keptOrigin({ type: 'pollster', flattenedFrom: from }, { type: 'pollster', id: 'art_x' }), null, 'flattened only while it is a page');
  assert.deepEqual(keptOrigin({ type: 'docs', template: TEMPLATE }, { type: 'docs', id: 'art_x', template: { slug: 'other' } }), null, 'what adding it wrote stays');
});
