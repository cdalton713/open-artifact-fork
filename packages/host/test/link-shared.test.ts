/**
 * A person's computer and the artifacts that somebody else shares with them (`features.shared`): what it may read and
 * send with each role, what the site says it did, and that nobody else learns anything.
 */

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { LINK_API_PREFIX, type LinkChanges, type LinkFilesResult, type LinkHello, type LinkManifest, type ShareRole } from '@openartifactsai/protocol';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { b64, makeLinkHost, until, type LinkHost } from './link-fixture.ts';

const url = (name: string, query: Record<string, string> = {}): string => `${LINK_API_PREFIX}${name}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`;
const COMMENTS = { version: 1, next: 2, threads: [{ id: 't-ada', n: 1, anchor: 'a', label: 'Hero', status: 'open', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', messages: [{ id: 'm-ada', author: { kind: 'user', name: 'Ada' }, at: '2026-06-01T00:00:00.000Z', text: 'Bigger?' }] }] };
const FILES = { 'project/index.html': '<h1>Hello</h1>', 'comments.json': JSON.stringify(COMMENTS) };

interface Shared {
  host: LinkHost;
  ada: UserRecord;
  bob: UserRecord;
  /** The Link tokens of their computers. */
  adas: string;
  bobs: string;
  bobsId: string;
  /** Ada's design. */
  art: ArtifactRow;
  share(role: ShareRole): Promise<void>;
  unshare(): Promise<void>;
  file(path: string): Promise<string>;
}

async function shared(t: TestContext, options: Parameters<typeof makeLinkHost>[0] = {}): Promise<Shared> {
  const host = await makeLinkHost({ shared: true, ...options });
  t.after(() => host.close());
  const [{ user: ada }, { user: bob }] = [await host.person('Ada'), await host.person('Bob')];
  const art = await host.artifact(ada, FILES, { type: 'design', title: 'Poster' });
  const bobs = await host.token(bob);
  return {
    host,
    ada,
    bob,
    adas: (await host.token(ada)).access,
    bobs: bobs.access,
    bobsId: bobs.id,
    art,
    share: async (role) => void (await host.catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: bob.id, role, createdBy: ada.id })),
    unshare: () => host.catalog.removeGrant(art.id, 'user', bob.id),
    file: (path) => readFile(join(host.dataDir, 'artifacts', art.id, path), 'utf8'),
  };
}

const get = (host: LinkHost, token: string, name: string, query: Record<string, string>): Promise<Response> => host.fetch(url(name, query), { token });
const manifest = async (host: LinkHost, token: string, id: string, query: Record<string, string> = {}): Promise<LinkManifest> => {
  const answer = await get(host, token, 'manifest', { id, ...query });
  assert.equal(answer.status, 200, await answer.clone().text());
  return (await answer.json()) as LinkManifest;
};
const said = async (answer: Response): Promise<{ status: number; code: string; message: string; fix?: string }> => {
  const body = (await answer.json()) as { code: string; message: string; fix?: string };
  return { status: answer.status, code: body.code, message: body.message, ...(body.fix ? { fix: body.fix } : {}) };
};
const edit = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, atomic: true, writes: [{ path: 'project/index.html', content: b64('<h1>Hi</h1>'), by: 'person' }], ...more });

test('hello says that copies of others\' artifacts can sync only on a site that takes them', async (t) => {
  const { host, bobs } = await shared(t);
  assert.equal(((await (await host.fetch(url('hello'), { token: bobs })).json()) as LinkHello).features?.shared, 1);
  const without = await makeLinkHost();
  t.after(() => without.close());
  const token = (await without.token((await without.person('Bob')).user)).access;
  assert.equal(((await (await without.fetch(url('hello'), { token })).json()) as LinkHello).features?.shared, undefined);
});

test('an artifact a person has no role on answers as one that does not exist, whatever the reason', async (t) => {
  const { host, ada, bob, bobs, art, share, unshare } = await shared(t);
  const others: Record<string, string> = { 'does not exist': 'art_doesnotexist0', 'was never shared': (await host.artifact(ada, FILES, { type: 'design' })).id };
  await share('editor');
  assert.equal((await manifest(host, bobs, art.id)).role, 'editor');
  await unshare();
  others['is shared no more'] = art.id;
  const [trashed, deleted] = [await host.artifact(ada, FILES, { type: 'design' }), await host.artifact(ada, FILES, { type: 'design' })];
  for (const { id } of [trashed, deleted]) {
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
    assert.equal((await manifest(host, bobs, id)).role, 'editor');
    await host.catalog.trashArtifact(id);
  }
  await host.catalog.deleteArtifact(deleted.id);
  Object.assign(others, { 'is in the trash': trashed.id, 'was deleted': deleted.id });

  const wants: Array<(id: string) => Promise<Response>> = [
    (id) => get(host, bobs, 'manifest', { id }),
    (id) => get(host, bobs, 'manifest', { id, change: String(art.change) }),
    (id) => get(host, bobs, 'files', { id, path: 'project/index.html' }),
    (id) => get(host, bobs, 'files', { id, path: 'nothing' }),
    (id) => get(host, bobs, 'export', { id }),
    (id) => host.call('files', bobs, edit(id)),
    (id) => host.call('files', bobs, { id, writes: 'nonsense' }),
  ];
  for (const [i, want] of wants.entries()) {
    const answers = await Promise.all(
      Object.entries(others).map(async ([why, id]) => {
        const answer = await want(id);
        return [why, answer.status, [...answer.headers].sort(), (await answer.text()).replaceAll(id, '<id>')] as const;
      }),
    );
    for (const [why, ...answer] of answers) {
      assert.equal(answer[0], 404, `${i}: one that ${why}`);
      assert.deepEqual(answer, answers[0]!.slice(1), `${i}: one that ${why}`);
    }
  }
});

test('the manifest says the role a person has now and whose the artifact is; the owner\'s says neither', async (t) => {
  const { host, adas, bobs, art, share } = await shared(t);
  const own = await manifest(host, adas, art.id);
  assert.deepEqual(Object.keys(own).sort(), ['change', 'files', 'id', 'title']);
  for (const role of ['viewer', 'commenter', 'editor'] as const) {
    await share(role);
    assert.deepEqual(await manifest(host, bobs, art.id), { ...own, role, owner: { name: 'Ada' } });
  }
});

test('a role comes from a folder, a group or an opened link as well', async (t) => {
  const { host, ada, bob, bobs, unshare } = await shared(t);
  await unshare();
  const inFolder = await host.artifact(ada, FILES, { type: 'design' });
  const folder = await host.catalog.createFolder({ name: 'Team', createdBy: ada.id });
  await host.catalog.moveArtifactToFolder(inFolder.id, folder.id);
  await host.catalog.upsertFolderGrant({ folderId: folder.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
  assert.equal((await manifest(host, bobs, inFolder.id)).role, 'editor');

  const opened = await host.artifact(ada, FILES, { type: 'design' });
  await host.catalog.setGeneralAccess(opened.id, 'link');
  const { link } = await host.catalog.createLink(opened.id, 'commenter');
  assert.equal((await get(host, bobs, 'manifest', { id: opened.id })).status, 404, 'a link nobody opened');
  await host.catalog.joinUserGuest(link.id, bob.id, 'Bob');
  assert.equal((await manifest(host, bobs, opened.id)).role, 'commenter');
  await host.catalog.setLinkEnabled(link.id, false);
  assert.equal((await get(host, bobs, 'manifest', { id: opened.id })).status, 404);

  const forGroup = await host.artifact(ada, FILES, { type: 'design' });
  await host.catalog.upsertGrant({ artifactId: forGroup.id, subjectKind: 'group', subject: 'design-team', role: 'viewer', createdBy: ada.id });
  assert.equal((await get(host, bobs, 'manifest', { id: forGroup.id })).status, 404);
  await host.catalog.setUserGroups(bob.id, 'oidc', ['design-team']);
  host.advance(11_000);
  assert.equal((await manifest(host, bobs, forGroup.id)).role, 'viewer');
});

test('with the change number it has, the manifest answers from the catalog and leaves the files alone', async (t) => {
  const { host, adas, bobs, art, share } = await shared(t);
  await share('viewer');
  const { change, files: _, ...first } = await manifest(host, bobs, art.id);
  // Whatever opens the artifact's files, its room or its folder goes through these.
  const asked: string[] = [];
  for (const name of ['manifest', 'read', 'write'] as const) {
    const original = host.services.files[name].bind(host.services.files) as (...args: unknown[]) => unknown;
    host.services.files[name] = ((...args: unknown[]) => (asked.push(name), original(...args))) as never;
  }
  for (const name of ['action', 'contentTitle', 'archive'] as const) (host.services as unknown as Record<string, unknown>)[name] = () => (asked.push(name), Promise.reject(new Error(name)));
  assert.deepEqual(await manifest(host, bobs, art.id, { change: String(change) }), { ...first, change, same: true });
  assert.deepEqual(asked, []);

  // Another number, or none that is one: the files.
  for (const other of [String(change! - 1), `0${change}`, 'x', '']) assert.ok((await manifest(host, bobs, art.id, { change: other })).files, other);
  assert.equal(asked.length, 4);
  await host.catalog.touchArtifact(art.id, { title: 'Big poster' });
  const now = await manifest(host, bobs, art.id, { change: String(change) });
  assert.equal(now.title, 'Big poster');
  assert.ok(now.files && now.change! > change!);
  // An owner's computer gets what it always got.
  assert.ok((await manifest(host, adas, art.id, { change: String(now.change) })).files);
});

test('files and the export: as the site lets the person download the artifact', async (t) => {
  const { host, adas, bobs, art, share } = await shared(t);
  const viewersCanExport = (allowed: boolean): Promise<unknown> => host.catalog.setArtifactSettings(art.id, { viewersCanExport: allowed });
  const read = async (token = bobs): Promise<number[]> => [(await get(host, token, 'files', { id: art.id, path: 'project/index.html' })).status, (await get(host, token, 'export', { id: art.id })).status];
  for (const role of ['viewer', 'commenter', 'editor'] as const) {
    await share(role);
    assert.deepEqual(await read(), [200, 200], role);
  }
  const answer = await get(host, bobs, 'files', { id: art.id, path: 'project/index.html' });
  assert.equal(await answer.text(), FILES['project/index.html']);
  await viewersCanExport(false);
  assert.deepEqual(await read(), [200, 200], 'an editor');
  await share('viewer');
  assert.deepEqual(await read(), [403, 403]);
  const refused = await said(await get(host, bobs, 'files', { id: art.id, path: 'project/index.html' }));
  assert.deepEqual([refused.code, refused.message], ['not_granted', 'The owner does not let viewers download this artifact.']);
  assert.ok((await manifest(host, bobs, art.id)).files, 'they may still see what there is');
  assert.deepEqual(await read(adas), [200, 200], 'the owner');
});

test('an export of a shared artifact asks the site\'s plugins, as its own download does', async (t) => {
  const asked: unknown[] = [];
  const plugin = {
    id: 'no-exports',
    apiVersion: 1,
    guard: ({ action, principal, artifact }: { action: string; principal: { kind: string }; artifact: { id: string } }) => {
      asked.push([action, principal.kind, artifact.id]);
      return { deny: 'Not today.' };
    },
  };
  const { host, bobs, art, share } = await shared(t, { plugins: [{ plugin }] });
  await share('editor');
  assert.equal((await get(host, bobs, 'export', { id: art.id })).status, 403);
  assert.deepEqual(asked, [['artifact.export', 'agent', art.id]]);
  assert.equal((await host.call('files', bobs, edit(art.id))).status, 200, 'an edit asks none, as on the site');
  assert.equal(asked.length, 1);
});

test('sending changes: an editor\'s, all together or none', async (t) => {
  const { host, bobs, art, share, file } = await shared(t);
  for (const role of ['viewer', 'commenter'] as const) {
    await share(role);
    const refused = await said(await host.call('files', bobs, edit(art.id)));
    assert.deepEqual([refused.status, refused.code], [403, 'not_granted']);
    assert.match(refused.message, new RegExp(role));
    assert.match(refused.fix!, /editor/);
  }
  await share('editor');
  for (const atomic of [undefined, false, 'yes']) assert.equal((await said(await host.call('files', bobs, edit(art.id, { atomic })))).status, 400, String(atomic));
  assert.equal(await file('project/index.html'), FILES['project/index.html']);

  const before = await manifest(host, bobs, art.id);
  const answer = (await (await host.call('files', bobs, edit(art.id))).json()) as LinkFilesResult;
  const now = await manifest(host, bobs, art.id);
  assert.deepEqual(answer, { results: [{ path: 'project/index.html', etag: now.files['project/index.html']!.etag }], change: { from: before.change, to: now.change } });
  assert.equal(await file('project/index.html'), '<h1>Hi</h1>');

  // One file that is not what it was: none is written.
  const late = await host.call('files', bobs, { id: art.id, atomic: true, writes: [{ path: 'project/new.html', content: b64('new'), if_match: null }, { path: 'project/index.html', content: b64('late'), if_match: before.files['project/index.html']!.etag }] });
  assert.deepEqual([late.status, ((await late.json()) as LinkFilesResult).refused], [200, true]);
  assert.deepEqual((await manifest(host, bobs, art.id)).files, now.files);
});

test('a role that is taken away, or made less, between the manifest and the changes refuses them whole', async (t) => {
  const { host, bobs, art, share, unshare, file } = await shared(t);
  await share('editor');
  const before = await manifest(host, bobs, art.id);
  await share('commenter');
  assert.equal((await said(await host.call('files', bobs, edit(art.id)))).status, 403);
  await share('editor');
  assert.equal((await host.call('files', bobs, edit(art.id, { writes: [] }))).status, 400, 'nothing to write');
  await unshare();
  assert.deepEqual(await said(await host.call('files', bobs, edit(art.id))), { status: 404, code: 'not_found', message: `No artifact ${art.id} of yours on this host.` });
  assert.equal(await file('project/index.html'), FILES['project/index.html']);
  assert.equal((await host.catalog.getArtifact(art.id))!.change, before.change);
  assert.deepEqual(host.heard['artifact-touched'], []);
});

test('a request of theirs that is cut off writes nothing and tells nobody', async (t) => {
  const { host, bobs, art, share, file } = await shared(t);
  await share('editor');
  const before = await manifest(host, bobs, art.id);
  const text = JSON.stringify(edit(art.id));
  const cut = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(Buffer.from(text.slice(0, -10))),
    pull: (controller) => controller.error(new Error('the connection is gone')),
  });
  const answer = await host.fetch(url('files'), { method: 'POST', token: bobs, body: cut, headers: { 'content-type': 'application/json' } });
  assert.ok(answer.status >= 400, String(answer.status));
  assert.equal(await file('project/index.html'), FILES['project/index.html']);
  assert.deepEqual(await manifest(host, bobs, art.id), before);
  assert.deepEqual(host.heard['artifact-touched'], []);
  assert.deepEqual((await host.catalog.listAudit({ artifactId: art.id })).filter(({ action }) => action === 'link.files'), []);
  // Sent again, whole.
  assert.equal((await host.call('files', bobs, edit(art.id))).status, 200);
});

test('changes a page of theirs could not make are refused with all that came with them', async (t) => {
  const { host, bobs, art, share, file } = await shared(t);
  await share('editor');
  const before = await manifest(host, bobs, art.id);
  const other = { path: 'project/index.html', content: b64('changed') };
  const theirs = structuredClone(COMMENTS);
  theirs.threads[0]!.messages[0]!.text = 'Smaller?';
  for (const [write, status, code, words] of [
    // Each at the start of its refusal: a computer that sent one leaves it out the next time.
    [{ path: '.artifact.json', content: b64('{}') }, 400, 'invalid_argument', /\.artifact\.json/],
    [{ path: '_agent/note.md', content: b64('hi') }, 400, 'invalid_argument', /_agent/],
    [{ path: 'history/v.json', content: b64('{}') }, 400, 'invalid_argument', /history/],
    [{ path: 'notes.md', content: b64('hi') }, 400, 'invalid_argument', /notes\.md is not a file an editor of this artifact can change/],
    [{ path: 'project/../notes.md', content: b64('hi') }, 400, 'invalid_argument', /notes\.md/],
    [{ path: 'comments.json', content: b64(JSON.stringify(theirs)) }, 422, 'invalid_comments', /not Bob's to change/],
    [{ path: '_comments/m-ada/marked.png', content: b64('png') }, 422, 'invalid_comments', /not Bob's/],
  ] as const) {
    const refused = await said(await host.call('files', bobs, { id: art.id, atomic: true, writes: [other, write] }));
    assert.deepEqual([refused.status, refused.code], [status, code], write.path);
    assert.match(refused.message, words);
    assert.ok(refused.message.startsWith(`${write.path} `), refused.message);
  }
  assert.equal(await file('project/index.html'), FILES['project/index.html']);
  assert.deepEqual(await manifest(host, bobs, art.id), before);
  assert.deepEqual((await readdir(join(host.dataDir, 'artifacts', art.id))).sort(), ['comments.json', 'project'], 'nothing is left behind');
  assert.deepEqual(host.heard['artifact-touched'], []);
  assert.deepEqual((await host.catalog.listAudit({ artifactId: art.id, actionPrefix: 'link.files' })) as unknown, []);
});

test('uploads are added and deleted, never changed', async (t) => {
  const { host, bobs, art, share } = await shared(t);
  await share('editor');
  const send = async (content: string | null): Promise<number> => (await host.call('files', bobs, { id: art.id, atomic: true, writes: [{ path: '_blobs/0123.png', content }] })).status;
  assert.equal(await send(b64('one')), 200);
  assert.equal(await send(b64('one')), 200, 'the same again');
  assert.equal(await send(b64('two')), 400);
  assert.equal(await send(null), 200);
});

test('the records of uploads and of generated media change, and are not lost', async (t) => {
  const { host, ada, bob, bobs } = await shared(t);
  const board = await host.artifact(ada, { '_blobs/0123': 'png', '_blobs/0123.json': '{"contentType":"image/png"}', '_blobs/media-provenance.json': '{"v":1,"files":{}}' });
  await host.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
  const send = async (path: string, content: string | null): Promise<number> => (await host.call('files', bobs, { id: board.id, atomic: true, writes: [{ path, content }] })).status;
  assert.equal(await send('_blobs/0123.json', b64('{"contentType":"image/webp"}')), 200);
  assert.equal(await send('_blobs/media-provenance.json', b64('{"v":1,"files":{"/_blob/0123":{}}}')), 200);
  assert.equal(await send('_blobs/media-provenance.json', null), 400);
  assert.equal(await send('_blobs/0123', b64('other')), 400);
});

test('a doc\'s uploads are deleted by whoever added them, whom the site remembers', async (t) => {
  const { host, ada, bob, bobs } = await shared(t);
  const [hers, before, his] = ['a', 'b', 'c'].map((letter) => letter.repeat(32)) as [string, string, string];
  const doc = await host.artifact(ada, { 'doc/doc.json': '{}', [`_blobs/${hers}.png`]: 'hers', [`_blobs/${before}.png`]: 'before', 'doc/.uploads.json': JSON.stringify({ [hers]: { by: ada.id, at: '2026-06-01T00:00:00.000Z' } }) }, { type: 'docs' });
  await host.catalog.upsertGrant({ artifactId: doc.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
  const send = (id: string, content: string | null): Promise<Response> => host.call('files', bobs, { id: doc.id, atomic: true, writes: [{ path: `_blobs/${id}.png`, content }] });
  for (const id of [hers, before]) {
    const refused = await said(await send(id, null));
    assert.equal(refused.status, 400);
    assert.match(refused.message, /somebody else/);
  }
  assert.equal((await send(his, b64('his'))).status, 200);
  const records = JSON.parse(await readFile(join(host.dataDir, 'artifacts', doc.id, 'doc', '.uploads.json'), 'utf8')) as Record<string, { by: string }>;
  assert.deepEqual([records[hers]!.by, records[his]!.by, Object.keys(records).length], [ada.id, bob.id, 2]);
  assert.equal((await send(his, null)).status, 200);
});

test('a comment of theirs arrives with the rest, and wakes nobody\'s agent', async (t) => {
  const { host, ada, adas, bobs, art, share, file } = await shared(t);
  await share('editor');
  const comments = structuredClone(COMMENTS);
  comments.threads[0]!.messages.push({ id: 'm-bob', author: { kind: 'user', name: 'Bob' }, at: '2026-06-01T01:00:00.000Z', text: '@Claude make it bigger', to: ['Claude'] } as never);
  const answer = await host.call('files', bobs, { id: art.id, atomic: true, writes: [{ path: 'comments.json', content: b64(JSON.stringify(comments)), by: 'person' }, { path: '_comments/m-bob/marked.png', content: b64('png'), by: 'person' }] });
  assert.equal(answer.status, 200, await answer.clone().text());
  assert.deepEqual(JSON.parse(await file('comments.json')), comments);
  await until(async () => (await host.catalog.listOutbox(ada.id)).length === 1);
  const told = (await (await host.fetch(url('changes', { since: '0' }), { token: adas })).json()) as LinkChanges;
  assert.ok(told.events.every(({ type }) => type === 'files'), JSON.stringify(told.events));
});

test('who changed it: the person, or their agent, in the versions, the audit log and what the owner\'s computers hear', async (t) => {
  const { host, ada, bob, bobs, bobsId, art, share } = await shared(t);
  await share('editor');
  const writes = [{ path: 'project/index.html', content: b64('<h1>Hi</h1>'), by: 'person' }, { path: 'project/a.css', content: b64('a{}'), by: 'agent' }, { path: 'project/b.css', content: b64('b{}') }];
  assert.equal((await host.call('files', bobs, { id: art.id, atomic: true, writes })).status, 200);
  assert.deepEqual(host.actions.map(({ name, args }) => [name.split('.').pop(), args]), [
    ['start', {}],
    ['record', { paths: ['project/index.html'], author: { id: bob.id, name: 'Bob', kind: 'person' } }],
    ['record', { paths: ['project/a.css', 'project/b.css'], author: { id: bobsId, name: 'test (Bob)' } }],
  ]);
  assert.deepEqual(host.heard['artifact-touched'], [{ id: art.id, author: 'Bob', paths: writes.map(({ path }) => path) }]);
  await until(async () => (await host.catalog.listOutbox(ada.id)).length === 1);
  const [event] = await host.catalog.listOutbox(ada.id);
  assert.deepEqual([event!.kind, (event!.payload as { author: string }).author], ['files', 'Bob']);
  const [entry] = await host.catalog.listAudit({ artifactId: art.id, actionPrefix: 'link.files' });
  assert.deepEqual([entry!.actorKind, entry!.actorId, entry!.detail], ['agent', bobsId, { user: bob.id, by: 'both', count: 3, paths: writes.map(({ path }) => path) }]);
  assert.ok(!JSON.stringify([host.actions, entry]).includes(ada.id), 'the owner is named nowhere');
});

test('what the person\'s own computers hear names no artifact of others, and every other route is the owner\'s', async (t) => {
  const { host, adas, bobs, art, share, file } = await shared(t);
  await share('editor');
  await host.call('files', bobs, edit(art.id));
  await host.call('files', adas, edit(art.id));
  const heard = (await (await host.fetch(url('changes', { since: '0' }), { token: bobs })).json()) as LinkChanges;
  assert.ok(!JSON.stringify(heard).includes(art.id));
  assert.deepEqual(((await (await host.fetch(url('artifacts'), { token: bobs })).json()) as { artifacts: unknown[] }).artifacts, []);

  const actions = host.actions.length;
  for (const [name, body] of [
    ['call', { action: 'context' }],
    ['rename', { title: 'Mine' }],
    ['unpublish', {}],
    ['capabilities', { capabilities: {} }],
  ] as const) {
    const refused = await said(await host.call(name, bobs, { id: art.id, ...body }));
    assert.ok(refused.code === 'not_found' && refused.status === 404, `${name}: ${JSON.stringify(refused)}`);
  }
  await host.call('agents', bobs, { agents: [{ id: art.id, open: true }] });
  assert.equal(await host.catalog.agentOf(art.id), undefined);
  assert.equal(host.actions.length, actions);
  assert.equal((await host.catalog.getArtifact(art.id))!.title, 'Poster');
  assert.equal(await file('project/index.html'), '<h1>Hi</h1>');
});

test('an admin of the site keeps a copy as an editor does', async (t) => {
  const { host, bob, bobs, art } = await shared(t);
  await host.catalog.setSiteRole(bob.id, 'admin');
  assert.equal((await manifest(host, bobs, art.id)).role, 'editor');
  assert.equal((await said(await host.call('files', bobs, { id: art.id, atomic: true, writes: [{ path: 'notes.md', content: b64('hi') }] }))).status, 400);
  assert.equal((await said(await host.call('rename', bobs, { id: art.id, title: 'Mine' }))).status, 404);
  await host.catalog.trashArtifact(art.id);
  assert.equal((await get(host, bobs, 'manifest', { id: art.id })).status, 404);
});

test('the owner\'s requests ask the catalog no more than before, and answer the same', async (t) => {
  const run = async (shares: boolean): Promise<{ counts: number[]; answers: unknown[] }> => {
    const host = await makeLinkHost({ shared: shares });
    t.after(() => host.close());
    const { user: ada } = await host.person('Ada');
    const { access } = await host.token(ada);
    const art = await host.artifact(ada, FILES, { type: 'design' });
    let count = 0;
    const driver = host.catalog.driver as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of ['all', 'get', 'run', 'batch']) {
      const original = driver[name]!.bind(driver);
      driver[name] = (...args) => (count++, original(...args));
    }
    const [counts, answers]: [number[], unknown[]] = [[], []];
    for (const send of [
      () => get(host, access, 'manifest', { id: art.id }),
      () => get(host, access, 'manifest', { id: art.id, change: String(art.change) }),
      () => get(host, access, 'files', { id: art.id, path: 'project/index.html' }),
      () => get(host, access, 'export', { id: art.id }),
      () => host.call('files', access, edit(art.id)),
      () => host.call('files', access, { id: art.id, writes: [{ path: 'notes.md', content: b64('hi') }] }),
      () => get(host, access, 'manifest', { id: 'art_doesnotexist0' }),
    ]) {
      count = 0;
      const answer = await send();
      answers.push([answer.status, (await answer.text()).replaceAll(art.id, '<id>')]);
      counts.push(count);
    }
    return { counts, answers };
  };
  assert.deepEqual(await run(true), await run(false));
});
