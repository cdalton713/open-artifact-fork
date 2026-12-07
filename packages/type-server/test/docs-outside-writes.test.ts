/**
 * A doc written by two processes at once: the server holds it open while the agent's script writes the folder (it could
 * not reach the server: a sandbox without the network, or no server record to find). The server reads again what the
 * script wrote, its open pages hear of it as the agent's, and neither writer's work is lost.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import type { Viewer } from '@openartifactsai/runtime/capabilities';
import type { DocFrame } from '@openartifactsai/runtime/doc-api';
import { runDocAction } from '../src/docs/actions.ts';
import { birth } from '../src/docs/calls.ts';
import { DocHost } from '../src/docs/host.ts';
import { DocStore, StoreError, WRITE_LOCK_FILE, docDirOf } from '../src/docs/store.ts';

type Json = Record<string, unknown>;

const owner = { id: 'owner', name: 'Ada' };
const ownerViewer: Viewer = { id: 'owner', name: 'Ada', role: 'owner' };
/** The actions module as the writing process imports it: a URL, since `import()` takes no Windows path. */
const ACTIONS = new URL('../src/docs/actions.ts', import.meta.url).href;

const dirs: string[] = [];
function newDoc(): string {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-outside-'));
  dirs.push(root);
  const made = birth(docDirOf(root), { name: 'Hiring plan', doc: { markdown: '# Hiring plan\n\nFirst paragraph from the start.' } }, owner);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return root;
}

/** What the agent's script does when it reaches no server: the call runs on the folder. */
const script = (root: string, name: 'update' | 'batch', call: Json) => runDocAction(name, { call }, { root, owner });

const addTab = (root: string, name: string, markdown: string) =>
  script(root, 'batch', {
    batch: [
      { $lid: 't', verb: 'create', object: 'file', payload: { name } },
      { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:t' }, markdown } },
    ],
  });
const appendTo = (tab: string, markdown: string) => ({ ref: { object: 'node', id: tab }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: markdown } } }] } });

const manifestOf = (root: string) => JSON.parse(readFileSync(join(docDirOf(root), 'doc.json'), 'utf8')) as { head: number; tabs: Record<string, { name: string }> };
const tabText = (root: string, tab: string) => readFileSync(join(docDirOf(root), 'tabs', `${tab}.json`), 'utf8');

/** Every block id in a tab file, at any depth. */
function blockIds(root: string, tab: string): string[] {
  const ids: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      const record = value as Json;
      if (typeof record.id === 'string') ids.push(record.id);
      for (const child of Object.values(record)) if (typeof child === 'object') visit(child);
    }
  };
  visit((JSON.parse(tabText(root, tab)) as Json).blocks);
  return ids;
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('a doc the agent\'s script writes while the server holds it', () => {
  let root: string;
  let host: DocHost;
  let frames: DocFrame[];
  let outside: number;
  let first: string;

  beforeEach(() => {
    root = newDoc();
    frames = [];
    outside = 0;
    host = new DocHost({ root, owner, emit: (frame) => frames.push(frame), log: () => {}, outsideWrite: () => outside++ });
    first = host.project().files[0]!.id;
    host.read(first, ownerViewer);
  });

  afterEach(() => host.stopNoticing());

  it('reads what the script wrote: reads, the session and the project show it', async () => {
    const before = host.project();
    assert.equal((await addTab(root, 'Interview loop', '## Interview loop\n\nFour rounds.')).body.ok, true);
    assert.equal((await script(root, 'update', appendTo(first, 'A line the script added.'))).body.ok, true);

    const project = host.project();
    assert.deepEqual(project.files.map((file) => file.name), ['Tab 1', 'Interview loop']);
    assert.ok(project.head > before.head);
    assert.match(JSON.stringify(host.read(first, ownerViewer).doc), /A line the script added/);
    assert.equal(host.session('page-a', ownerViewer).project.files.length, 2);
  });

  it('tells the open pages, as the agent\'s write, when it notices on its own', async () => {
    host.notice();
    assert.equal(frames.length, 0, 'nothing changed yet');
    await addTab(root, 'Interview loop', '## Interview loop\n\nFour rounds.');
    await script(root, 'update', appendTo(first, 'A line the script added.'));
    host.notice();
    const project = frames.find((frame) => frame.kind === 'project');
    assert.ok(project && project.kind === 'project');
    assert.deepEqual(project.project.files.map((file) => file.name), ['Tab 1', 'Interview loop']);
    const tab = frames.find((frame) => frame.kind === 'tab');
    assert.ok(tab && tab.kind === 'tab');
    assert.equal(tab.tab, first);
    assert.equal(tab.by, 'agent');
    assert.ok(tab.blocks?.length, 'the blocks it changed are named');
    assert.equal(outside, 1);
    frames.length = 0;
    host.notice();
    assert.equal(frames.length, 0, 'heard once');
  });

  it('keeps the script\'s work when the page writes next, and gives out no id twice', async () => {
    await addTab(root, 'Interview loop', '## Interview loop\n\nFour rounds.');
    await script(root, 'update', appendTo(first, 'A line the script added.'));
    // The agent writes through the server next (its own session's counter was moved on by the script).
    assert.equal(host.agentCall({ tool: 'update', ...appendTo(first, 'A line through the server.') }).body.ok, true);
    // A person types in the open page.
    const page = host.session('page-a', ownerViewer);
    const doc = host.read(first, ownerViewer);
    const answer = host.call({ sess: page.sess!, member: { verb: 'update', ref: { object: 'node', id: page.project.files[0]!.content.id }, payload: { ifRev: doc.rev, ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: 'Typed by the person.' } } }] } } }, 'page-a', ownerViewer);
    assert.equal(answer.verdict, 'allow', JSON.stringify(answer));

    const manifest = manifestOf(root);
    assert.deepEqual(Object.values(manifest.tabs).map((tab) => tab.name), ['Tab 1', 'Interview loop']);
    const text = tabText(root, first);
    for (const line of ['First paragraph', 'A line the script added', 'A line through the server', 'Typed by the person']) assert.ok(text.includes(line), `${line} is on disk`);
    const ids = blockIds(root, first);
    assert.equal(new Set(ids).size, ids.length, `no block id twice: ${ids.join(' ')}`);
  });

  it('notices on its own once pages are open (every second)', async () => {
    host.startNoticing();
    await script(root, 'update', appendTo(first, 'A line the script added.'));
    const started = Date.now();
    while (!frames.some((frame) => frame.kind === 'tab') && Date.now() - started < 5_000) await new Promise((done) => setTimeout(done, 50));
    assert.ok(frames.some((frame) => frame.kind === 'tab' && frame.by === 'agent'), 'the tab frame came');
  });

  it('exports what the script wrote', async () => {
    await script(root, 'update', appendTo(first, 'A line the script added.'));
    const answer = await runDocAction('export', { format: 'markdown' }, { root, owner, host });
    assert.match(String(answer.body.markdown), /A line the script added/);
  });
});

describe('the doc\'s write lock', () => {
  it('lets one writer at a time in, across processes, and is let go after', async () => {
    const root = newDoc();
    const lock = join(docDirOf(root), WRITE_LOCK_FILE);
    // Another live process holds it (this one's parent, as far as the child can tell).
    writeFileSync(lock, `${process.pid}\n`);
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { runDocAction } = await import(${JSON.stringify(ACTIONS)});
         const started = Date.now();
         console.log('ready');
         const answer = await runDocAction('update', { call: ${JSON.stringify(appendTo('', 'Written once the lock was free.'))} }, { root: ${JSON.stringify(root)}, owner: { id: 'owner', name: 'Ada' } });
         console.log(JSON.stringify({ ok: answer.body.ok, waited: Date.now() - started }));`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const exited = new Promise((done) => child.once('exit', done));
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    while (!out.includes('ready')) {
      assert.ok(child.exitCode === null && child.signalCode === null, 'the writing process ended before it was ready');
      await new Promise((done) => setTimeout(done, 20));
    }
    await new Promise((done) => setTimeout(done, 400));
    assert.ok(!tabText(root, Object.keys(manifestOf(root).tabs)[0]!).includes('Written once'), 'nothing written while the lock was held');
    rmSync(lock);
    await exited;
    const result = JSON.parse(out.slice(out.indexOf('{'))) as { ok: boolean; waited: number };
    assert.equal(result.ok, true);
    assert.ok(result.waited >= 300, `it waited (${result.waited} ms)`);
    assert.ok(!existsSync(lock), 'and let go of it');
  });

  it('takes over a lock its writer left when it died', () => {
    const root = newDoc();
    const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
    writeFileSync(join(docDirOf(root), WRITE_LOCK_FILE), `${gone.stdout.trim()}\n`);
    const store = DocStore.open(docDirOf(root));
    const started = Date.now();
    store.sync();
    assert.ok(Date.now() - started < 1_000);
  });

  it('refuses a write as busy when the other writer keeps it too long', () => {
    const root = newDoc();
    writeFileSync(join(docDirOf(root), WRITE_LOCK_FILE), `${process.ppid}\n`);
    const store = DocStore.open(docDirOf(root));
    assert.throws(
      () => store.sync(),
      (error: unknown) => error instanceof StoreError && error.code === 'BUSY',
    );
  });

  it('takes no lock file for a server that is the folder\'s only writer', () => {
    const root = newDoc();
    const lock = join(docDirOf(root), WRITE_LOCK_FILE);
    writeFileSync(lock, `${process.ppid}\n`);
    const host = new DocHost({ root, owner, emit: () => {}, log: () => {}, lock: 'process' });
    assert.equal(host.agentCall({ tool: 'update', ...appendTo('', 'Hosted write.') }).body.ok, true);
    assert.ok(existsSync(lock), 'the file is not its business');
  });
});
