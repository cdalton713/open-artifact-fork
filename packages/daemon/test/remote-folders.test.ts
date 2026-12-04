/**
 * Site library folders through a person's computer (this fork, FORK.md): a real daemon linked to a real Node host.
 * The agent's Artifact tool `folder` action, the daemon's `remotes.folders` route (the CLI's `open-artifact folder`)
 * and `artifacts.publish` with `siteFolder` (the CLI's `publish --folder`) all reach the site's folders.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { artifactIdOf, type DaemonState, type LibraryFolder, type ToolCallResult } from '@open-artifact/protocol';
import type { UserRecord } from '../../host/src/core/types.ts';
import type { RunningHost } from '../../host/src/node/host.ts';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { startRealHost, type RealHost } from './real-host.ts';

process.env.OPEN_ARTIFACT_LINK_RETRY_MS = '100';
process.env.OPEN_ARTIFACT_LINK_RESCAN_MS = '0';

let real: RealHost;
let host: RunningHost;
let ada: UserRecord;
let adaCookie: string;
let daemon: Daemon;
let state: DaemonState;
const shellDir = tempDir('open-artifact-shell-');
const caller = { harness: 'dsh', session: 'folders-1', workspace: tempDir('open-artifact-ws-') };

const tool = (args: Record<string, unknown>): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: args, caller });

before(async () => {
  real = await startRealHost();
  host = real.host;
  ({ user: ada, cookie: adaCookie } = await real.person('Ada', 'ada@example.com'));
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
  const start = await api<{ user_code: string }>(state, 'remotes.add', { name: 'cloud', host: real.app });
  assert.equal((await real.decide(adaCookie, start.user_code)).status, 200);
  const done = await api<{ status: string }>(state, 'remotes.add.wait', { name: 'cloud', ms: 20_000 });
  assert.equal(done.status, 'done');
  await until(() => host.link.presence.online(ada.id), 10_000);
});

after(async () => {
  daemon?.close();
  await real?.stop();
});

test('publish --folder files the artifact in a site folder, made when missing', async () => {
  const made = await tool({ action: 'publish', type_url: 'open-artifact://type/whiteboard', title: 'Board' });
  const id = artifactIdOf(String(made.url))!;
  const out = await api<{ folder?: { id: string; name: string } }>(state, 'artifacts.publish', { id, remote: 'cloud', siteFolder: 'Launches' });
  assert.equal(out.folder?.name, 'Launches');
  assert.deepEqual(await host.catalog.folderOf(id), { id: out.folder!.id, name: 'Launches' });
});

test('the agent manages folders and moves its published artifacts; a local-only one is refused', async () => {
  const listed = await tool({ action: 'folder', op: 'list' });
  assert.equal(listed.remote, 'cloud');
  assert.deepEqual((listed.folders as LibraryFolder[]).map((f) => f.name), ['Launches']);
  const created = await tool({ action: 'folder', op: 'create', name: 'Drafts' });
  assert.equal((created.folder as LibraryFolder).name, 'Drafts');

  const made = await tool({ action: 'publish', type_url: 'open-artifact://type/whiteboard', title: 'Sketch' });
  const local = await tool({ action: 'folder', op: 'move', url: made.url, folder: 'Drafts' });
  assert.equal((local.error as { code: string }).code, 'invalid_argument', 'not published yet');

  const id = artifactIdOf(String(made.url))!;
  await api(state, 'artifacts.publish', { id, remote: 'cloud' });
  const moved = await tool({ action: 'folder', op: 'move', url: made.url, folder: 'Drafts' });
  assert.equal(moved.error, undefined, JSON.stringify(moved.error));
  assert.equal((await host.catalog.folderOf(id))?.name, 'Drafts');

  assert.equal(((await tool({ action: 'folder', op: 'rename', folder: 'Drafts', name: 'Ideas' })).folder as LibraryFolder).name, 'Ideas');
  const ideas = (await host.catalog.folderNamed('Ideas'))!;
  assert.equal((await tool({ action: 'folder', op: 'delete', folder: 'Ideas' })).deleted, ideas.id);
  assert.equal(await host.catalog.folderOf(id), null);
  assert.ok(await host.catalog.getArtifact(id), 'the artifact stays');
});

test('the CLI route: remotes.folders lists, makes, moves and unfiles', async () => {
  const made = await tool({ action: 'publish', type_url: 'open-artifact://type/whiteboard', title: 'Notes' });
  const id = artifactIdOf(String(made.url))!;
  await api(state, 'artifacts.publish', { id, remote: 'cloud' });
  const created = await api<{ remote: string; folder: LibraryFolder }>(state, 'remotes.folders', { op: 'create', name: 'CLI' });
  assert.equal(created.remote, 'cloud');
  const moved = await api<{ id: string; folder: { name: string } | null }>(state, 'remotes.folders', { op: 'move', id, folder: 'CLI' });
  assert.equal(moved.folder?.name, 'CLI');
  const out = await api<{ folder: null }>(state, 'remotes.folders', { op: 'move', id, folder: null });
  assert.equal(out.folder, null);
  const names = (await api<{ folders: LibraryFolder[] }>(state, 'remotes.folders', { op: 'list' })).folders.map((f) => f.name);
  assert.ok(names.includes('CLI') && names.includes('Launches'));
});
