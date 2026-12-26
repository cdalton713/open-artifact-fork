/** What an editor who does not own an artifact can send from their computer, file by file and comment by comment. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TYPES } from '../../type-server/src/types.ts';
import { BUILT_IN_STORES, commentPictureRefusal, commentsRefusal, editorPathRefusal, isBuiltIn } from '../src/node/editor-writes.ts';

type Json = Record<string, any>;
const AT = '2026-06-01T10:00:00.000Z';
const LATER = '2026-06-02T10:00:00.000Z';
const BOB = { id: 'usr_bob', name: 'Bob', type: 'design' };
const ada = { kind: 'user', name: 'Ada' };
const bob = { kind: 'user', name: 'Bob' };
const cleo = { kind: 'user', name: 'Cleo' };
const agent = { kind: 'agent', name: 'Claude' };

test('the stores of the built-in types are the type server\'s', () => {
  assert.deepEqual(BUILT_IN_STORES, Object.fromEntries(Object.values(TYPES).map(({ name, store }) => [name, store ?? 'files'])));
  assert.equal(isBuiltIn('page'), false);
  assert.equal(isBuiltIn('constructor'), false);
});

test('paths: what an editor\'s page writes, by type', () => {
  const may: Record<string, string[]> = {
    design: ['project/index.html', 'project/img/a.png', 'comments.json', '_blobs/0123abcd.png', '_comments/m-1/marked.png'],
    whiteboard: ['project/index.html', 'db/elements/n1.json', '_blobs/0123', '_blobs/0123.json'],
    docs: ['doc/doc.json', 'doc/tabs/a.json', '_blobs/0123.png'],
    sheets: ['sheet/edits.jsonl'],
    page: ['index.html', 'img/a.png', 'artifact-type/a.js', 'db/tasks/a.json', 'comments.json'],
    'my-type': ['notes.md', 'img/a.png', 'db/tasks/a.json'],
  };
  const mayNot: Record<string, string[]> = {
    design: ['index.html', '.artifact.json', '_agent/a.txt', 'history/v1.json', 'project', 'project/.git/config', 'project/a/.env', 'db/elements/n1.json', 'Project/a.html', 'Comments.json', '_blobs/a/b', '_blobs/.hidden', '_blobs', `project/${'a'.repeat(520)}`],
    whiteboard: ['db/elements.json', 'db/elements/n1.txt', 'db/elements/n 1.json', 'db/elements/ñ.json', 'db//n1.json', 'db/elements/a/b.json', 'db/elements/...json', 'connectors.json'],
    docs: ['db/elements/n1.json', 'notes.md'],
    page: ['SKILL.md', 'Skill.md', '.env', 'a/.env', '_drafts/a', 'DB/tasks/a.json', 'History/a.json', 'node_modules/a.js', 'Comments.json', 'a.LOCK', 'doc/doc.json', 'ﬁles/../.x', 'db/data/tasks/a.json', 'db/tasks.json'],
    'my-type': ['index.html', 'INDEX.html', 'artifact-type/a.js', 'Artifact-Type/a.js', 'skill.md'],
  };
  for (const [type, paths] of Object.entries(may)) for (const path of paths) assert.equal(editorPathRefusal(path, type), null, `${type}: ${path}`);
  for (const [type, paths] of Object.entries(mayNot)) for (const path of paths) assert.equal(typeof editorPathRefusal(path, type), 'string', `${type}: ${path}`);
});

const message = (id: string, author: Json, text: string, more: Json = {}): Json => ({ id, author, at: AT, text, ...more });
const drawing = (more: Json = {}): Json => ({ version: 1, space: { kind: 'slide', unit: 'px', width: 1600, height: 900 }, frame: { x: 0, y: 0, w: 640, h: 360 }, marks: [{ kind: 'rect', color: '#e03131', x1: 0, y1: 0, x2: 120, y2: 70, width: 4 }], capturedAt: AT, ...more });
const thread = (id: string, messages: Json[], more: Json = {}): Json => ({ id, anchor: 'project/index.html#hero', label: 'Hero', status: 'open', createdAt: AT, updatedAt: AT, messages, ...more });
const file = (threads: Json[], more: Json = {}): Json => ({ version: 1, next: 10, threads, ...more });

const site = (): Json =>
  file([
    thread('t-ada', [message('m-ada', ada, 'Bigger?', { to: ['Bob'], reactions: [{ emoji: '+1', author: cleo, at: AT }] }), message('m-bob', bob, 'Sure'), message('m-agent', agent, 'Done')], { n: 1, location: { x: 1 } }),
    thread('t-done', [message('m-cleo', cleo, 'Old')], { n: 2, status: 'resolved', resolvedAt: AT, resolvedBy: cleo }),
  ]);

/** The site's comments with a change, and whether this person may send it. */
const sent = (change: (comments: Json) => void, from = site()): string | null => {
  const after = structuredClone(from);
  change(after);
  return commentsRefusal(JSON.stringify(from), JSON.stringify(after), BOB);
};
const at = (comments: Json, id: string): Json => comments.threads.find((one: Json) => one.id === id);
const said = (comments: Json, id: string): Json => comments.threads.flatMap((one: Json) => one.messages).find((one: Json) => one.id === id);

const ALLOWED: Record<string, (comments: Json) => void> = {
  'nothing changed': () => undefined,
  'the same file with its keys in another order': (c) => {
    c.threads[0] = Object.fromEntries(Object.entries(c.threads[0]).reverse());
  },
  'a reply of theirs': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, 'And now?')),
  'a reply of an agent': (c) => void at(c, 't-ada').messages.push(message('m-new', { kind: 'agent', name: 'Codex' }, 'Changed.')),
  'a reply that is a drawing': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, '', { annotation: drawing() })),
  'a new thread': (c) => {
    c.threads.push(thread('t-new', [message('m-new', bob, 'Here')], { n: 10 }));
    c.next = 11;
  },
  'a new thread without a number': (c) => void c.threads.push(thread('t-new', [message('m-new', bob, 'Here')])),
  'their own words': (c) => void Object.assign(said(c, 'm-bob'), { text: 'Sure thing', to: ['Ada'], editedAt: LATER }),
  'a reaction of theirs to anybody\'s message': (c) => void said(c, 'm-ada').reactions.push({ emoji: 'ok', author: bob, at: LATER }),
  'a reaction of an agent of theirs': (c) => void said(c, 'm-ada').reactions.push({ emoji: 'ok', author: agent, at: LATER }),
  'resolved by them': (c) => void Object.assign(at(c, 't-ada'), { status: 'resolved', resolvedAt: LATER, resolvedBy: bob, updatedAt: LATER }),
  'resolved by an agent': (c) => void Object.assign(at(c, 't-ada'), { status: 'resolved', resolvedAt: LATER, resolvedBy: agent }),
  'opened again': (c) => {
    const one = at(c, 't-done');
    one.status = 'open';
    delete one.resolvedAt;
    delete one.resolvedBy;
  },
  'moved': (c) => void Object.assign(at(c, 't-ada'), { anchor: 'project/index.html#foot', location: { x: 9 } }),
  'marks of the agent at work on it': (c) => void Object.assign(at(c, 't-ada'), { agent: { status: 'replied', at: LATER }, delivery: { state: 'delivered', at: LATER } }),
  'a thread deleted': (c) => void c.threads.shift(),
  'somebody else\'s message deleted': (c) => void at(c, 't-ada').messages.shift(),
};

const REFUSED: Record<string, (comments: Json) => void> = {
  'somebody else\'s words': (c) => void Object.assign(said(c, 'm-ada'), { text: 'Smaller', editedAt: LATER }),
  'an agent\'s words': (c) => void Object.assign(said(c, 'm-agent'), { text: 'Not done' }),
  'whom somebody else asks': (c) => void Object.assign(said(c, 'm-ada'), { to: ['Claude'] }),
  'when somebody else wrote': (c) => void Object.assign(said(c, 'm-ada'), { at: LATER }),
  'somebody else\'s message as theirs': (c) => void Object.assign(said(c, 'm-ada'), { author: bob }),
  'their message as somebody else\'s': (c) => void Object.assign(said(c, 'm-bob'), { author: ada }),
  'a drawing on somebody else\'s message': (c) => void Object.assign(said(c, 'm-ada'), { annotation: { v: 1 } }),
  'their own words, without saying so': (c) => void Object.assign(said(c, 'm-bob'), { text: 'Never' }),
  'when they wrote': (c) => void Object.assign(said(c, 'm-bob'), { at: LATER }),
  'a reply in somebody else\'s name': (c) => void at(c, 't-ada').messages.push(message('m-new', ada, 'Approved')),
  'a reply in the name of the owner\'s user id': (c) => void at(c, 't-ada').messages.push(message('m-new', { ...bob, principal: 'usr_ada' }, 'Approved')),
  'a reply by the owner of a computer': (c) => void at(c, 't-ada').messages.push(message('m-new', { ...bob, principal: 'local' }, 'Hi')),
  'a reply by nobody': (c) => void at(c, 't-ada').messages.push(message('m-new', { kind: 'system', name: 'Bob' }, 'Hi')),
  'an agent that has a user id': (c) => void at(c, 't-ada').messages.push(message('m-new', { ...agent, principal: 'usr_ada' }, 'Hi')),
  'a reply without words': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, '  ')),
  'a reply that is too long': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, 'a'.repeat(10_001))),
  'a reply with a drawing that is none': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, '', { annotation: { hello: 1 } })),
  'a reply without words or anything drawn': (c) => void at(c, 't-ada').messages.push(message('m-new', bob, '', { annotation: drawing({ marks: [] }) })),
  'a reply from no time': (c) => void at(c, 't-ada').messages.push({ ...message('m-new', bob, 'Hi'), at: 'soon' }),
  'a message twice': (c) => void at(c, 't-done').messages.push(message('m-new', bob, 'Hi'), message('m-new', bob, 'Hi')),
  'a message in another thread': (c) => void at(c, 't-done').messages.push(at(c, 't-ada').messages.shift()),
  'somebody else\'s reaction taken away': (c) => void (said(c, 'm-ada').reactions = []),
  'somebody else\'s reaction made another': (c) => void (said(c, 'm-ada').reactions[0].emoji = '-1'),
  'a reaction in somebody else\'s name': (c) => void said(c, 'm-ada').reactions.push({ emoji: 'ok', author: ada, at: LATER }),
  'a reaction twice': (c) => void said(c, 'm-ada').reactions.push({ emoji: 'ok', author: bob, at: LATER }, { emoji: 'ok', author: bob, at: LATER }),
  'resolved by somebody else': (c) => void Object.assign(at(c, 't-ada'), { status: 'resolved', resolvedAt: LATER, resolvedBy: ada }),
  'who resolved it taken over': (c) => void Object.assign(at(c, 't-done'), { resolvedBy: ada }),
  'who resolved it left out': (c) => void delete at(c, 't-done').resolvedBy,
  'a status that is none': (c) => void Object.assign(at(c, 't-ada'), { status: 'approved' }),
  'another number': (c) => void Object.assign(at(c, 't-ada'), { n: 7 }),
  'no number any more': (c) => void delete at(c, 't-ada').n,
  'a new thread with a number that is taken': (c) => void c.threads.push(thread('t-new', [message('m-new', bob, 'Here')], { n: 2 })),
  'a new thread with a number past all others': (c) => void c.threads.push(thread('t-new', [message('m-new', bob, 'Here')], { n: 2 ** 52 })),
  'the next number taken back': (c) => void (c.next = 3),
  'the next number past all others': (c) => void (c.next = 2 ** 52),
  'what a thread is about': (c) => void Object.assign(at(c, 't-ada'), { label: 'Foot' }),
  'when a thread was made': (c) => void Object.assign(at(c, 't-ada'), { createdAt: LATER }),
  'moved to nowhere': (c) => void Object.assign(at(c, 't-ada'), { anchor: 7 }),
  'agent marks that are none': (c) => void Object.assign(at(c, 't-ada'), { agent: { status: 'pending', session: { id: 'x' } } }),
  'something a thread does not have': (c) => void Object.assign(at(c, 't-ada'), { pinned: true }),
  'something the file does not have': (c) => void (c.people = ['Ada']),
  'a thread twice': (c) => void c.threads.push(structuredClone(at(c, 't-ada'))),
  'a thread without messages': (c) => void (at(c, 't-ada').messages = []),
  'a new thread that begins with somebody else\'s words': (c) => void c.threads.push(thread('t-new', [message('m-new', ada, 'Here')])),
  'threads that are no list': (c) => void (c.threads = {}),
};

for (const [what, change] of Object.entries(ALLOWED)) test(`comments: sent: ${what}`, () => assert.equal(sent(change), null));
for (const [what, change] of Object.entries(REFUSED)) test(`comments: refused: ${what}`, () => assert.equal(typeof sent(change), 'string'));

test('comments: a file that is no JSON is refused; one that is gone, or a first one, is not', () => {
  assert.equal(typeof commentsRefusal(null, '{', BOB), 'string');
  assert.equal(commentsRefusal(JSON.stringify(site()), null, BOB), null);
  assert.equal(commentsRefusal(null, JSON.stringify(file([thread('t-new', [message('m-new', bob, 'Here')], { n: 1 })], { next: 2 })), BOB), null);
  assert.equal(commentsRefusal('{ torn', JSON.stringify(file([thread('t-new', [message('m-new', bob, 'Here')], { n: 1 })], { next: 2 })), BOB), null);
});

test('comments: threads the site has not numbered yet get the numbers its readers give them', () => {
  const from = { version: 1, threads: [thread('t-b', [message('m-b', ada, 'Second')], { createdAt: LATER }), thread('t-a', [message('m-a', ada, 'First')])] };
  const numbered = (a: number, b: number) => (c: Json) => void (Object.assign(at(c, 't-a'), { n: a }), Object.assign(at(c, 't-b'), { n: b }), (c.next = 3));
  assert.equal(sent(numbered(1, 2), from), null);
  assert.equal(typeof sent(numbered(2, 1), from), 'string');
  assert.equal(sent(() => undefined, from), null, 'left as they were');
});

test('comments: with user ids (a page artifact), a person of the same name is somebody else', () => {
  const from = file([thread('t', [message('m-own', { ...bob, principal: BOB.id }, 'Mine'), message('m-other', { ...bob, principal: 'usr_bob_too' }, 'His')], { n: 1 })]);
  assert.equal(sent((c) => void Object.assign(said(c, 'm-own'), { text: 'Changed', editedAt: LATER }), from), null);
  assert.equal(typeof sent((c) => void Object.assign(said(c, 'm-other'), { text: 'Changed', editedAt: LATER }), from), 'string');
  assert.equal(sent((c) => void at(c, 't').messages.push(message('m-new', { ...bob, principal: BOB.id }, 'More')), from), null);
});

test('pictures of comments: only of the person\'s own messages, as they are after the change', () => {
  const comments = JSON.stringify(site());
  assert.equal(commentPictureRefusal('_comments/m-bob/marked.png', false, comments, BOB), null);
  assert.equal(commentPictureRefusal('_comments/m-bob/thumb.webp', true, comments, BOB), null);
  assert.equal(commentPictureRefusal('_comments/m-gone/marked.png', true, comments, BOB), null, 'of a message that was deleted');
  for (const [path, deleted] of [
    ['_comments/m-ada/marked.png', false],
    ['_comments/m-ada/marked.png', true],
    ['_comments/m-agent/marked.png', false],
    ['_comments/m-gone/marked.png', false],
    ['_comments/m-bob/other.png', false],
    ['_comments/m-bob/marked.png/x', false],
    ['_comments/marked.png', false],
  ] as const) assert.equal(typeof commentPictureRefusal(path, deleted, comments, BOB), 'string', path);
});
