/**
 * What the computer of an editor, who does not own the artifact, pushes to a real room: for the tests of both hosts, as
 * `store-pushes.ts`. Bob's copy is an artifact of Ada's here, so that what he makes in it has another person's id, as in a
 * copy of his own, where he is its owner.
 */

import assert from 'node:assert/strict';
import { act, b64, DOC, etag, joined, ok, pair, push, settled, shared, textOf, until, untouched, WORKBOOK, type Files, type Json, type PushCase, type PushHost, type PushSite } from './store-pushes.ts';

const json = (content: string | undefined): Json => JSON.parse(textOf(content!));
const asPerson = (writes: Json[]): Json[] => writes.map((write) => ({ ...write, by: 'person' }));
const refusal = async (site: PushSite, writes: Json[], more?: Json): Promise<unknown[]> => {
  const { status, body } = await push(site.bob, writes, more);
  assert.ok(body.message, JSON.stringify(body));
  return [status, body.code];
};

/** Whether a merge of a doc's files takes what the site has now, for a computer that sent `sent`: nothing is left to send. */
async function comesHome(host: PushHost, site: PushSite, sent: Files): Promise<void> {
  const only = (files: Files): Files => Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith('doc/')));
  const now = only(await shared(site));
  const { files, conflicts } = await host.merge('doc', { base: only(sent), mine: only(sent), site: now });
  assert.deepEqual(conflicts, []);
  assert.deepEqual(files, now);
}

const THREAD = { anchor: 'x', label: 'Hero', status: 'open', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' };
const message = (id: string, name: string, text: string): Json => ({ id, author: { kind: 'user', name }, at: '2026-06-01T00:00:00.000Z', text });
const COMMENTS = { version: 1, next: 2, threads: [{ id: 't-ada', n: 1, ...THREAD, messages: [message('m-ada', 'Ada', 'Bigger?')] }] };
const BOARD = { 'db/board/meta.json': b64('{"v":1,"title":"Board","order":[]}'), 'comments.json': b64(JSON.stringify(COMMENTS)) };

export const EDITOR_PUSHES: PushCase[] = [
  {
    what: 'a doc joined at home arrives as theirs, and what the site made of it comes home',
    async run(host) {
      const both = await pair(host, DOC);
      const { site } = both;
      await site.bob.share('editor');
      const main = DOC.main(both.base);
      const tab = main.slice('doc/tabs/'.length, -'.json'.length);
      const suggest = (at: PushSite, text: string): Promise<Json> =>
        act(at, 'update', { call: { ref: { object: 'node', id: tab }, payload: { suggest: true, ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: text } } }] } } });
      const owners = (await suggest(site, 'Ada proposes this')).suggestId as string;
      assert.ok(owners);
      both.home = await host.make('docs', await shared(site));
      both.base = await shared(site);
      await DOC.write(both.home, 'Written at home');
      const his = (await suggest(both.home, 'Bob proposes this')).suggestId as string;
      assert.ok(his);
      const { files, writes } = await joined(host, DOC, both);
      const before = json((await site.files())[main]).suggestions;
      const heard = await site.connect();
      const told = site.touched().length;
      ok(await push(site.bob, asPerson(writes)));

      const now = await site.files();
      const { suggestions } = json(now[main]);
      assert.deepEqual(suggestions[owners], before[owners], 'whose it was');
      assert.deepEqual([suggestions[his].by, suggestions[his].via], [site.bob.id, 'agent']);
      const people = json(now['doc/.people.json']);
      assert.equal(people[site.bob.id], 'Bob');
      assert.ok(Object.values(people).includes(host.owner));
      await until(() => heard().includes('Written at home') || heard().includes('"kind":"tab"'), 'the page hears it');
      const [version] = ok(await site.page('_api/doc/history', { tab })).versions as Json[];
      assert.deepEqual([version!.by, version!.user], ['human', site.bob.id]);
      assert.deepEqual(site.touched().slice(told).map(({ author, from }) => ({ author, from })), [{ author: 'Bob', from: undefined }]);
      await comesHome(host, site, files);

      // Nobody's names come from a computer but its person's own.
      const names = b64(JSON.stringify({ ...people, [site.bob.id]: 'Ada', usr_else: 'Somebody' }));
      ok(await push(site.bob, [{ path: 'doc/.people.json', if_match: etag(now['doc/.people.json']), content: names }]));
      assert.deepEqual(json((await site.files())['doc/.people.json']), people);
    },
  },
  {
    what: 'a tab they deleted in a doc is deleted by them, and one they brought back is brought back by them',
    async run(host) {
      const { site } = await pair(host, DOC);
      await site.bob.share('editor');
      const now = await site.files();
      const main = DOC.main(now);
      const manifest = json(now['doc/doc.json']);
      const gone = { ...manifest.tabs[0], id: 'gone', title: 'Gone', deletedAt: '2026-06-01T00:00:00.000Z', by: { id: 'local', name: 'Somebody' } };
      const writes = [
        { path: 'doc/doc.json', if_match: etag(now['doc/doc.json']), content: b64(JSON.stringify({ ...manifest, deleted: { gone } })) },
        { path: 'doc/tabs/.deleted/gone.json', if_match: null, content: now[main]! },
      ];
      ok(await push(site.bob, asPerson(writes)));
      const then = (await site.files())['doc/doc.json'];
      assert.deepEqual(json(then).deleted.gone, { ...gone, by: { id: site.bob.id, name: 'Bob' } });

      const [tab] = Object.keys(manifest.tabs) as [string];
      const back = { at: '2026-06-02T00:00:00.000Z', by: { id: 'local', name: 'Somebody' } };
      ok(await push(site.bob, asPerson([{ path: 'doc/doc.json', if_match: etag(then), content: b64(JSON.stringify({ ...json(then), restored: { [tab]: back } })) }])));
      assert.deepEqual(json((await site.files())['doc/doc.json']).restored, { [tab]: { ...back, by: { id: site.bob.id, name: 'Bob' } } });
    },
  },
  {
    what: 'only its owner locks a doc: a locked one takes nothing, and a lock from a copy is refused',
    async run(host) {
      const both = await pair(host, DOC);
      const { site, home } = both;
      await site.bob.share('editor');
      await DOC.write(home, 'Written at home');
      const { writes } = await joined(host, DOC, both);
      const lock = { by: 'usr_ada', at: '2026-06-01T00:00:00.000Z' };
      const withLock = (files: Files, locked: unknown): Json => ({ path: 'doc/doc.json', if_match: etag(files['doc/doc.json']), content: b64(`${JSON.stringify({ ...json(files['doc/doc.json']), locked }, null, 2)}\n`) });
      const open = await site.files();
      await untouched(site, async () => {
        const answer = await push(site.bob, [...writes.filter(({ path }) => path !== 'doc/doc.json'), withLock(open, lock)]);
        assert.deepEqual([answer.status, answer.body.code], [422, 'invalid_store'], JSON.stringify(answer.body));
        assert.match(answer.body.message, /owner/);
      });
      const session = ok(await site.page('_api/doc/session', { client: 'owner' }));
      const locked = ok(await site.page('_api/doc/call', { client: 'owner', sess: session.sess, opId: 'lock', member: { verb: 'update', ref: { object: 'project', id: session.project.id }, payload: { kind: 'patch', patch: [{ op: 'set', path: ['locked'], value: {} }] } } }));
      assert.equal(locked.verdict, 'allow', JSON.stringify(locked));
      const now = await site.files();
      await untouched(site, async () => {
        assert.deepEqual(await refusal(site, writes.filter(({ path }) => path !== 'doc/doc.json')), [423, 'locked']);
        assert.deepEqual(await refusal(site, [withLock(now, undefined)]), [423, 'locked'], 'the lock taken off');
      });
    },
  },
  {
    what: 'a workbook joined at home arrives as theirs, and what the site made of it comes home',
    async run(host) {
      const both = await pair(host, WORKBOOK);
      const { site, home } = both;
      const path = 'sheet/edits.jsonl';
      await site.bob.share('editor');
      await WORKBOOK.write(home, 'His agent wrote');
      await WORKBOOK.type_(home, 'Typed at home');
      await WORKBOOK.write(site, 'Written on the site');
      const heard = await site.connect();
      const { writes } = await joined(host, WORKBOOK, both);
      const had = textOf((await site.files())[path]!);
      ok(await push(site.bob, asPerson(writes)));
      const log = textOf((await site.files())[path]!);
      assert.ok(log.startsWith(had), 'what was there stays as it was');
      const added = log.slice(had.length).trim().split('\n').map((line) => JSON.parse(line) as Json);
      const [agents, typed] = [added.find((edit) => JSON.stringify(edit.ops).includes('His agent wrote')), added.find((edit) => JSON.stringify(edit.ops).includes('Typed at home'))];
      assert.equal(agents!.by, 'agent');
      assert.equal(typed!.by, site.bob.id);
      await until(() => heard().includes('Typed at home'), 'the page hears it');
      // The computer takes the log as the site has it, and types on.
      const base = await shared(site);
      const later = await host.make('sheets', base);
      await WORKBOOK.type_(later, 'Typed meanwhile');
      const next = await joined(host, WORKBOOK, { site, home: later, base });
      ok(await push(site.bob, asPerson(next.writes)));
      const all = textOf((await site.files())[path]!);
      for (const text of ['His agent wrote', 'Typed at home', 'Written on the site', 'Typed meanwhile']) assert.equal(all.split(text).length, 2, text);
      await WORKBOOK.type_(site, 'Typed after');
    },
  },
  {
    what: 'comments: theirs arrive in the open page, and nobody else\'s changes',
    async run(host) {
      const site = await host.make('whiteboard', BOARD);
      await site.bob.share('editor');
      const heard = await site.connect();
      const now = (await site.files())['comments.json'];
      const change = (edit: (file: Json) => void): Json => {
        const file = json(now);
        edit(file);
        return { path: 'comments.json', if_match: etag(now), content: b64(JSON.stringify(file)), by: 'person' };
      };
      await untouched(site, async () => {
        const beside = { path: 'db/elements/n1.json', if_match: null, content: b64('{"kind":"sticky"}') };
        for (const edit of [
          (file: Json) => void (file.threads[0].messages[0].text = 'Smaller?'),
          (file: Json) => void file.threads[0].messages.push(message('m-new', 'Ada', 'Approved')),
          (file: Json) => void Object.assign(file.threads[0], { status: 'resolved', resolvedAt: THREAD.createdAt, resolvedBy: { kind: 'user', name: 'Ada' } }),
        ]) assert.deepEqual(await refusal(site, [beside, change(edit)]), [422, 'invalid_comments']);
      });
      ok(await push(site.bob, [change((file) => void file.threads[0].messages.push(message('m-bob', 'Bob', 'From the train')))]));
      await until(() => heard().includes('From the train') || heard().includes('comments'), 'the page hears it');
      const { threads } = ok(await site.page('_api/comments')) as { threads: Json[] };
      assert.deepEqual(threads[0]!.messages.map(({ author, text }: Json) => [author.name, text]), [['Ada', 'Bigger?'], ['Bob', 'From the train']]);
    },
  },
  {
    what: 'a board\'s versions name the person or their agent',
    async run(host) {
      const site = await host.make('whiteboard', BOARD);
      await site.bob.share('editor');
      const sticky = (text: string): string => b64(JSON.stringify({ kind: 'sticky', text }));
      ok(await push(site.bob, [{ path: 'db/elements/n1.json', if_match: null, content: sticky('one'), by: 'person' }, { path: 'db/elements/n2.json', if_match: null, content: sticky('two'), by: 'agent' }]));
      const { versions } = ok(await site.link('call', { action: 'open-artifacts.history.list', args: {} })) as { versions: Json[] };
      const by = versions.map((version) => [JSON.stringify(version).includes('Bob\'s laptop'), JSON.stringify(version).includes('"Bob"')]);
      assert.deepEqual(by.slice(0, 2), [[true, false], [false, true]], JSON.stringify(versions).slice(0, 900));
      assert.ok(versions.length >= 3, 'the board as it was comes first');
    },
  },
  {
    what: 'a role that is gone, or less, refuses all of it; with it back the same request goes through',
    async run(host) {
      const both = await pair(host, DOC);
      const { site, home } = both;
      await DOC.write(home, 'Written at home');
      const { writes } = await joined(host, DOC, both);
      const nobody = await site.bob.manifest();
      assert.deepEqual([nobody.status, nobody.body.code], [404, 'not_found']);
      await site.bob.share('editor');
      assert.equal(ok(await site.bob.manifest()).role, 'editor');
      await untouched(site, async () => {
        await site.bob.share(null);
        assert.deepEqual(await refusal(site, writes), [404, 'not_found']);
        await site.bob.share('viewer');
        assert.deepEqual(await refusal(site, writes), [403, 'not_granted']);
        await site.bob.share('editor');
        assert.deepEqual(await refusal(site, writes, {}), [400, 'invalid_argument'], 'only an atomic request');
      });
      ok(await push(site.bob, writes));
    },
  },
  {
    what: 'the manifest of an artifact that has not changed is the catalog\'s answer: its room and its folder are left alone',
    async run(host) {
      const site = await host.make('whiteboard', BOARD);
      await site.bob.share('viewer');
      const { change } = await settled(site);
      const { files, ...first } = ok(await site.bob.manifest());
      assert.ok(files['comments.json']);
      const before = site.reached();
      assert.ok(before > 0, 'the files are read there');
      for (let i = 0; i < 3; i++) assert.deepEqual(ok(await site.bob.manifest(`&change=${change}`)), { ...first, same: true });
      assert.deepEqual([first.role, first.owner, first.change], ['viewer', { name: host.owner }, change]);
      await site.bob.share(null);
      assert.equal((await site.bob.manifest(`&change=${change}`)).status, 404);
      assert.equal(site.reached(), before);
      await site.bob.share('viewer');
      assert.ok(ok(await site.bob.manifest(`&change=${change - 1}`)).files);
      assert.ok(site.reached() > before);
    },
  },
];

/** A page artifact whose owner alone writes its settings. */
export const RULED_PAGE = {
  '.artifact.json': (id: string): string => JSON.stringify({ type: 'page', id, capabilities: { db: { rules: [{ path: 'data/settings', read: 'view', write: 'owner' }] }, comments: true } }),
  'index.html': '<!doctype html><title>Poll</title>',
  'db/data/settings.json': '{"open":true}',
};

/** What Bob's computer writes in {@link RULED_PAGE}: its files, and the documents its `db` rules let an editor write. */
export async function assertRulesHold(page: { write(writes: Json[]): Promise<Json[]>; manifest(): Promise<Record<string, { etag: string }>>; ids: { bob: string; ada: string } }): Promise<void> {
  const { bob, ada } = page.ids;
  const before = await page.manifest();
  const fine = { path: 'db/data/votes.json', content: b64('{"n":1}') };
  for (const [path, words] of [
    ['db/data/settings.json', /lets no editor write/],
    [`db/data/users/${ada}/draft.json`, /lets no editor write/],
    ['db/data/users/local/draft.json', /lets no editor write/],
    ['db/data.json', /not a file an editor/],
    ['SKILL.md', /not a file an editor/],
    ['.artifact.json', /\.artifact\.json/],
  ] as const) {
    await assert.rejects(page.write([fine, { path, content: b64('{}') }]), (error: { code?: string; message: string }) => error.code === 'invalid_argument' && words.test(error.message) && error.message.includes(path), path);
    await assert.rejects(page.write([fine, { path, content: null }]), { code: 'invalid_argument' }, `${path}, deleted`);
  }
  assert.deepEqual(await page.manifest(), before);
  const paths = ['db/data/votes.json', `db/data/users/${bob}/draft.json`, 'index.html', 'img/a.svg'];
  const results = await page.write(paths.map((path) => ({ path, content: b64(path.endsWith('.json') ? '{"n":1}' : '<p>Hi</p>') })));
  assert.deepEqual(results.map(({ path, conflict }) => [path, conflict]), paths.map((path) => [path, undefined]));
  const after = await page.manifest();
  for (const path of paths) assert.ok(after[path], path);
}
