/** Copies of artifacts somebody else owns, which the person may edit on the site: Ada's here, on Kim's computers. */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { DEFAULT_SETTINGS, type OpenArtifactsError, type ShareRole } from '@openartifactsai/protocol';
import { mergeFiles } from '../src/replica/merge/index.ts';
import { syncText } from '../src/replica-text.ts';
import { TypeRegistry } from '../src/types.ts';
import { FakeHost } from './fake-host.ts';
import { Computer, stopAtEveryStep, type ComputerOptions } from './replica-rig.ts';
import { BUDGET, addParagraph, cells, editors, paragraphs, publishDoc, publishSheet, sameStore, suggestedBy, suggestParagraph, typeCells, writeCells } from './store-kit.ts';

let host: FakeHost;
let computers: Computer[] = [];
const ADA = { id: 'u_ada', name: 'Ada' };
const KIM = { id: 'u_kim', name: 'Kim' };
/** What the pages of Kim's computer call her. */
const LOCAL_NAME = 'kim on her laptop';

before(async () => {
  host = await new FakeHost().start();
  host.pages = true;
  host.stores = true;
});
after(() => host.close());
afterEach(() => {
  for (const pc of computers) pc.close();
  computers = [];
  host.onRequest = null;
  host.shared = true;
  host.loseAnswers.length = 0;
  host.requests.length = 0;
  host.refusedWrites.length = 0;
  host.limits = { maxBodyBytes: 50 << 20, maxFileBytes: 20 << 20 };
});

function computer(options: ComputerOptions = {}): Computer & { places: string[] } {
  const library = tempDir('oa-replica-library-');
  const places: string[] = [];
  const pc = new Computer(host, {
    pull: {
      types: new TypeRegistry(() => DEFAULT_SETTINGS, { installedDir: null }),
      workspace: () => null,
      place: () => (places.push(join(library, `copy-${places.length + 1}`)), places.at(-1)!),
    },
    merge: mergeFiles,
    userName: LOCAL_NAME,
    ...options,
  });
  computers.push(pc);
  pc.hub.start();
  return Object.assign(pc, { places });
}

let made = 0;
/** An artifact of Ada's on the site, that Kim may do that with. */
function theirs(files: Record<string, string | Buffer> = {}, role: ShareRole | null = 'editor', type = 'page', title = 'Plan'): string {
  const id = `art_adas${String(++made).padStart(10, '0')}`;
  host.add({ id, type, title, files: { ...(type === 'page' ? { 'index.html': '<title>Plan</title>' } : {}), ...files } });
  host.artifacts.get(id)!.owner = ADA;
  host.letIn(id, KIM, role);
  return id;
}
const linkOf = (id: string): string => `${host.url}/a/${id}`;
/** A copy of one on this computer. */
async function copyOf(pc: Computer, files?: Record<string, string | Buffer>, type?: string): Promise<string> {
  const id = theirs(files, 'editor', type);
  pc.here();
  assert.equal((await pc.copies.pull(linkOf(id))).created, true);
  host.requests.length = 0;
  return id;
}
const refused = (code: string, words?: RegExp, fix?: RegExp) => (error: unknown): boolean => {
  const e = error as OpenArtifactsError;
  assert.equal(e.code, code, e.message);
  if (words) assert.match(e.message, words);
  if (fix) assert.match(e.fix ?? '', fix);
  return true;
};
/** The site's files, by path. */
const onSite = (id: string): Record<string, string> => Object.fromEntries([...host.artifacts.get(id)!.files].filter(([path]) => path !== '.artifact.json').map(([path, bytes]) => [path, bytes.toString('utf8')]));

// ---- making one ----------------------------------------------------------------------------------------------------

test('an editor gets a copy that syncs, and it says whose it is', async () => {
  const pc = computer();
  const id = theirs({ 'a.txt': 'one' });
  pc.here();
  assert.deepEqual(await pc.copies.pull(`${linkOf(id)}?from=mail`), { id, created: true, owner: { name: 'Ada' }, role: 'editor' });
  const { remote, title, owner } = pc.record(id);
  assert.deepEqual([title, owner, remote?.mode, remote?.owner, remote?.role, remote?.url], ['Plan', null, 'local', { name: 'Ada' }, 'editor', linkOf(id)]);
  assert.equal(pc.read(id, 'a.txt'), 'one');
  const status = pc.status(id);
  assert.deepEqual([status.state, status.owner, status.role, status.error], ['synced', { name: 'Ada' }, 'editor', null]);
  assert.deepEqual(await pc.copies.pull(linkOf(id)), { id, created: false, owner: { name: 'Ada' }, role: 'editor' });
});

test('what other people write in a copy runs restricted here: a page reaches no other site, and gets no model or connector', async () => {
  const pc = computer();
  pc.here();
  const page = await copyOf(pc);
  const { restricted } = pc.record(page);
  assert.deepEqual([restricted?.by, restricted?.network], ['person', []]);
  for (const name of ['db', 'comments', 'assets']) assert.ok(restricted!.capabilities.includes(name), name);
  for (const name of ['sample', 'mcp', 'network', 'media', 'camera', 'microphone', 'screenshare']) assert.ok(!restricted!.capabilities.includes(name), name);
  // It stays so once the copy has ended: the words are the same.
  host.letIn(page, KIM, null);
  assert.ok((await pc.sync(page)).ended);
  assert.equal(pc.record(page).restricted?.by, 'person');
});

test('one the person may only see or comment on is made without a link to the site, and says so', async () => {
  const given: string[] = [];
  const pc = computer();
  pc.close();
  pc.options.pull = {
    ...pc.options.pull!,
    unlinked: async (zip, what) => {
      given.push(`${what.title} ${zip.byteLength > 0}`);
      return pc.create(what.title, {}, 'page');
    },
  };
  pc.start();
  for (const [role, may] of [['viewer', 'view'], ['commenter', 'comment on']] as const) {
    const id = theirs({}, role);
    pc.here();
    const copy = await pc.copies.pull(linkOf(id));
    assert.notEqual(copy.id, id);
    assert.deepEqual([copy.created, copy.unlinked, copy.owner, copy.role], [true, true, { name: 'Ada' }, role]);
    assert.match(copy.notes!.join(), new RegExp(`This is Ada's artifact on .*you may ${may} it there, not edit it.*does not sync`));
    assert.equal(pc.record(copy.id).remote ?? null, null);
    assert.equal(pc.store.get(id), null);
  }
  assert.deepEqual(given, ['Plan true', 'Plan true']);
  // One the owner lets nobody who views it download.
  const id = theirs({}, 'viewer');
  host.artifacts.get(id)!.viewersCanExport = false;
  await assert.rejects(pc.copies.pull(linkOf(id)), refused('not_granted', /does not let viewers download/));
});

test('a site that lets nobody have such copies says so before anything is made, and one that shows it to nobody', async () => {
  const pc = computer();
  const id = theirs();
  host.shared = false;
  pc.here();
  await assert.rejects(pc.copies.pull(linkOf(id)), refused('unsupported', /needs an update/));
  assert.deepEqual([pc.places, pc.store.get(id), host.count('manifest'), host.count('export')], [[], null, 0, 0]);
  // It was updated meanwhile: known at once.
  host.shared = true;
  assert.equal((await pc.copies.pull(linkOf(id))).created, true);

  const hidden = theirs({}, null);
  await assert.rejects(pc.copies.pull(linkOf(hidden)), refused('not_found', /no artifact .* that you may open/, /its owner shared it with you/));
  assert.equal(pc.places.length, 1);
});

// ---- both directions -----------------------------------------------------------------------------------------------

test('what changes on either side reaches the other, in one request each way, and the site is asked about nothing else', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one', '_blobs/p.bin': 'pic' });
  assert.deepEqual((await pc.sync(id)).sent, []);
  assert.deepEqual(host.requests.map(({ route }) => route), ['manifest'], 'nothing new: one request, answered without files');

  pc.write(id, 'a.txt', 'kim');
  host.edit(id, 'b.txt', 'ada', 'user:u_ada');
  host.requests.length = 0;
  const done = await pc.sync(id);
  assert.deepEqual([done.sent, done.received, done.merged, done.status.state], [['a.txt'], ['b.txt'], [], 'synced']);
  assert.deepEqual([host.text(id, 'a.txt'), pc.read(id, 'b.txt')], ['kim', 'ada']);
  assert.equal(host.count('files', 'POST'), 1);
  assert.ok(host.requests.every(({ route }) => route === 'manifest' || route === 'files' || route === 'hello'), JSON.stringify(host.requests));
  assert.deepEqual(Object.keys(pc.record(id).userEdits ?? {}), ['b.txt'], 'somebody else edited it: the agent hears of it');
  host.requests.length = 0;
  assert.deepEqual((await pc.sync(id)).sent, []);
  assert.deepEqual(host.requests.map(({ route }) => route), ['manifest']);
});

test('Ada’s computer, two of Kim’s and the site come to hold the same', async () => {
  const ada = computer({ person: ADA, userName: 'ada at home' });
  const id = await ada.publish('Together', { 'index.html': '<title>Together</title>', 'a.txt': 'one' }, 'page');
  host.letIn(id, KIM, 'editor');
  const [laptop, desk] = [computer(), computer()];
  for (const pc of [laptop, desk]) {
    pc.here();
    assert.equal((await pc.copies.pull(linkOf(id))).created, true);
  }
  assert.equal(ada.record(id).remote?.owner, undefined, 'her own says nothing of an owner');
  laptop.write(id, 'laptop.txt', 'l');
  desk.write(id, 'desk.txt', 'd');
  ada.write(id, 'a.txt', 'two');
  for (const pc of [laptop, desk, ada, laptop, desk]) await pc.sync(id);
  for (const pc of [ada, laptop, desk]) assert.deepEqual([pc.read(id, 'a.txt'), pc.read(id, 'laptop.txt'), pc.read(id, 'desk.txt'), pc.status(id).state], ['two', 'l', 'd', 'synced'], pc.name);
  // Both changed one file: Kim is asked, and Ada's stays until she answers.
  laptop.write(id, 'a.txt', 'kim');
  ada.write(id, 'a.txt', 'ada');
  await ada.sync(id);
  assert.equal((await laptop.sync(id)).status.state, 'conflict');
  assert.equal(host.text(id, 'a.txt'), 'ada');
  assert.equal((await laptop.sync(id, { answers: [{ path: 'a.txt', use: 'mine' }] })).status.state, 'synced');
  await ada.sync(id);
  assert.equal(ada.read(id, 'a.txt'), 'kim');
});

test('a change larger than one request goes in parts, each whole or not at all', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  host.limits = { maxBodyBytes: 60_000, maxFileBytes: 60_000 };
  pc.hub.forgetHello('dev');
  for (const name of ['p', 'q', 'r']) pc.write(id, `_blobs/${name}.bin`, Buffer.alloc(30_000, name));
  pc.write(id, 'a.txt', 'p q r');
  assert.equal((await pc.sync(id)).status.state, 'synced');
  assert.deepEqual(Object.keys(onSite(id)).sort(), ['_blobs/p.bin', '_blobs/q.bin', '_blobs/r.bin', 'a.txt', 'index.html']);
  assert.ok(host.count('files', 'POST') > 1);
});

test('another title here stays here, and the owner’s comes home', async () => {
  const pc = computer();
  const id = await copyOf(pc);
  host.artifacts.get(id)!.title = 'Plan B';
  host.edit(id, 'a.txt', 'x', 'user:u_ada');
  await pc.sync(id);
  assert.equal(pc.record(id).title, 'Plan B');
  pc.store.update(id, { title: 'My words for it' });
  pc.write(id, 'a.txt', 'y');
  assert.deepEqual((await pc.sync(id)).sent, ['a.txt']);
  host.artifacts.get(id)!.title = 'Plan C';
  host.edit(id, 'a.txt', 'z', 'user:u_ada');
  assert.equal((await pc.sync(id)).status.state, 'synced');
  assert.deepEqual([pc.record(id).title, host.artifacts.get(id)!.title, host.count('rename')], ['My words for it', 'Plan C', 0]);
});

test('files only the owner may change stay here, are said, and hold nothing else up', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one', 'SKILL.md': 'how' });
  pc.write(id, 'a.txt', 'two');
  pc.write(id, 'SKILL.md', 'how else');
  pc.write(id, '_notes/mine.txt', 'x');
  // The page's own rule, which only the site knows.
  pc.write(id, 'db/owner/one.json', '{}');
  const done = await pc.sync(id);
  assert.deepEqual([done.sent, done.stays, done.status.state, done.status.changes], [['a.txt'], ['SKILL.md', '_notes/mine.txt', 'db/owner/one.json'], 'synced', 0]);
  assert.match(syncText(done), /stay on this computer: on .* only Ada may change them/);
  assert.deepEqual([host.text(id, 'SKILL.md'), host.text(id, '_notes/mine.txt'), host.text(id, 'db/owner/one.json')], ['how', null, null]);
  assert.equal(host.refusedWrites.length, 1);
  const again = await pc.sync(id);
  assert.deepEqual([again.sent, again.stays?.length], [[], 3]);
  assert.equal(host.refusedWrites.length, 1, 'the site is not asked the same again');
  // Ada changes the same one: both wrote it, so Kim is asked.
  host.edit(id, 'SKILL.md', 'how now', 'user:u_ada');
  assert.equal((await pc.sync(id)).status.state, 'conflict');
  assert.equal((await pc.sync(id, { answers: [{ path: 'SKILL.md', use: 'site' }] })).status.state, 'synced');
  assert.equal(pc.read(id, 'SKILL.md'), 'how now');
});

// ---- comments ------------------------------------------------------------------------------------------------------

type Json = Record<string, any>;
const AT = '2026-12-01T10:00:00.000Z';
const said = (id: string, name: string, text: string, more: Json = {}): Json => ({ id, author: { kind: 'user', name }, text, at: AT, ...more });
const thread = (id: string, n: number, messages: Json[], more: Json = {}): Json => ({ id, n, anchor: 'p1', label: 'Heading', status: 'open', createdAt: AT, updatedAt: AT, messages, ...more });
const comments = (...threads: Json[]): string => `${JSON.stringify({ version: 1, next: threads.length + 1, threads }, null, 2)}\n`;
const threadsIn = (text: string | null): Json[] => (JSON.parse(text!) as Json).threads;
const names = (text: string | null): string[] => threadsIn(text).flatMap((one) => one.messages.map((message: Json) => `${message.author.name}: ${message.text}`));

test('what a person writes here goes under their name on the site, and other people’s comments stay theirs', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'Shorter?')])) });
  const [first] = threadsIn(pc.read(id, 'comments.json'));
  // As the page here lets its person do: reply, resolve, write another, and change the words of anybody.
  pc.write(id, 'comments.json', comments(
    { ...first, status: 'resolved', resolvedAt: AT, resolvedBy: { kind: 'user', name: LOCAL_NAME, principal: 'local' }, messages: [
      { ...first!.messages[0], text: 'Longer!', reactions: [{ emoji: '+1', author: { kind: 'user', name: LOCAL_NAME }, at: AT }] },
      said('m2', LOCAL_NAME, 'Done'),
      { ...said('m3', 'Agent', 'I made it shorter.'), author: { kind: 'agent', name: 'Agent' } },
    ] },
    thread('t2', 2, [said('m4', LOCAL_NAME, 'And this?', { assignee: LOCAL_NAME })]),
  ));
  const done = await pc.sync(id);
  assert.equal(done.status.state, 'synced', done.status.error?.message);
  assert.deepEqual(names(host.text(id, 'comments.json')), ['Ada: Shorter?', 'Kim: Done', 'Agent: I made it shorter.', 'Kim: And this?']);
  const [resolved, mine] = threadsIn(host.text(id, 'comments.json'));
  assert.deepEqual([resolved!.status, resolved!.resolvedBy, resolved!.messages[0].reactions[0].author], ['resolved', { kind: 'user', name: 'Kim', principal: KIM.id }, { kind: 'user', name: 'Kim' }]);
  assert.equal(mine!.messages[0].assignee, 'Kim');
  assert.equal(pc.read(id, 'comments.json'), host.text(id, 'comments.json'), 'the same on both sides');
  assert.deepEqual([done.sent, done.received, host.refusedWrites], [['comments.json'], [], []]);
  assert.deepEqual((await pc.sync(id)).sent, []);
});

test('comments of both at once: each has both, and what Ada deleted does not come back', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')]), thread('t2', 2, [said('m2', 'Ada', 'Two')])) });
  const [one, two] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }, two!));
  host.edit(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('m3', 'Ada', 'Still')] }), 'user:u_ada');
  assert.equal((await pc.sync(id)).status.state, 'synced');
  assert.deepEqual(names(pc.read(id, 'comments.json')).sort(), ['Ada: One', 'Ada: Still', 'Kim: Yes']);
  assert.equal(pc.read(id, 'comments.json'), host.text(id, 'comments.json'));
});

test('a page here changed what only its writer may on the site: that is left out, once, and the rest goes', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])), 'a.txt': 'one' });
  const [one] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'comments.json', comments({ ...one, label: 'Another heading', messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }));
  pc.write(id, 'a.txt', 'two');
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, done.sent, host.refusedWrites.length], ['synced', ['a.txt', 'comments.json'], 1]);
  assert.deepEqual([threadsIn(host.text(id, 'comments.json'))[0]!.label, names(host.text(id, 'comments.json'))], ['Heading', ['Ada: One', 'Kim: Yes']]);
  assert.equal(pc.read(id, 'comments.json'), host.text(id, 'comments.json'));
});

test('comments the site takes in no way: nothing is sent, nothing is lost, and it is said', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  pc.write(id, 'a.txt', 'two');
  pc.write(id, 'comments.json', comments(thread('t1', 1, [said('k1', LOCAL_NAME, 'Yes')])));
  host.refuseFiles = { status: 422, code: 'invalid_comments', message: 'comments.json has something odd.' };
  try {
    const done = await pc.sync(id);
    assert.deepEqual([done.status.state, done.status.error?.code, done.sent], ['failed', 'refused', []]);
    assert.match(done.status.error!.message, /did not take the comments written here: comments\.json has something odd\. Nothing was sent/);
    assert.equal(host.count('files', 'POST'), 2, 'once as the page would send them, once more with only what is this person’s');
    assert.deepEqual([pc.read(id, 'a.txt'), names(pc.read(id, 'comments.json'))], ['two', [`${LOCAL_NAME}: Yes`]]);
  } finally {
    host.refuseFiles = null;
  }
  assert.equal((await pc.sync(id)).status.state, 'synced');
  assert.deepEqual(names(host.text(id, 'comments.json')), ['Kim: Yes']);
});

test('a comment’s picture goes with it; one that belongs to nobody’s comment waits here', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])), '_comments/m1/marked.png': 'ada’s' });
  const [one] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Here')] }));
  pc.write(id, '_comments/k1/marked.png', 'mine');
  pc.write(id, '_comments/k2/marked.png', 'still being drawn');
  pc.write(id, '_comments/m1/marked.png', 'scribbled over');
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, host.refusedWrites], ['synced', []], done.status.error?.message ?? '');
  assert.deepEqual([host.text(id, '_comments/k1/marked.png'), host.text(id, '_comments/k2/marked.png'), host.text(id, '_comments/m1/marked.png')], ['mine', null, 'ada’s']);
  assert.deepEqual([pc.read(id, '_comments/k2/marked.png'), pc.read(id, '_comments/m1/marked.png')], ['still being drawn', 'ada’s']);
  // Its comment is written: it goes too.
  const [now] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'comments.json', comments({ ...now, messages: [...now!.messages, said('k2', LOCAL_NAME, 'And here')] }));
  await pc.sync(id);
  assert.equal(host.text(id, '_comments/k2/marked.png'), 'still being drawn');
});

// ---- a role that changes -------------------------------------------------------------------------------------------

test('no editor any more: changes come home, nothing is sent, and it is no failure; an editor again, everything goes', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one', 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])) });
  host.letIn(id, KIM, 'commenter');
  pc.write(id, 'a.txt', 'kim');
  const [one] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }));
  host.edit(id, 'b.txt', 'ada', 'user:u_ada');
  const done = await pc.sync(id);
  assert.deepEqual([done.sent, done.received, done.status.state, done.status.changes, done.status.role], [[], ['b.txt'], 'read_only', 2, 'commenter']);
  assert.equal(done.status.error?.code, 'not_editor');
  assert.match(done.status.error!.message, /This is Ada's artifact.*comment on it there, not edit it.*Ada can make you an editor again/);
  assert.match(syncText(done), /Brought 1 file from .*2 changed files wait here\./);
  assert.deepEqual([host.count('files', 'POST'), pc.read(id, 'b.txt'), host.text(id, 'a.txt')], [0, 'ada', 'one']);

  // What comes is joined with what waits here, and asked about where it cannot be.
  host.edit(id, 'a.txt', 'ada', 'user:u_ada');
  assert.equal((await pc.sync(id)).status.state, 'conflict');
  const answered = await pc.sync(id, { answers: [{ path: 'a.txt', use: 'mine' }] });
  assert.deepEqual([answered.status.state, answered.sent, pc.read(id, 'a.txt'), host.text(id, 'a.txt')], ['read_only', [], 'kim', 'ada']);
  assert.equal((await pc.sync(id)).status.state, 'read_only', 'an answer is not asked for twice');

  host.letIn(id, KIM, 'editor');
  const sent = await pc.sync(id);
  assert.deepEqual([sent.sent, sent.status.state, sent.status.error, sent.status.role], [['a.txt', 'comments.json'], 'synced', null, 'editor']);
  assert.deepEqual([host.text(id, 'a.txt'), names(host.text(id, 'comments.json'))], ['kim', ['Ada: One', 'Kim: Yes']]);
});

test('a viewer the owner lets download nothing keeps the copy as it is, and is told so', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  host.letIn(id, KIM, 'viewer');
  host.artifacts.get(id)!.viewersCanExport = false;
  host.edit(id, 'a.txt', 'ada', 'user:u_ada');
  pc.write(id, 'b.txt', 'kim');
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, pc.read(id, 'a.txt'), pc.read(id, 'b.txt')], ['read_only', 'one', 'kim']);
  assert.match(done.status.error!.message, /does not let you download it either/);
  host.letIn(id, KIM, 'editor');
  assert.equal((await pc.sync(id)).status.state, 'synced');
  assert.deepEqual([pc.read(id, 'a.txt'), host.text(id, 'b.txt')], ['ada', 'kim']);
});

test('the role goes down between two requests: nothing is sent, and the changes wait', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  pc.write(id, 'a.txt', 'kim');
  host.onRequest = ({ route, method }) => {
    if (route === 'files' && method === 'POST') host.letIn(id, KIM, 'viewer');
  };
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, done.sent, done.status.changes, host.text(id, 'a.txt'), pc.read(id, 'a.txt')], ['read_only', [], 1, 'one', 'kim']);
  // A site that refuses it, and says that the person may.
  host.onRequest = null;
  host.letIn(id, KIM, 'editor');
  host.refuseFiles = { status: 403, code: 'not_granted', message: 'Not now.' };
  try {
    const odd = await pc.sync(id);
    assert.deepEqual([odd.status.state, pc.read(id, 'a.txt')], ['failed', 'kim']);
    assert.match(odd.status.error!.message, /did not take your changes: Not now\. Nothing was sent, and they stay here\./);
  } finally {
    host.refuseFiles = null;
  }
  assert.deepEqual((await pc.sync(id)).sent, ['a.txt']);
});

// ---- no copy any more ----------------------------------------------------------------------------------------------

test('access taken away, or the artifact deleted: the folder stays as it is, an artifact of this computer, and it is told once', async () => {
  for (const [how, gone] of [['taken away', (id: string) => host.letIn(id, KIM, null)], ['deleted', (id: string) => host.trash(id)]] as const) {
    const pc = computer();
    const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one' });
    pc.store.update(id, { owner: pc.owner });
    pc.write(id, 'a.txt', 'kim');
    pc.write(id, 'new.txt', 'kim');
    gone(id);
    const before = pc.record(id).updatedAt;
    const done = await pc.sync(id);
    assert.deepEqual([done.ended?.owner, done.ended?.title, done.ended?.url, done.sent, done.received], ['Ada', 'Plan', linkOf(id), [], []], how);
    assert.match(syncText(done), /"Plan", Ada's artifact on .*, is not shared with you any more, or was deleted there\. The copy on this computer stays as it is/);
    const record = pc.record(id);
    assert.deepEqual([record.remote ?? null, record.autoPublish, record.updatedAt, record.endedCopy?.owner], [null, 'off', before, 'Ada'], how);
    assert.deepEqual([pc.read(id, 'a.txt'), pc.read(id, 'b.txt'), pc.read(id, 'new.txt')], ['kim', 'one', 'kim'], how);
    assert.equal(existsSync(pc.kept(id)), false, 'nothing of the site is kept');
    const told = pc.messages();
    assert.equal(told.length, 1, how);
    assert.match(told[0]!, /"Plan", Ada's artifact on .*, is not shared with the person any more/);
    // Asked again, it says so, and tells nobody anew.
    await assert.rejects(pc.sync(id), refused('not_found', /is not shared with you any more/));
    pc.restart();
    assert.deepEqual([pc.messages().length, pc.copies.status(id)], [1, null]);
    // An ordinary artifact: it can be published as the person's own, where that id is free.
    assert.equal(pc.copies.isLocal(pc.record(id)), false);
  }
});

test('taken away between two requests, whichever it is: the copy ends the same way, with everything here', async () => {
  for (const [route, method] of [['manifest', 'GET'], ['files', 'GET'], ['files', 'POST']] as const) {
    const pc = computer();
    const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one' });
    pc.write(id, 'a.txt', 'kim');
    host.edit(id, 'b.txt', 'ada', 'user:u_ada');
    host.onRequest = (request) => {
      if (request.route === route && request.method === method) host.letIn(id, KIM, null);
    };
    const done = await pc.sync(id);
    host.onRequest = null;
    assert.equal(done.ended?.owner, 'Ada', `${method} ${route}`);
    assert.equal(pc.read(id, 'a.txt'), 'kim');
    assert.equal(host.text(id, 'a.txt'), 'one');
    assert.equal(pc.record(id).remote ?? null, null);
  }
});

test('a site put back to a version without such copies ends none of them', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  pc.write(id, 'a.txt', 'kim');
  host.shared = false;
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, done.ended, pc.record(id).remote?.owner], ['failed', undefined, { name: 'Ada' }]);
  assert.match(done.status.error!.message, /needs an update.*stays here with your changes/);
  host.shared = true;
  assert.deepEqual((await pc.sync(id)).sent, ['a.txt']);
});

test('Ada gives it to Kim, and takes it back: a copy of one’s own, then of hers again', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one' });
  const artifact = host.artifacts.get(id)!;
  artifact.owner = KIM;
  pc.write(id, 'a.txt', 'two');
  assert.deepEqual((await pc.sync(id)).sent, ['a.txt']);
  assert.deepEqual([pc.record(id).remote?.owner, pc.record(id).remote?.role, pc.status(id).owner], [undefined, undefined, undefined]);
  artifact.owner = ADA;
  host.letIn(id, KIM, 'editor');
  pc.write(id, 'a.txt', 'three');
  assert.deepEqual((await pc.sync(id)).sent, ['a.txt']);
  assert.deepEqual([pc.record(id).remote?.owner, pc.record(id).remote?.role], [{ name: 'Ada' }, 'editor']);
});

// ---- cut off -------------------------------------------------------------------------------------------------------

test('stopped at any step, the next sync brings both to the same, with nothing lost and nobody else’s comment changed', async () => {
  const pc = computer();
  const steps = await stopAtEveryStep(pc, {
    prepare: async () => {
      const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one', '_blobs/p.bin': 'pic', 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])) });
      const [one] = threadsIn(pc.read(id, 'comments.json'));
      pc.write(id, 'a.txt', 'kim');
      pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }));
      host.edit(id, 'b.txt', 'ada', 'user:u_ada');
      host.edit(id, '_blobs/q.bin', 'new', 'user:u_ada');
      return id;
    },
    check: (id) => {
      const here = Object.fromEntries(['a.txt', 'b.txt', '_blobs/p.bin', '_blobs/q.bin', 'comments.json', 'index.html'].map((path) => [path, pc.read(id, path)]));
      assert.deepEqual(here, onSite(id));
      assert.deepEqual([here['a.txt'], here['b.txt'], names(here['comments.json']!)], ['kim', 'ada', ['Ada: One', 'Kim: Yes']]);
      assert.equal(pc.status(id).state, 'synced');
      assert.deepEqual(Object.keys(pc.record(id).remote!.base).sort(), Object.keys(here).sort());
    },
  });
  for (const step of ['asked', 'owner', 'sending', 'answered', 'coming', 'record', 'state']) assert.ok(steps.includes(step), step);
});

test('stopped at any step while the person may not edit: what is here stays, and what came is not sent back', async () => {
  const pc = computer();
  await stopAtEveryStep(pc, {
    prepare: async () => {
      const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one', 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])) });
      host.letIn(id, KIM, 'viewer');
      const [one] = threadsIn(pc.read(id, 'comments.json'));
      pc.write(id, 'a.txt', 'kim');
      pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }));
      host.edit(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('m2', 'Ada', 'Two')] }), 'user:u_ada');
      host.edit(id, 'b.txt', 'ada', 'user:u_ada');
      return id;
    },
    check: async (id) => {
      assert.deepEqual([pc.read(id, 'a.txt'), pc.read(id, 'b.txt'), host.text(id, 'a.txt'), pc.status(id).state, pc.status(id).changes], ['kim', 'ada', 'one', 'read_only', 2]);
      assert.deepEqual(names(pc.read(id, 'comments.json')).sort(), ['Ada: One', 'Ada: Two', 'Kim: Yes']);
      assert.deepEqual(names(host.text(id, 'comments.json')), ['Ada: One', 'Ada: Two']);
      host.letIn(id, KIM, 'editor');
      const sent = await pc.sync(id);
      assert.deepEqual([sent.status.state, sent.sent], ['synced', ['a.txt', 'comments.json']]);
      assert.equal(pc.read(id, 'comments.json'), host.text(id, 'comments.json'));
    },
  });
});

test('stopped at any step of the sync that ends the copy: it ends, once, with everything here', async () => {
  const pc = computer();
  let before = 0;
  await stopAtEveryStep(pc, {
    prepare: async () => {
      const id = await copyOf(pc, { 'a.txt': 'one' });
      pc.store.update(id, { owner: pc.owner });
      pc.write(id, 'a.txt', 'kim');
      host.letIn(id, KIM, null);
      before = pc.messages().length;
      return id;
    },
    check: (id) => {
      assert.deepEqual([pc.record(id).remote ?? null, pc.record(id).endedCopy?.owner, pc.read(id, 'a.txt'), pc.messages().length - before], [null, 'Ada', 'kim', 1]);
    },
  });
});

test('the site took a request and its answer never came: the next sync goes on from there', async () => {
  const pc = computer();
  const id = await copyOf(pc, { 'a.txt': 'one', 'b.txt': 'one', 'comments.json': comments(thread('t1', 1, [said('m1', 'Ada', 'One')])) });
  const [one] = threadsIn(pc.read(id, 'comments.json'));
  pc.write(id, 'a.txt', 'kim');
  pc.write(id, 'comments.json', comments({ ...one, messages: [...one!.messages, said('k1', LOCAL_NAME, 'Yes')] }));
  host.loseAnswers.push('files');
  assert.equal((await pc.sync(id)).status.state, 'offline');
  assert.deepEqual([host.text(id, 'a.txt'), pc.status(id).state], ['kim', 'offline']);
  host.edit(id, 'b.txt', 'ada', 'user:u_ada');
  const done = await pc.sync(id);
  assert.deepEqual([done.status.state, pc.read(id, 'a.txt'), pc.read(id, 'b.txt'), done.sent], ['synced', 'kim', 'ada', []]);
  assert.deepEqual(names(pc.read(id, 'comments.json')), ['Ada: One', 'Kim: Yes']);
});

// ---- by itself -----------------------------------------------------------------------------------------------------

test('opened, the site is asked about that one alone, and it syncs when there is something', async () => {
  const pc = computer({ times: { opened: 0, share: 1_000 } });
  const id = await copyOf(pc, { 'a.txt': 'one' });
  pc.copies.opened(id);
  await until(() => host.count('manifest') === 1);
  await new Promise((done) => setTimeout(done, 80));
  assert.deepEqual(host.requests.map(({ route }) => route), ['manifest'], 'nothing new: nothing more');
  host.edit(id, 'a.txt', 'ada', 'user:u_ada');
  pc.here().copies.opened(id);
  await until(() => pc.read(id, 'a.txt') === 'ada');
  await until(() => pc.status(id).state === 'synced');
  assert.equal(host.count('manifest'), 2, 'the sync takes the answer that said it');
  // Lowered: said without a sync asked for.
  host.letIn(id, KIM, 'viewer');
  pc.here().copies.opened(id);
  await until(() => pc.status(id).state === 'read_only');
  // Gone: so is the copy.
  host.letIn(id, KIM, null);
  pc.here().copies.opened(id);
  await until(() => !pc.record(id).remote);
  assert.equal(pc.record(id).endedCopy?.owner, 'Ada');
});

test('what waits for a role starts no sync by itself; what an editor changed does', async () => {
  const pc = computer({ times: { quiet: 60, rescan: 20, tick: 40 } });
  const id = await copyOf(pc, { 'a.txt': 'one' });
  pc.write(id, 'a.txt', 'two');
  await until(() => host.text(id, 'a.txt') === 'two');
  host.letIn(id, KIM, 'viewer');
  await pc.sync(id);
  host.requests.length = 0;
  pc.write(id, 'a.txt', 'three');
  await until(() => pc.status(id).changes === 1);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual([host.requests, pc.copies.busy()], [[], false]);
});

// ---- what only the owner does --------------------------------------------------------------------------------------

test('what only the owner may do is refused, with whose it is and where that is done', async () => {
  const pc = computer();
  const id = await copyOf(pc);
  const record = pc.record(id);
  const words = /is Ada's artifact, and this computer has a copy of it: only Ada may/;
  const page = new RegExp(`page on the site: ${linkOf(id)}`);
  await assert.rejects(async () => pc.hub.unpublish(record), refused('not_granted', words, page));
  await assert.rejects(async () => pc.hub.publish(record, 'dev'), refused('not_granted', words, page));
  await assert.rejects(async () => pc.hub.shareView(record), refused('not_granted', words, page));
  await assert.rejects(async () => pc.hub.changeShare(record, { access: 'link' }), refused('not_granted', words, page));
  await assert.rejects(async () => pc.copies.setMode(id, 'live'), refused('unsupported', /Ada's artifact.*worked on live on its page/, /Open its page there/));
  assert.deepEqual([host.requests, pc.record(id).remote?.mode], [[], 'local']);
});

// ---- docs ----------------------------------------------------------------------------------------------------------

/** A doc and a workbook of Ada's, and copies of them on a computer of Kim's. */
async function storesOf(ada: Computer, kim: Computer): Promise<string[]> {
  const ids = [await publishDoc(ada), await publishSheet(ada)];
  for (const id of ids) {
    host.letIn(id, KIM, 'editor');
    kim.here();
    assert.equal((await kim.copies.pull(linkOf(id))).created, true);
  }
  return ids;
}

test('a doc and a workbook: both people’s changes are joined on both sides', async () => {
  const [ada, kim] = [computer({ person: ADA, userName: 'ada at home', merge: undefined }), computer({ merge: undefined })];
  const [doc, sheet] = await storesOf(ada, kim);
  await addParagraph(kim.record(doc!).root, 'By Kim.');
  await addParagraph(ada.record(doc!).root, 'By Ada.');
  writeCells(kim.record(sheet!).root, 'A4', [['Tea', 20]]);
  writeCells(ada.record(sheet!).root, 'B2', [[1300]]);
  for (const id of [doc!, sheet!]) {
    for (const pc of [ada, kim, ada]) assert.deepEqual([(await pc.sync(id)).status.state, pc.status(id).error], ['synced', null]);
    sameStore(kim, host, id);
    sameStore(ada, host, id);
  }
  assert.deepEqual(paragraphs(kim.record(doc!).root).slice(3).sort(), ['By Ada.', 'By Kim.']);
  assert.deepEqual(cells(kim.record(sheet!).root), { ...BUDGET, A4: 'Tea', B4: 20, B2: 1300 });
});

test('a suggestion: the site keeps it under this person’s id, which comes back at once and is no news', async () => {
  const [ada, kim] = [computer({ person: ADA, userName: 'ada at home', merge: undefined }), computer({ merge: undefined })];
  const [doc] = await storesOf(ada, kim);
  await suggestParagraph(kim.record(doc!).root, 'Or in June.');
  const done = await kim.sync(doc!);
  assert.deepEqual([done.status.state, done.received, done.merged, done.sent.length > 0], ['synced', [], [], true], done.status.error?.message ?? '');
  assert.deepEqual(suggestedBy(kim.record(doc!).root), [KIM.id]);
  sameStore(kim, host, doc!);
  assert.deepEqual(kim.record(doc!).userEdits ?? {}, {}, 'nobody else changed anything');
  host.requests.length = 0;
  const again = await kim.sync(doc!);
  assert.deepEqual([again.sent, again.received, host.count('files')], [[], [], 0]);
  await ada.sync(doc!);
  assert.deepEqual(suggestedBy(ada.record(doc!).root), [KIM.id]);
});

test('cells this person types: the site keeps them under their id, and both computers go on from the same log', async () => {
  const [ada, kim] = [computer({ person: ADA, userName: 'ada at home', merge: undefined }), computer({ merge: undefined })];
  const [, sheet] = await storesOf(ada, kim);
  typeCells(kim.record(sheet!).root, 'A4', [['Tea', 20]]);
  const done = await kim.sync(sheet!);
  assert.deepEqual([done.status.state, done.received, done.merged], ['synced', [], []], done.status.error?.message ?? '');
  assert.equal(editors(kim.record(sheet!).root).at(-1), KIM.id);
  sameStore(kim, host, sheet!);
  // Both type before either syncs.
  typeCells(kim.record(sheet!).root, 'A5', [['Milk', 5]]);
  typeCells(ada.record(sheet!).root, 'B2', [[1300]]);
  for (const pc of [ada, kim, ada, kim]) assert.equal((await pc.sync(sheet!)).status.state, 'synced');
  for (const pc of [ada, kim]) {
    sameStore(pc, host, sheet!);
    assert.deepEqual(cells(pc.record(sheet!).root), { ...BUDGET, A4: 'Tea', B4: 20, A5: 'Milk', B5: 5, B2: 1300 });
  }
  host.requests.length = 0;
  assert.deepEqual([(await kim.sync(sheet!)).sent, host.count('files')], [[], 0]);
});

test('a picture deleted from a doc of hers stays on the site, and comes back here', async () => {
  const [ada, kim] = [computer({ person: ADA, userName: 'ada at home', merge: undefined }), computer({ merge: undefined })];
  const [doc] = await storesOf(ada, kim);
  ada.write(doc!, '_blobs/p.png', 'pic');
  await ada.sync(doc!);
  await kim.sync(doc!);
  assert.equal(kim.read(doc!, '_blobs/p.png'), 'pic');
  rmSync(join(kim.record(doc!).root, '_blobs/p.png'));
  const done = await kim.sync(doc!);
  assert.deepEqual([done.status.state, host.text(doc!, '_blobs/p.png'), kim.read(doc!, '_blobs/p.png'), host.refusedWrites], ['synced', 'pic', 'pic', []]);
});
