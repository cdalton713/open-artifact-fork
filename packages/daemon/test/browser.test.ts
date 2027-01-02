import { tempDir } from './helpers.ts';

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { SessionRef } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

// Pages the agent opens go to this computer's browser for harnesses whose profile says `open: "browser"`.
let daemon: Daemon;
const browsed: string[] = [];
const workspace = tempDir('open-artifacts-browser-ws-');
const plugin: SessionRef = { harness: 'claude-code', session: 'browser-test', workspace };
const plain: SessionRef = { harness: 'cli', session: null, workspace };
let boardView = '';

before(async () => {
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: shellDir, browse: (url) => (browsed.push(url), true) });
});

after(() => daemon.close());

const create = async (caller: SessionRef, title: string) =>
  (await daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title, open: 'after_first_write' }, caller)) as Record<string, any>;

test('browser: open shows the page in the browser for a plugin harness, and nowhere for one without', async () => {
  const made = await create(plugin, 'Board');
  const opened = (await daemon.tools.call('Artifact', { action: 'open', url: made.url, panel: 'share' }, plugin)) as Record<string, any>;
  assert.equal(opened.opened, true);
  assert.equal(opened.opened_in, 'browser');
  assert.equal(browsed.at(-1), opened.view_url);
  assert.match(String(opened.view_url), /\/a\/art_.*\?panel=share$/);
  boardView = made.view_url;

  const count = browsed.length;
  const theirs = await create(plain, 'Plain board');
  assert.equal(theirs.open, undefined);
  assert.ok(theirs.note);
  const shown = (await daemon.tools.call('Artifact', { action: 'open', url: theirs.url }, plain)) as Record<string, any>;
  assert.equal(shown.opened, false);
  assert.equal(browsed.length, count);
});

test('browser: a page never opens in the computer\'s browser by itself; the agent opens it, in its built-in browser first', async () => {
  // Agent apps with a browser of their own (Codex, Cursor, Claude) show the page there: a second copy in the
  // computer's browser would be in the way.
  const made = await create(plugin, 'Later board');
  assert.equal(made.open, undefined);
  assert.match(String(made.note), /Nothing opens by itself here.*built-in browser/);
  assert.match(String(made.next), /open view_url in your app's built-in browser.*Artifact \{action: "open", url\}/);
  const count = browsed.length;
  writeFileSync(join(made.root, 'board.json'), '{}');
  await new Promise((done) => setTimeout(done, 3000)); // longer than the daemon's poll and settle for a first write
  assert.equal(browsed.length, count);
  assert.equal(browsed.filter((u) => u.startsWith(boardView)).length, 1);
});

test('browser: an openEarly type (motion) tells the agent to show the page right after the first playable batch', async () => {
  const made = (await daemon.tools.call(
    'Artifact',
    { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Early preview', open: 'after_first_write' },
    plugin,
  )) as Record<string, any>;
  assert.equal(made.open, undefined);
  assert.match(String(made.note), /right after the first playable batch.*built-in browser/);
  assert.match(String(made.instructions), /Show the page right after your first playable batch.*built-in browser/);
  assert.match(String(made.next), /write the first playable batch into root, then show it right away.*built-in browser/);
});

test('browser: Antigravity publish delivers rules preferring the built-in Browser pane over ShowArtifact', async () => {
  const antigravity: SessionRef = { harness: 'antigravity', session: 'ag-browser-test', workspace };
  const made = (await daemon.tools.call(
    'Artifact',
    { action: 'publish', type_url: 'open-artifacts://type/motion', title: 'Antigravity film', open: 'after_first_write' },
    antigravity,
  )) as Record<string, any>;
  assert.equal(made.open, undefined);
  assert.match(String(made.rules), /Antigravity.*built-in Browser pane/s);
  assert.match(String(made.rules), /browser.*subagent/i);
  assert.match(String(made.rules), /Do not use ShowArtifact in place of the built-in browser/);
  const instructions = String(made.instructions);
  assert.ok(instructions.startsWith("# Antigravity's rules\n"), 'Antigravity rules come first in publish instructions');
  assert.ok(instructions.includes('built-in Browser pane'));
});

test('browser: a card opens its artifact at the page shown where its host drops the address, and nothing but a place gets through', async () => {
  const made = await create(plugin, 'Card board');
  const state = (await readDaemon())!;
  const card = async (args: Record<string, unknown>) => {
    const response = await fetch(`${state.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}`, 'x-open-artifacts-harness': 'codex', 'x-open-artifacts-ui': '1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ArtifactPreview', arguments: { url: made.url, ...args } } }),
    });
    return ((await response.json()) as { result: { isError?: boolean; structuredContent?: unknown } }).result;
  };
  const count = browsed.length;
  assert.deepEqual((await card({ open: '#page-p2' })).structuredContent, { opened: true });
  assert.deepEqual((await card({ open: '' })).structuredContent, { opened: true });
  assert.deepEqual(browsed.slice(count), [`${made.view_url}#page-p2`, made.view_url]);
  for (const open of ['#a&calc', '#a b', '/a/other', '?panel=share', '#"x"', '#a\nb', true]) assert.equal((await card({ open })).isError, true, String(open));
  assert.equal(browsed.length, count + 2);
});
