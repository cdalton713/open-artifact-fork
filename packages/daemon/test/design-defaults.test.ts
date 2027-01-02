/**
 * Default design systems in this computer's library: the one a folder names (`folders.update` with `designSystem`,
 * inherited by the folders inside it, only a design system filed in it or above it), and the person's own
 * (`design-systems.default`, never from an agent's session). `Artifact quickstart` and `list {type: "design-system"}`
 * put the one that applies first, marked `default`; a default in the trash stops applying.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { type ArtifactView, type DaemonState, type FolderResponse, type FoldersResponse, type FolderView } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const home = tempDir('open-artifacts-design-defaults-');
let n = 0;

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

async function post<T>(name: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: state.url, ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function get<T>(name: string): Promise<T> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`);
  assert.equal(response.status, 200);
  return (await response.json()) as T;
}

async function folder(name: string, parentId: string | null = null): Promise<FolderView> {
  const made = await post<FolderResponse>('folders.create', { name, parentId });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.folder;
}

async function artifact(type: string, title: string, folderId?: string): Promise<ArtifactView> {
  const made = await post<ArtifactView>('artifacts.create', { type, title, folder: join(home, `a-${++n}`), ...(folderId ? { folderId } : {}) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body;
}

const folderNow = async (id: string): Promise<FolderView> => (await get<FoldersResponse>('folders')).folders.find((f) => f.id === id)!;
const caller = { harness: 'myide', session: 'design-defaults', workspace: home };
type Item = { url: string; default?: string };
const marked = (items: Item[] = []) => items.filter((item) => item.default !== undefined).map((item) => ({ url: item.url, default: item.default }));
const related = async (extra: Record<string, unknown> = {}) =>
  ((await daemon.tools.call('Artifact', { action: 'quickstart', type: 'design', ...extra }, caller)) as { related?: Item[] }).related;
const systems = async (extra: Record<string, unknown> = {}) =>
  ((await daemon.tools.call('Artifact', { action: 'list', type: 'design-system', scope: 'all', ...extra }, caller)) as { artifacts: Item[] }).artifacts;

test("a folder names a design system for itself and the folders inside it; the person's own is the fallback", async () => {
  const productA = await folder('Product A');
  const team = await folder('Team', productA.id);
  const productB = await folder('Product B');
  const systemA = await artifact('design-system', 'A system', productA.id);
  const systemB = await artifact('design-system', 'B system', productB.id);
  const mine = await artifact('design-system', 'My system');
  const board = await artifact('design', 'A canvas', productA.id);

  // Only a design system, filed in the folder or above it.
  for (const bad of [systemB.id, board.id, 'art_nothere']) {
    const refused = await post<{ code: string }>('folders.update', { id: team.id, designSystem: bad });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'design_system_invalid');
  }
  // Not from an agent's session.
  const folderFromAgent = await post<{ code: string }>('folders.update', { id: productA.id, designSystem: systemA.url }, { 'x-open-artifacts-agent': 'myide' });
  assert.equal(folderFromAgent.status, 403, JSON.stringify(folderFromAgent.body));
  assert.equal((await folderNow(productA.id)).designSystem, undefined);
  const named = await post<FolderResponse>('folders.update', { id: productA.id, designSystem: systemA.url });
  assert.equal(named.status, 200, JSON.stringify(named.body));
  assert.deepEqual(named.body.folder.designSystem, { id: systemA.id, title: 'A system', from: productA.id });
  assert.equal((await post<FolderResponse>('folders.update', { id: productB.id, designSystem: systemB.id })).status, 200);
  assert.deepEqual((await folderNow(team.id)).designSystem, { id: systemA.id, title: 'A system', from: productA.id });

  // The person's own: not from an agent's session.
  const fromAgent = await post<{ code: string }>('design-systems.default', { id: mine.id, level: 'you', on: true }, { 'x-open-artifacts-agent': 'myide' });
  assert.equal(fromAgent.status, 403);
  assert.equal((await post<{ code: string }>('design-systems.default', { id: mine.id, level: 'site', on: true })).status, 400);
  assert.equal((await post<{ code: string }>('design-systems.default', { id: board.id, level: 'you', on: true })).body.code, 'design_system_invalid');
  assert.deepEqual((await post('design-systems.default', { id: mine.id, level: 'you', on: true })).body, { you: mine.id });
  assert.deepEqual((await get<{ artifacts: ArtifactView[] }>('artifacts')).artifacts.find((a) => a.id === mine.id)?.designDefault, { you: true });

  // Each product folder's own for a new artifact filed there; the person's own elsewhere.
  assert.deepEqual(marked(await related({ library_folder: productA.id })), [{ url: systemA.url, default: 'folder' }]);
  assert.deepEqual(marked(await related({ library_folder: productB.id })), [{ url: systemB.url, default: 'folder' }]);
  assert.deepEqual(marked(await related({ library_folder: team.id })), [{ url: systemA.url, default: 'folder' }]);
  assert.deepEqual(marked(await related()), [{ url: mine.url, default: 'you' }]);
  const listed = await systems({ library_folder: productB.id });
  assert.equal(listed[0]?.url, systemB.url);
  assert.deepEqual(marked(listed), [{ url: systemB.url, default: 'folder' }]);
  const unknown = (await daemon.tools.call('Artifact', { action: 'list', type: 'design-system', library_folder: 'fld_0000000000nothere' }, caller)) as { error?: { code: string } };
  assert.equal(unknown.error?.code, 'not_found');

  // list scope folders says it, with the folder it comes from.
  const folders = ((await daemon.tools.call('Artifact', { action: 'list', scope: 'folders' }, caller)) as { folders: Array<{ id: string; design_system?: unknown }> }).folders;
  assert.deepEqual(folders.find((f) => f.id === team.id)?.design_system, { url: systemA.url, title: 'A system', from: productA.id });

  // In the trash it stops applying (the next level answers); put back, it applies again.
  assert.equal((await post('artifacts.delete', { id: systemA.id })).status, 200);
  assert.equal((await folderNow(team.id)).designSystem, undefined);
  assert.deepEqual(marked(await related({ library_folder: team.id })), [{ url: mine.url, default: 'you' }]);
  const trash = daemon.store.trashed(systemA.id);
  assert.ok(trash);
  assert.equal((await post('artifacts.restore', { id: systemA.id })).status, 200);
  assert.deepEqual(marked(await related({ library_folder: team.id })), [{ url: systemA.url, default: 'folder' }]);

  // Moved out of the folder's chain: no longer the folder's.
  assert.equal((await post('folders.move', { kind: 'artifact', id: systemA.id, to: productB.id })).status, 200);
  assert.equal((await folderNow(productA.id)).designSystem, undefined);

  // Cleared with null; the person's own removed.
  assert.equal((await post<FolderResponse>('folders.update', { id: productB.id, designSystem: null })).body.folder.designSystem, undefined);
  assert.deepEqual((await post('design-systems.default', { id: mine.id, level: 'you', on: false })).body, { you: null });
  assert.deepEqual(marked(await related({ library_folder: productB.id })), []);
});
