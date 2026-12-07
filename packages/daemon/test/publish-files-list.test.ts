/**
 * `Artifact publish` with `files` as a list, `[{path, content, encoding}]`: written when every item is whole, refused
 * with a fix (and nothing written or deleted) when an item is a guessed shape.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const caller = { harness: 'dsh', session: 'files-list-1', workspace: tempDir('open-artifacts-ws-') };

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const tool = (name: string, args: Record<string, unknown>): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller });

// 2026-11-30: [{path, text}] reported success and deleted the file; [{content}] wrote a file named "undefined".
test('a list of files with a guessed shape is refused and deletes nothing', async () => {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Listed', open: 'never' });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  const { url } = made;
  const root = String(made.root);
  const first = await tool('Artifact', { action: 'publish', url, files: { 'index.html': '<title>Listed</title>', 'notes/a.md': 'keep' } });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  for (const files of [[{ path: 'notes/a.md', text: 'new' }], [{ path: 'notes/a.md' }], [{ content: 'x' }], ['notes/a.md']]) {
    const res = await tool('Artifact', { action: 'publish', url, files });
    const error = res.error as { code: string; fix?: string } | undefined;
    assert.equal(error?.code, 'invalid_argument', JSON.stringify(files));
    assert.match(String(error?.fix), /"<rel\/path>"/);
  }
  assert.equal(readFileSync(join(root, 'notes/a.md'), 'utf8'), 'keep');
  assert.equal(existsSync(join(root, 'undefined')), false);

  const listed = await tool('Artifact', {
    action: 'publish',
    url,
    files: [
      { path: 'notes/b.md', content: 'b' },
      { path: 'img/a.bin', content: Buffer.from([0, 1, 2]).toString('base64'), encoding: 'base64' },
      { path: 'notes/a.md', content: null },
    ],
  });
  assert.equal(listed.error, undefined, JSON.stringify(listed.error));
  assert.equal(readFileSync(join(root, 'notes/b.md'), 'utf8'), 'b');
  assert.deepEqual([...readFileSync(join(root, 'img/a.bin'))], [0, 1, 2]);
  assert.equal(existsSync(join(root, 'notes/a.md')), false);
});
