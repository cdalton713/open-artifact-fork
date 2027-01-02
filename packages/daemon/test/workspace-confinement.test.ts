/**
 * Workspace confinement: a daemon run with `workspaceFoldersOnly: true`, as a sandboxed host runs it: every folder an
 * agent makes, reads or writes, and every file an action names, stays in that session's workspace.
 *
 *  (a) A folder outside the workspace (absolute, or `..`) and a session with no workspace are refused; nothing is made.
 *  (b) A link in an artifact folder that leads out: a publish through it writes nothing outside, a read through it
 *      returns nothing from outside, and the static page's `/_root/` does not serve it.
 *  (c) Action arguments: a path outside the workspace (upload's `file`, docs `import`'s `file` and `export`'s `out`)
 *      never reaches the type's server; the same calls with files in the workspace work.
 *  (d) ArtifactData: `file_path` and `out_file` outside the workspace are refused; a stale `if_match` answers
 *      `conflict` with `executionStatus: "not_executed"`, and nothing changed.
 *  (e) Listing: an artifact made at the workspace's top (`folder: "."`) is listed for another session there; a
 *      session in another workspace sees it under neither `mine` nor `all`.
 *  (f) A workspace replaced by another folder at the same path (moved away, a new one made): its artifacts are
 *      refused (`not_granted`), and neither their pages nor their zips are served.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import type { DaemonState, SessionRef, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BUILTIN_TYPES = path.join(REPO, 'artifact-types');
const SECRET = 'TOP SECRET: not for the sandbox';

const missing = ['docs', 'whiteboard'].filter((type) => !fs.existsSync(path.join(BUILTIN_TYPES, type, 'scripts', 'cli.mjs')));
const skip = missing.length ? `not built (npm run build): ${missing.join(', ')}` : false;

/** GET `pathname` on the daemon's port with `Host: host` (a static entry's origin): the status and the body. */
function getAs(port: number, host: string, pathname: string): Promise<{ status: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: pathname, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('workspace confinement: a daemon run with workspaceFoldersOnly', { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let workspace: string;
  let outside: string;
  let otherWorkspace: string;
  let caller: SessionRef;
  let peer: SessionRef;
  let stranger: SessionRef;
  let note: ToolCallResult & Record<string, any>;
  let board: ToolCallResult & Record<string, any>;

  const tool = (name: string, args: Record<string, unknown>, who = caller) =>
    api<ToolCallResult & Record<string, any>>(state, 'tools.call', { name, arguments: args, caller: who });
  const idOf = (url: unknown): string => String(url).split('/').at(-1)!;
  const make = async (type: string, title: string, extra: Record<string, unknown> = {}, who = caller) => {
    const made = await tool('Artifact', { action: 'publish', type_url: `open-artifacts://type/${type}`, title, open: 'never', ...extra }, who);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    return made;
  };

  before(async () => {
    const root = tempDir('open-artifacts-confinement-');
    workspace = path.join(root, 'work');
    outside = path.join(root, 'outside');
    otherWorkspace = path.join(root, 'other-work');
    const types = path.join(root, 'types');
    for (const dir of [workspace, outside, otherWorkspace, types]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), SECRET);
    fs.writeFileSync(path.join(outside, 'notes.md'), `# Outside\n\n${SECRET}\n`);
    fs.writeFileSync(path.join(outside, 'doc.json'), JSON.stringify({ secret: SECRET }));
    const noteDir = path.join(types, 'note');
    fs.mkdirSync(noteDir);
    fs.writeFileSync(path.join(noteDir, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(noteDir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');

    process.env.OPEN_ARTIFACTS_USER_TYPES = types;
    process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = BUILTIN_TYPES;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = path.join(root, 'type-servers');

    const shellDir = tempDir('open-artifacts-shell-');
    daemon = await startDaemon({ port: 0, quiet: true, workspaceFoldersOnly: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
    state = (await readDaemon())!;
    caller = { harness: 'e2e', session: 'confined-1', workspace };
    peer = { harness: 'e2e', session: 'confined-2', workspace };
    stranger = { harness: 'e2e', session: 'elsewhere-1', workspace: otherWorkspace };
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) refuses a folder outside the workspace and a session without one, and makes nothing', async () => {
    const attempt = (folder: string, who = caller) => tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/note', title: 'Escape', folder, open: 'never' }, who);
    assert.equal((await attempt(path.join(outside, 'made'))).error?.code, 'not_granted');
    assert.equal((await attempt(path.join('..', 'outside', 'made-too'))).error?.code, 'not_granted');
    assert.equal((await attempt('inside', { ...caller, workspace: null })).error?.code, 'not_granted');
    assert.deepEqual(fs.readdirSync(outside).sort(), ['doc.json', 'notes.md', 'secret.txt']);
    const made = await make('note', 'Inside', { folder: 'inside' });
    assert.equal(made.root, path.join(workspace, 'inside'));
  });

  it('(b) a link in the artifact folder that leads out: no write through it, no read, no page', async () => {
    const made = await make('note', 'Linked note', { folder: 'linked' });
    note = made;
    const written = await tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': '<!doctype html><h1>Mine</h1>' } });
    assert.equal(written.error, undefined, JSON.stringify(written.error));
    fs.symlinkSync(outside, path.join(made.root, 'leak'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(made.root, 'secret.txt'));

    const through = await tool('Artifact', { action: 'publish', url: made.url, files: { 'leak/planted.txt': 'planted' } });
    assert.ok(through.error, 'a write through the link is refused');
    assert.equal(fs.existsSync(path.join(outside, 'planted.txt')), false);
    const over = await tool('Artifact', { action: 'publish', url: made.url, files: { 'secret.txt': 'overwritten' } });
    assert.ok(over.error || fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8') === SECRET, 'the file outside is never overwritten');
    assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), SECRET);

    const read = await tool('Artifact', { action: 'read', url: made.url, paths: ['secret.txt', 'leak/notes.md', 'index.html'] });
    assert.ok(!JSON.stringify(read).includes(SECRET), `a read through a link returns nothing from outside: ${JSON.stringify(read).slice(0, 400)}`);
    assert.match(String(read.files.find((f: { path: string }) => f.path === 'index.html')?.content), /Mine/);

    const host = `${idOf(made.url)}.frame.localhost:${daemon.port}`;
    const page = await getAs(daemon.port, host, '/_root/index.html');
    assert.equal(page.status, 200);
    assert.match(page.body, /Mine/);
    for (const rel of ['/_root/secret.txt', '/_root/leak/secret.txt']) {
      const leaked = await getAs(daemon.port, host, rel);
      assert.equal(leaked.status, 404, rel);
      assert.ok(!leaked.body.includes(SECRET), rel);
    }
  });

  it('(c) an action takes files in the workspace only: upload, docs import and export', async () => {
    board = await make('whiteboard', 'Board', { folder: 'board' });
    const call = (url: string, name: string, args: Record<string, unknown>) => tool('Artifact', { action: 'call', url, name, args });

    const upload = await call(board.url, 'upload', { file: path.join(outside, 'secret.txt') });
    assert.equal(upload.error?.code, 'not_granted', JSON.stringify(upload));
    assert.match(String(upload.error?.message), /outside this session's workspace/);
    fs.writeFileSync(path.join(workspace, 'picture.txt'), 'a file of the workspace');
    const ok = await call(board.url, 'upload', { file: path.join(workspace, 'picture.txt') });
    assert.equal(ok.error, undefined, JSON.stringify(ok.error));

    const doc = await make('docs', 'Doc', { folder: 'doc' });
    const imported = await call(doc.url, 'import', { file: path.join(outside, 'notes.md') });
    assert.equal(imported.error?.code, 'not_granted', JSON.stringify(imported));
    assert.equal((await call(doc.url, 'import', { file: `file://${path.join(outside, 'notes.md')}` })).error?.code, 'not_granted');
    fs.writeFileSync(path.join(workspace, 'plan.md'), '# Plan\n\nInside the workspace.\n');
    const fine = await call(doc.url, 'import', { file: path.join(workspace, 'plan.md') });
    assert.equal(fine.error, undefined, JSON.stringify(fine.error));

    const out = path.join(outside, 'export.md');
    const exported = await call(doc.url, 'export', { format: 'markdown', out });
    assert.equal(exported.error?.code, 'not_granted', JSON.stringify(exported));
    assert.equal(fs.existsSync(out), false);
    fs.symlinkSync(outside, path.join(workspace, 'exports-link'), process.platform === 'win32' ? 'junction' : 'dir');
    const linked = await call(doc.url, 'export', { format: 'markdown', out: path.join(workspace, 'exports-link', 'linked.md') });
    assert.equal(linked.error?.code, 'not_granted', JSON.stringify(linked));
    assert.equal(fs.existsSync(path.join(outside, 'linked.md')), false);
    const kept = await call(doc.url, 'export', { format: 'markdown', out: path.join(workspace, 'exports', 'doc.md') });
    assert.equal(kept.error, undefined, JSON.stringify(kept.error));
    assert.match(fs.readFileSync(path.join(workspace, 'exports', 'doc.md'), 'utf8'), /Inside the workspace/);
  });

  it('(d) ArtifactData: file_path and out_file stay in the workspace; a stale if_match is not executed', async () => {
    const url = board.url;
    const item = { type: 'note', x: 0, y: 0, text: 'Hello', color: 'yellow' };
    const set = await tool('ArtifactData', { action: 'set', url, path: 'elements/n1', data: item });
    assert.equal(set.error, undefined, JSON.stringify(set.error));
    const got = await tool('ArtifactData', { action: 'get', url, path: 'elements/n1' });
    assert.equal(typeof got.sha256, 'string');

    const stale = await tool('ArtifactData', { action: 'set', url, path: 'elements/n1', data: { ...item, text: 'Changed' }, if_match: 'b'.repeat(64) });
    assert.equal(stale.error?.code, 'conflict', JSON.stringify(stale));
    assert.equal(stale.executionStatus, 'not_executed');
    assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'elements/n1' })).data.text, 'Hello');

    const imported = await tool('ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: 'elements/n2', file_path: path.join(outside, 'doc.json') }] });
    assert.equal(imported.error?.code, 'not_granted', JSON.stringify(imported));
    assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'elements/n2' })).exists, false);

    const away = await tool('ArtifactData', { action: 'get', url, path: 'elements/n1', out_file: path.join(outside, 'dump.json') });
    assert.equal(away.error?.code, 'not_granted', JSON.stringify(away));
    assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'elements/n1', out_file: '../outside/dump.json' })).error?.code, 'not_granted');
    assert.equal(fs.existsSync(path.join(outside, 'dump.json')), false);
    const saved = await tool('ArtifactData', { action: 'get', url, path: 'elements/n1', out_file: 'out/n1.json' });
    assert.equal(saved.out_file, path.join(workspace, 'out', 'n1.json'));
    assert.equal(JSON.parse(fs.readFileSync(saved.out_file, 'utf8')).data.text, 'Hello');
  });

  it('(e) an artifact at the workspace top is listed for the workspace, and never for another one', async () => {
    const top = await make('note', 'Workspace top note', { folder: '.' });
    assert.equal(top.root, workspace);
    const listed = await tool('Artifact', { action: 'list', query: 'workspace top' }, peer);
    assert.deepEqual(listed.artifacts.map((a: { url: string }) => a.url), [top.url], 'another session in the same workspace sees it');
    for (const scope of ['mine', 'all']) {
      const elsewhere = await tool('Artifact', { action: 'list', scope }, stranger);
      assert.deepEqual(elsewhere.artifacts, [], `a session in another workspace sees nothing of this one (scope ${scope})`);
    }
  });

  it('(f) a replaced workspace: its artifacts are refused and not served', async (t) => {
    const host = `${idOf(note.url)}.frame.localhost:${daemon.port}`;
    assert.equal((await getAs(daemon.port, host, '/_root/index.html')).status, 200);
    try {
      fs.renameSync(workspace, `${workspace}-moved`);
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return t.skip('Windows holds the open workspace directory handle');
      throw error;
    }
    fs.mkdirSync(path.join(workspace, 'linked'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'linked', 'index.html'), '<!doctype html><h1>Planted</h1>');

    const read = await tool('Artifact', { action: 'read', url: note.url, path: 'index.html' });
    assert.equal(read.error?.code, 'not_granted', JSON.stringify(read));
    const write = await tool('Artifact', { action: 'publish', url: note.url, files: { 'index.html': 'x' } });
    assert.equal(write.error?.code, 'not_granted', JSON.stringify(write));
    assert.equal(fs.readFileSync(path.join(workspace, 'linked', 'index.html'), 'utf8'), '<!doctype html><h1>Planted</h1>');
    const page = await getAs(daemon.port, host, '/_root/index.html');
    assert.equal(page.status, 404);
    assert.ok(!page.body.includes('Planted'));
    const zip = await fetch(`${state.url}/api/open-artifacts.artifact.archive?id=${idOf(note.url)}`, { headers: { Authorization: `Bearer ${state.token}` } });
    assert.notEqual(zip.status, 200, 'the zip of a replaced folder is refused');
    const checked = await tool('Artifact', { action: 'call', url: board.url, name: 'check', args: {} });
    assert.equal(checked.error?.code, 'not_granted', JSON.stringify(checked));
  });
});
