/**
 * An artifact started from its type's start form on the home page (`artifacts.create`'s `start`): the first request
 * waits in the unowned inbox, as a request sent from its page would, and each way an agent comes to the artifact gets
 * it: a new session started from its page has it as its first words (`artifacts.start`), and a session that adopts it
 * gets it as a message. Its page shows it while it waits (`ShellBoot.startRequest`). The files added on the form go
 * into the artifact's `sources/` (`artifacts.source`), the person's only: never from an agent's session or another
 * origin.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  HARNESS_PATH,
  HARNESS_SUBPROTOCOL,
  START_FILE_LIMITS,
  TEMPLATE_LIMITS,
  artifactUrl,
  startFileName,
  startFileNames,
  type ArtifactView,
  type DaemonState,
  type InboxMessage,
  type SessionStartParams,
  type ShellBoot,
  type StartFileResult,
  type StartSessionResult,
} from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { START_REQUEST_PREFIX, saveStartFile, startedTakeOverPrompt } from '../src/start-request.ts';
import { sessionKeyOf } from '../src/store.ts';
import { UNOWNED_KEY } from '../src/wake.ts';

const userTypes = process.env.OPEN_ARTIFACTS_USER_TYPES!;
const home = tempDir('open-artifacts-start-form-ws-');
let daemon: Daemon;
let state: DaemonState;
let n = 0;

/** A template of the person's own: a page (or a doc) with inputs and two start prompts. */
function writeTemplate(): void {
  const dir = join(userTypes, 'brief-kit');
  mkdirSync(join(dir, 'starter'), { recursive: true });
  const manifest = {
    slug: 'brief-kit',
    uid: randomUUID(),
    name: 'Brief kit',
    title: 'Brief kit',
    description: 'A one-page brief.',
    version: '1.0.0',
    skill: 'SKILL.md',
    base: 'page',
    intents: ['brief'],
    inputs: [
      { id: 'subject', label: 'Subject', type: 'text', required: true },
      { id: 'source', label: 'Source', type: 'source' },
      { id: 'notes', label: 'Notes', type: 'files' },
    ],
    templates: [
      { id: 'short', name: 'Short', prompt: 'A short brief on {{subject}}.' },
      { id: 'long', name: 'Long', prompt: 'A long brief on {{subject}}, with sources.' },
    ],
  };
  writeFileSync(join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: brief-kit\ndescription: A one-page brief.\n---\n\n# Brief kit\n');
  writeFileSync(join(dir, 'starter', 'index.html'), '<!doctype html><title>Brief</title><p>brief</p>\n');
}

/** A template on docs and page; by default its first start prompt names no base and its second names page. */
function writeOpenTemplate(
  slug = 'open-kit',
  templates: Array<Record<string, string>> = [
    { id: 'auto', name: 'Auto', prompt: 'Whatever fits {{subject}}.' },
    { id: 'web', name: 'Web page', prompt: 'A page on {{subject}}.', base: 'page' },
  ],
): void {
  const dir = join(userTypes, slug);
  mkdirSync(join(dir, 'starter', 'page'), { recursive: true });
  const manifest = {
    slug,
    uid: randomUUID(),
    name: 'Open kit',
    title: 'Open kit',
    description: 'A doc or a page.',
    version: '1.0.0',
    skill: 'SKILL.md',
    base: ['docs', 'page'],
    inputs: [{ id: 'subject', label: 'Subject', type: 'text', required: true }],
    templates,
  };
  writeFileSync(join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: A doc or a page.\n---\n\n# Open kit\n`);
  writeFileSync(join(dir, 'starter', 'page', 'index.html'), '<!doctype html><title>Open</title><p>open</p>\n');
}

before(async () => {
  writeTemplate();
  writeOpenTemplate();
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

/** A JSON POST from the daemon's own page (same origin), as the home page sends; or with other headers. */
async function post<T>(name: string, body: unknown, headers: Record<string, string> = { origin: state.url }): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as T };
}

type SourceAnswer = StartFileResult & { code?: string; message?: string };

/** A start form's file, as the home page sends it: its bytes, from the daemon's own page. */
async function source(id: string, name: string, bytes: Uint8Array | string, headers: Record<string, string> = { origin: state.url }): Promise<{ status: number; body: SourceAnswer }> {
  const response = await fetch(`${state.url}/api/open-artifacts.artifacts.source?id=${id}&name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', ...headers },
    body: typeof bytes === 'string' ? bytes : Buffer.from(bytes),
  });
  return { status: response.status, body: (await response.json()) as SourceAnswer };
}

const boot = async (id: string): Promise<ShellBoot> => (await (await fetch(`${state.url}/api/open-artifacts.artifacts.boot?id=${id}`)).json()) as ShellBoot;
const unownedOf = (id: string): InboxMessage[] => daemon.inbox.peek(UNOWNED_KEY).filter((m) => m.artifactId === id);
const stateOf = (artifact: string, request: string) => daemon.requests.of(artifact).find((r) => r.id === request)?.state;

type Made = ArtifactView & { prompt: string; files?: string[] };

/** Made from the start form, in its own folder. */
async function started(start: Record<string, unknown>): Promise<Made> {
  const out = await post<Made>('artifacts.create', { type: 'brief-kit', title: `Brief ${++n}`, folder: join(home, `b-${n}`), start });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  return out.body;
}

/** A minimal adapter that can start sessions: it answers `session.start` with `answer`. */
async function adapter(harness: string, answer: () => Record<string, unknown>) {
  const ws = new WebSocket(`${state.url.replace(/^http/, 'ws')}${HARNESS_PATH}`, [HARNESS_SUBPROTOCOL]);
  await new Promise<void>((ok, fail) => {
    ws.addEventListener('open', () => ok(), { once: true });
    ws.addEventListener('error', () => fail(new Error('no connection')), { once: true });
  });
  const answers = new Map<number, { result?: any; error?: unknown }>();
  const starts: SessionStartParams[] = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method && message.id !== undefined) {
      if (message.method !== 'session.start') return ws.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }));
      starts.push(message.params);
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer() }));
    } else if (message.id !== undefined) answers.set(message.id, message);
  });
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { harness, token: state.token, caps: { sessions: { start: true } } } }));
  await until(() => answers.has(1), 5000);
  return {
    id: answers.get(1)!.result.connection as string,
    starts,
    close: async () => {
      ws.close();
      await until(() => ![...daemon.harnesses.connections].some((c) => c.harness === harness), 5000);
    },
  };
}

describe('the start files', () => {
  test('names: the last path part, no hidden file or refused characters, numbered when repeated, a long one cut with its extension', () => {
    assert.equal(startFileName('../../etc/passwd'), 'passwd');
    assert.equal(startFileName('C:\\Users\\me\\notes.md'), 'notes.md');
    assert.equal(startFileName('.env'), 'env');
    assert.equal(startFileName('a<b>:c"d|e?f*.txt'), 'abcdef.txt');
    assert.equal(startFileName('  two   spaces .pdf '), 'two spaces .pdf');
    assert.equal(startFileName(''), 'file');
    assert.equal(startFileName(42), 'file');
    const long = startFileName(`${'x'.repeat(300)}.pdf`);
    assert.equal(long.length, START_FILE_LIMITS.name);
    assert.ok(long.endsWith('.pdf'));
    assert.deepEqual(startFileNames(['a.md', 'A.md', 'a.md', 'b']), ['a.md', 'A (2).md', 'a (3).md', 'b']);
    assert.equal(startFileNames(Array.from({ length: 20 }, (_, i) => `${i}.txt`)).length, START_FILE_LIMITS.files);
  });

  test('saveStartFile: into sources/, a file there replaced, a folder of that name or a sources/ leading out refused', () => {
    const root = tempDir('open-artifacts-start-file-');
    assert.deepEqual(saveStartFile(root, 'a.txt', new TextEncoder().encode('one')), { path: 'sources/a.txt', size: 3 });
    assert.deepEqual(saveStartFile(root, 'a.txt', new TextEncoder().encode('two!')), { path: 'sources/a.txt', size: 4 });
    assert.equal(readFileSync(join(root, 'sources', 'a.txt'), 'utf8'), 'two!');
    mkdirSync(join(root, 'sources', 'dir'));
    assert.throws(() => saveStartFile(root, 'dir', new Uint8Array(1)), /is there already and is not a file/);
    const out = tempDir('open-artifacts-start-out-');
    const linked = tempDir('open-artifacts-start-linked-');
    symlinkSync(out, join(linked, 'sources'));
    assert.throws(() => saveStartFile(linked, 'x.txt', new Uint8Array(1)), /leaves the artifact folder/);
    assert.equal(existsSync(join(out, 'x.txt')), false);
  });
});

describe('the first request', () => {
  test('artifacts.create: it waits for a session, its page shows it, the answer has an agent adopt it and names the files', async () => {
    const made = await started({ prompt: 'long', values: { subject: 'Tidal power', source: 'https://example.com/tides' }, files: ['../notes.md', 'notes.md', '.hidden'] });
    assert.equal(made.type, 'page');
    assert.deepEqual(made.files, ['sources/notes.md', 'sources/notes (2).md', 'sources/hidden']);
    const record = daemon.store.require(made.id);
    assert.equal(made.prompt, startedTakeOverPrompt(record, made.typeTitle));
    assert.doesNotMatch(made.prompt, /Tidal power/, 'the request comes with adopt, not twice');

    const waiting = unownedOf(made.id);
    assert.equal(waiting.length, 1);
    const request = waiting[0]!.source!.requests[0]!;
    assert.ok(request.id.startsWith(START_REQUEST_PREFIX));
    assert.match(request.text!, /^Start this Brief kit: A long brief on Tidal power, with sources\./);
    assert.match(request.text!, /- Source \(source\): https:\/\/example\.com\/tides/, 'the address as the person gave it');
    assert.match(request.text!, /- Files: sources\/notes\.md, sources\/notes \(2\)\.md, sources\/hidden/);
    assert.match(waiting[0]!.text, /https:\/\/example\.com\/tides/, 'kept in the message too');
    assert.equal(stateOf(made.id, request.id), 'waiting');

    const shown = await boot(made.id);
    assert.equal(shown.startRequest, request.text);
    assert.equal(shown.prompt, made.prompt);
    assert.equal(shown.empty, false, 'the starter is there');
  });

  test('artifacts.source: the files into sources/, under the names the create answered; the person only', async () => {
    const made = await started({ values: { subject: 'Files' }, files: ['plan.pdf'] });
    const ok = await source(made.id, 'plan.pdf', new Uint8Array([1, 2, 3]));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { path: 'sources/plan.pdf', size: 3 });
    const root = daemon.store.require(made.id).root;
    assert.deepEqual([...readFileSync(join(root, 'sources', 'plan.pdf'))], [1, 2, 3]);

    // From inside an agent's session, from another origin, or as a form could send it: refused, nothing written.
    const agent = await source(made.id, 'agent.txt', 'x', { origin: state.url, 'x-open-artifacts-agent': 'dsh' });
    assert.equal(agent.status, 403);
    assert.equal(agent.body.code, 'not_granted');
    const other = await source(made.id, 'other.txt', 'x', { origin: 'http://evil.example' });
    assert.equal(other.status, 403);
    const form = await fetch(`${state.url}/api/open-artifacts.artifacts.source?id=${made.id}&name=form.txt`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: state.url }, body: 'x' });
    assert.equal(form.status, 403);
    for (const name of ['agent.txt', 'other.txt', 'form.txt']) assert.equal(existsSync(join(root, 'sources', name)), false, name);
    // The CLI's token may.
    const cli = await source(made.id, 'cli.txt', 'cli', { authorization: `Bearer ${state.token}` });
    assert.equal(cli.status, 200, JSON.stringify(cli.body));

    // Too large: refused by its length before it is read.
    const big = await fetch(`${state.url}/api/open-artifacts.artifacts.source?id=${made.id}&name=big.bin`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', origin: state.url },
      body: Buffer.alloc(START_FILE_LIMITS.bytes + 1),
    });
    assert.equal(big.status, 413);
    assert.equal(existsSync(join(root, 'sources', 'big.bin')), false);
  });

  test('refused before anything is made: files that are not names, or too many', async () => {
    const count = daemon.store.list().length;
    const notNames = await post<{ code: string }>('artifacts.create', { type: 'brief-kit', title: 'Bad', start: { values: { subject: 'x' }, files: [1] } });
    assert.equal(notNames.status, 400);
    const many = await post<{ code: string }>('artifacts.create', { type: 'brief-kit', title: 'Bad', start: { values: { subject: 'x' }, files: Array.from({ length: START_FILE_LIMITS.files + 1 }, (_, i) => `${i}.txt`) } });
    assert.equal(many.status, 400);
    assert.equal(daemon.store.list().length, count);
  });

  test('a start prompt that leaves the base to the agent: made as the first, and the note says how to make another instead', async () => {
    const folder = await post<{ folder: { id: string } }>('folders.create', { name: 'Reading' });
    assert.ok(folder.status < 300, JSON.stringify(folder.body));
    const make = async (body: Record<string, unknown>) => {
      const out = await post<Made>('artifacts.create', { type: 'open-kit', title: `Open ${++n}`, folder: join(home, `o-${n}`), ...body });
      assert.equal(out.status, 201, JSON.stringify(out.body));
      return { made: out.body, request: unownedOf(out.body.id)[0]!.source!.requests[0]! };
    };
    const start = { prompt: 'auto', values: { subject: 'Tides' }, request: 'Shown on the form' };

    const open = await make({ start });
    assert.equal(open.made.type, 'docs', "the template's first base");
    assert.match(open.request.note!, /^The person left it to you what to make this as\. The artifact is made already, with that template, as docs/);
    assert.match(open.request.note!, /Where it does not say, or you are unsure, keep docs: choose another only for what docs cannot do well, such as animation or interaction that carries the content \(a page\)\./);
    assert.match(open.request.note!, /When docs fits, build it in this artifact's own folder and create no other\./);
    assert.match(open.request.note!, /When page fits, make that one with Artifact \{action: "publish", type_url: "open-artifacts:\/\/type\/open-kit", base: "page", title\}, copy this artifact's sources\/ folder/);
    assert.match(open.request.note!, /\(its author's, not the person's\): Whatever fits Tides\.$/);
    assert.doesNotMatch(open.request.note!, /Do not create another one/);
    // Without the form's prompt (values only), the note says it too.
    const bare = await make({ start: { values: { subject: 'Tides' } } });
    assert.match(bare.request.note!, /^The person left it to you what to make this as\./);
    // Nor is any other option of the template something to ask about.
    for (const { request } of [open, bare]) assert.match(request.note!, /Options of the template the request does not mention are yours to settle, .*do not ask about them\./);

    // Filed in a library folder: the other one is to go there as well.
    const filed = await make({ start, folderId: folder.body.folder.id });
    assert.ok(filed.request.note!.includes(`title, library_folder: "${folder.body.folder.id}"}`), filed.request.note!);

    // A base the person picked, or one the start prompt names, is not the agent's to choose.
    for (const body of [{ start, base: 'page' }, { start: { ...start, prompt: 'web' } }]) {
      const picked = await make(body);
      assert.equal(picked.made.type, 'page');
      assert.match(picked.request.note!, /^The artifact is made already, with that template: .*Do not create another one/);
    }

    // The way out the note gives works for the session that takes it: the page is made, the empty doc leaves the list.
    const caller = { harness: 'claude-code', session: `open-${n}`, workspace: home };
    await daemon.tools.call('Artifact', { action: 'adopt', url: artifactUrl(open.made.id) }, caller);
    const page = await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/open-kit', base: 'page', title: 'Tides' }, caller);
    assert.equal(page.error, undefined, JSON.stringify(page.error));
    assert.equal(page.type_url, 'open-artifacts://type/page');
    const gone = await daemon.tools.call('Artifact', { action: 'delete', url: artifactUrl(open.made.id) }, caller);
    assert.equal(gone.error, undefined, JSON.stringify(gone.error));
    assert.equal(daemon.store.get(open.made.id), null);
  });

  test('no start prompt names a base: it is left to the agent all the same', async () => {
    writeOpenTemplate('plain-kit', [
      { id: 'brief', name: 'Brief', prompt: 'A brief on {{subject}}.' },
      { id: 'long', name: 'Long', prompt: 'All about {{subject}}.' },
    ]);
    const make = async (body: Record<string, unknown>) => {
      const out = await post<Made>('artifacts.create', { type: 'plain-kit', title: `Plain ${++n}`, folder: join(home, `p-${n}`), ...body });
      assert.equal(out.status, 201, JSON.stringify(out.body));
      return { made: out.body, note: unownedOf(out.body.id)[0]!.source!.requests[0]!.note! };
    };
    for (const start of [{ values: { subject: 'Tides' }, request: 'Shown' }, { prompt: 'long', values: { subject: 'Tides' }, request: 'Shown' }]) {
      const { made, note } = await make({ start });
      assert.equal(made.type, 'docs');
      assert.match(note, /^The person left it to you what to make this as\./);
    }
    const picked = await make({ start: { values: { subject: 'Tides' }, request: 'Shown' }, base: 'page' });
    assert.equal(picked.made.type, 'page');
    assert.match(picked.note, /^The artifact is made already, with that template: /);
  });

  test('the prompt the form showed is the request word for word; what only the agent needs goes beside it', async () => {
    const shown = 'Use the Open Artifacts template “Brief kit” (open-artifacts://type/brief-kit).\n\n- What to make: Long [long]\n- Subject: Tidal power\n- Also: One page, please.';
    const long = 'x'.repeat(300);
    const made = await started({ prompt: 'long', values: { subject: long }, request: `\n${shown}\n` });
    const waiting = unownedOf(made.id)[0]!;
    const request = waiting.source!.requests[0]!;
    assert.equal(request.text, shown);
    assert.match(request.note!, /^The artifact is made already, with that template: .*Do not create another one/);
    assert.match(request.note!, /the start "long" .*: A long brief on \(Subject, above\), with sources\./, "the template's words, with a long value named, not said again");
    assert.doesNotMatch(request.text!, /made already/);
    assert.match(waiting.text, /One page, please\.\n\n---\nThe artifact is made already/);
    assert.equal((await boot(made.id)).startRequest, shown, 'its page shows the prompt, not the note');

    // A new session has the prompt as its first words, what is typed after it, then the note.
    const app = await adapter('form-app-3', () => ({ started: true, session: `form3-${n}`, workspace: home }));
    try {
      const out = await post<StartSessionResult>('artifacts.start', { id: made.id, adapter: app.id, text: 'In blue' });
      assert.equal(out.status, 200, JSON.stringify(out.body));
      assert.ok(app.starts.at(-1)!.text.startsWith(`${shown}\n\nIn blue\n\n${request.note}\n\n`), app.starts.at(-1)!.text);
    } finally {
      await app.close();
    }

    const autoStart = await started({ values: { subject: 'Tidal power' }, request: 'Shown without prompt' });
    const autoReq = unownedOf(autoStart.id)[0]!.source!.requests[0]!;
    assert.match(autoReq.note!, /^The artifact is made already, with that template: .*Do not create another one/);
    assert.doesNotMatch(autoReq.note!, /The template's own words for the start/, 'Auto (no prompt picked on multi-prompt template) does not force prompts[0]');

    // The values are checked all the same; an empty one is written from them, as without it.
    const bad = (start: unknown) => post<{ code?: string }>('artifacts.create', { type: 'brief-kit', title: 'No', folder: join(home, 'no-request'), start });
    assert.equal((await bad({ prompt: 'medium', request: shown })).status, 400);
    assert.equal((await bad({ request: 7 })).status, 400);
    assert.equal((await bad({ request: 'x'.repeat(TEMPLATE_LIMITS.request + 1) })).status, 400);
    assert.equal(existsSync(join(home, 'no-request')), false);
    const empty = await started({ prompt: 'short', values: { subject: 'Written' }, request: '  ' });
    assert.match(unownedOf(empty.id)[0]!.source!.requests[0]!.text!, /^Start this Brief kit: A short brief on Written\./);
  });

  test('adopt: the session that adopts it gets the request as a message, and the page no longer shows it', async () => {
    const made = await started({ prompt: 'short', values: { subject: 'Adopted' } });
    const request = unownedOf(made.id)[0]!.source!.requests[0]!;
    const who = { harness: 'some-app', session: `adopt-${n}`, workspace: home };
    const adopted = await daemon.tools.call('Artifact', { action: 'adopt', url: artifactUrl(made.id) }, who);
    assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
    const messages = adopted.messages as string[];
    assert.equal(messages.length, 1);
    assert.match(messages[0]!, /Start this Brief kit: A short brief on Adopted\./);
    assert.equal(unownedOf(made.id).length, 0);
    assert.equal(stateOf(made.id, request.id), 'taken');
    const shown = await boot(made.id);
    assert.equal(shown.startRequest, undefined);
    assert.equal(shown.prompt, null);
  });

  test("artifacts.start: the request is the new session's first words, then anything typed, then how to take it over", async () => {
    const app = await adapter('form-app', () => ({ started: true, session: `form-${n}`, workspace: home }));
    try {
      const made = await started({ prompt: 'short', values: { subject: 'Started' } });
      const request = unownedOf(made.id)[0]!.source!.requests[0]!;
      const out = await post<StartSessionResult>('artifacts.start', { id: made.id, adapter: app.id, text: 'Keep it to one screen' });
      assert.equal(out.status, 200, JSON.stringify(out.body));
      const text = app.starts.at(-1)!.text;
      assert.ok(text.startsWith(`${request.text}\n\nKeep it to one screen\n\n`), text);
      assert.match(text, /call Artifact \{action: "adopt"/);
      // Taken: not handed to the session a second time, and its page no longer shows it.
      assert.equal(unownedOf(made.id).length, 0);
      assert.equal(stateOf(made.id, request.id), 'taken');
      const owner = { harness: 'form-app', session: out.body.session!, workspace: home };
      const handed = daemon.inbox.peek(sessionKeyOf(owner)!).filter((m) => m.artifactId === made.id && m.source?.requests?.some((r) => r.id === request.id));
      assert.equal(handed.length, 0);
      assert.equal((await boot(made.id)).startRequest, undefined);
    } finally {
      await app.close();
    }
  });

  test('artifacts.start with no session id: the request is in the first words, and adopting later gets it no second time', async () => {
    const app = await adapter('form-app-2', () => ({ started: true }));
    try {
      const made = await started({ prompt: 'short', values: { subject: 'No id' } });
      const request = unownedOf(made.id)[0]!.source!.requests[0]!;
      const out = await post<StartSessionResult>('artifacts.start', { id: made.id, adapter: app.id });
      assert.equal(out.status, 200, JSON.stringify(out.body));
      assert.match(app.starts.at(-1)!.text, /^Start this Brief kit: A short brief on No id\./);
      assert.equal(unownedOf(made.id).length, 0);
      assert.equal(stateOf(made.id, request.id), 'drafted');
      const adopted = await daemon.tools.call('Artifact', { action: 'adopt', url: artifactUrl(made.id) }, { harness: 'form-app-2', session: 'later', workspace: home });
      assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
      assert.equal(((adopted.messages as string[] | undefined) ?? []).length, 0);
    } finally {
      await app.close();
    }
  });

  test("the page's own prompt sent from the Ask pane: the person's words are only what they typed", async () => {
    const made = await started({ values: { subject: 'Asked' } });
    const prompt = (await boot(made.id)).prompt!;
    const asked = await post<{ via: string }>('artifacts.ask', { id: made.id, text: `Make it green\n\n${prompt}`, userText: 'Make it green' });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    await until(() => daemon.requests.of(made.id).some((r) => r.text === 'Make it green'), 5000);
  });
});
