/** What of a copy's `comments.json` its person may send to an artifact somebody else owns, and which of its files. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editorWrites, refusedPath } from '../src/replica/editor-paths.ts';
import { commentsAsTheirs, isMine, messagesIn, type TheirsOptions } from '../src/replica/own-comments.ts';
import type { TypeInfo } from '../src/types.ts';

type Json = Record<string, any>;
const ME = { id: 'u_kim', name: 'Kim' };
const HERE = { kind: 'user', name: 'kim at home', principal: 'local' };
const KIM = { kind: 'user', name: 'Kim', principal: 'u_kim' };
const ADA = { kind: 'user', name: 'Ada', principal: 'u_ada' };
const AGENT = { kind: 'agent', name: 'Agent' };
const said = (id: string, author: Json, text = id, more: Json = {}): Json => ({ id, author, text, at: 'then', ...more });
const thread = (id: string, messages: Json[], more: Json = {}): Json => ({ id, n: 1, anchor: 'p1', status: 'open', messages, ...more });
const file = (...threads: Json[]): Uint8Array => Buffer.from(JSON.stringify({ version: 1, next: 9, threads }));
const joined = (options: Omit<TheirsOptions, 'me'>): Json[] => (JSON.parse(Buffer.from(commentsAsTheirs({ ...options, me: ME })!).toString('utf8')) as Json).threads;

test('what a person wrote here has their name on the site; an agent’s and everybody else’s keep theirs', () => {
  const base = file(thread('t1', [said('m1', ADA)]));
  const here = file(thread('t1', [said('m1', ADA), said('m2', HERE, 'mine', { assignee: 'kim at home', to: ['kim at home', 'Ada'] }), said('m3', AGENT)]));
  const [one] = joined({ base, here, site: base });
  assert.deepEqual(one!.messages, [said('m1', ADA), { ...said('m2', KIM, 'mine'), assignee: 'Kim', to: ['Kim', 'Ada'] }, said('m3', AGENT)]);
  // Without an id in the page here, none is made up.
  assert.deepEqual(joined({ base, here: file(thread('t1', [said('m1', ADA), said('m2', { kind: 'user', name: 'kim at home' })])), site: base })[0]!.messages[1].author, { kind: 'user', name: 'Kim' });
});

test('nothing to change gives the same bytes, and a file nobody can read is left to the join', () => {
  const base = file(thread('t1', [said('m1', ADA), said('m2', KIM)]));
  assert.equal(commentsAsTheirs({ base, here: base, site: base, me: ME }), base);
  const torn = Buffer.from('{"threads": [');
  assert.equal(commentsAsTheirs({ base, here: torn, site: base, me: ME }), torn);
  assert.equal(commentsAsTheirs({ base, here: undefined, site: base, me: ME }), undefined);
});

test('somebody else’s message stays as it was, whatever was done to it here; one’s own may change', () => {
  const base = file(thread('t1', [said('m1', ADA, 'hers'), said('m2', KIM, 'his'), said('m3', AGENT, 'done')]));
  const here = file(thread('t1', [said('m1', ADA, 'not hers', { editedAt: 'now' }), said('m2', KIM, 'his, edited', { editedAt: 'now' }), said('m3', AGENT, 'not done')]));
  assert.deepEqual(joined({ base, here, site: base })[0]!.messages, [said('m1', ADA, 'hers'), said('m2', KIM, 'his, edited', { editedAt: 'now' }), said('m3', AGENT, 'done')]);
});

test('a reaction and a resolved thread get this person’s name; other people’s reactions neither come nor go', () => {
  const heart = (author: Json): Json => ({ emoji: 'heart', author, at: 'then' });
  const base = file(thread('t1', [said('m1', ADA, 'x', { reactions: [heart(ADA), heart(KIM)] })]));
  const more = file(thread('t1', [said('m1', ADA, 'x', { reactions: [{ emoji: 'up', author: HERE, at: 'now' }] })], { status: 'resolved', resolvedBy: HERE }));
  const [one] = joined({ base, here: more, site: base });
  assert.deepEqual(one!.messages[0].reactions, [heart(ADA), { emoji: 'up', author: KIM, at: 'now' }], 'theirs is taken off, hers is not');
  assert.deepEqual(one!.resolvedBy, KIM);
  // Resolved by the agent here: it says so.
  assert.deepEqual(joined({ base, here: file(thread('t1', [said('m1', ADA)], { resolvedBy: AGENT })), site: base })[0]!.resolvedBy, AGENT);
});

test('what they deleted there does not come back with a change made here', () => {
  const base = file(thread('t1', [said('m1', ADA), said('m2', ADA)]), thread('t2', [said('m4', ADA)]));
  const here = file(thread('t1', [said('m1', ADA), said('m2', ADA), said('m3', HERE)]), thread('t2', [said('m4', ADA)]));
  const site = file(thread('t1', [said('m1', ADA)]));
  assert.deepEqual(joined({ base, here, site }).map((one) => one.messages.map((message: Json) => message.id)), [['m1', 'm3']]);
  // What both last agreed on is not kept: hers are known by their name.
  assert.deepEqual(joined({ base: undefined, here, site, lost: { localName: 'kim at home' } }).map((one) => one.messages.map((message: Json) => message.id)), [['m1', 'm3']]);
});

test('strictly: other people’s threads are where they were and as they were, and only the words of one’s own change', () => {
  const base = file(thread('t1', [said('m1', ADA), said('m2', KIM), said('m3', ADA)], { label: 'Top' }), thread('t2', [said('m4', ADA)]), thread('t3', [said('m5', KIM)]));
  const here = file(thread('t1', [said('m1', ADA), said('m2', KIM, 'new words', { extra: 1 }), said('m6', HERE)], { label: 'Moved', anchor: 'p9', status: 'resolved', resolvedBy: HERE, agent: { state: 'done' } }));
  const out = joined({ base, here, site: base, strict: true });
  assert.deepEqual(out.map((one) => one.id), ['t1', 't2'], 'one’s own thread may go');
  assert.deepEqual([out[0]!.label, out[0]!.anchor, out[0]!.agent, out[0]!.status, out[0]!.resolvedBy], ['Top', 'p1', undefined, 'resolved', KIM]);
  assert.deepEqual(out[0]!.messages, [said('m1', ADA), said('m2', KIM, 'new words'), said('m3', ADA), said('m6', KIM)]);
});

test('joined twice, it is the same', () => {
  const base = file(thread('t1', [said('m1', ADA)]));
  const here = file(thread('t1', [said('m1', ADA, 'x', { reactions: [{ emoji: 'up', author: HERE, at: 'now' }] }), said('m2', HERE)], { resolvedBy: HERE }));
  const once = commentsAsTheirs({ base, here, site: base, me: ME })!;
  assert.deepEqual(Buffer.from(commentsAsTheirs({ base, here: once, site: once, me: ME })!).toString('utf8'), Buffer.from(once).toString('utf8'));
  assert.deepEqual(messagesIn(once, ME), ['m2']);
});

test('one’s own is known by the name and, where there is one, the id', () => {
  assert.deepEqual([KIM, { kind: 'user', name: 'Kim' }, { ...KIM, principal: 'u_other' }, { ...KIM, kind: 'agent' }, ADA, null].map((author) => isMine(author, ME)), [true, true, false, false, false, false]);
});

const type = (id: string, store?: string, scope = 'builtin'): TypeInfo => ({ id, scope, ...(store ? { store } : {}) }) as unknown as TypeInfo;
const writes = (of: TypeInfo | null, paths: string[]): string[] => paths.filter((path) => editorWrites(path, of));

test('the files an editor’s page could write, by type', () => {
  const always = ['comments.json', '_comments/m1/marked.png', '_comments/m1/thumb.webp', '_blobs/a.png'];
  const never = ['_comments/m1/other.txt', '_blobs/a/b.png', '_blobs/.x', '_agent/notes.md', '.hidden', 'a/.hidden/b', 'SKILL.md', 'history/1.json', 'Node_Modules/x', 'x.lock', `${'a'.repeat(513)}`, 'db/one.json', 'db/a/../b.json'];
  assert.deepEqual(writes(type('page'), [...always, ...never, 'index.html', 'a/b.css', 'db/a/b.json', 'project/x']), [...always, 'index.html', 'a/b.css', 'db/a/b.json', 'project/x']);
  assert.deepEqual(writes(type('slides', 'files'), [...always, ...never, 'index.html', 'project/deck.html', 'project/.x', 'db/a/b.json', 'doc/doc.json']), [...always, 'project/deck.html']);
  assert.deepEqual(writes(type('whiteboard', 'db'), [...always, ...never, 'project/a', 'db/a/b.json']), [...always, 'project/a', 'db/a/b.json']);
  assert.deepEqual(writes(type('docs', 'doc'), [...always, ...never, 'doc/doc.json', 'doc/.people.json', 'sheet/edits.jsonl']), [...always, 'doc/doc.json', 'doc/.people.json']);
  assert.deepEqual(writes(type('sheets', 'workbook'), [...always, ...never, 'sheet/edits.jsonl', 'doc/doc.json']), [...always, 'sheet/edits.jsonl']);
  // Of a type published to the site, the page itself is the type's.
  assert.deepEqual(writes(type('my-type', undefined, 'user'), [...always, ...never, 'index.html', 'sub/index.html', 'artifact-type/x', 'data.json']), [...always, 'sub/index.html', 'data.json']);
  assert.deepEqual(writes(null, ['index.html', 'data.json']), ['data.json']);
});

test('the file a refusal is about is one that was sent, the longest that fits', () => {
  const sent = ['a', 'a b', 'db/x/y.json'];
  assert.equal(refusedPath('a b is not a file an editor of this artifact can change.', sent), 'a b');
  assert.equal(refusedPath('db/x/y.json is a document its page lets no editor write.', sent), 'db/x/y.json');
  assert.equal(refusedPath('The request has no writes.', sent), undefined);
});
