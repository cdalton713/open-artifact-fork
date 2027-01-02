import type { ArtifactView, FolderView } from '@openartifactsai/protocol';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import type { Page as TestPage } from './lib/cdp.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The library's folders in the app, driven over DevTools with the window never shown: the home page shows the folders
 * the daemon keeps (through the main process, never the daemon's token), a folder's page has its own New and what it
 * makes is filed there, a pinned folder is in the sidebar's Pinned (and leaves it when unpinned or deleted, and follows
 * a rename), it opens the library at that folder from any tab, back and forward go up and down the folders opened,
 * and the main process checks what the page asks of the folders while the daemon's refusals reach the page with their
 * codes. A folder is shared from its page to a fake share service, the daemon's progress events reaching the page.
 *
 * Throwaway profile, free port that is not 4800; the daemon is stopped by the pid its own daemon.json names.
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const T = { timeout: 120_000 };
const js = (value: unknown) => JSON.stringify(value);

describe('library folders in the app', () => {
  let profile: TestProfile;
  let app: DesktopTestApp;
  let page: TestPage;
  let ferry: ArtifactView;
  let budget: ArtifactView;
  let trips: FolderView;
  let harbour: FolderView;

  const run = <T = unknown>(expression: string) => page.evaluate<T>(expression);
  const waitFor = (expression: string, timeoutMs = 15_000) => page.waitFor(expression, timeoutMs);
  const daemon = () => daemonState(profile);
  /** The heading of the folder's page on screen; null at the library's top level. */
  const folderTitle = () => run<string | null>(`document.querySelector('[data-testid=folder-title]')?.textContent ?? null`);
  const folderCard = (id: string) => `document.querySelector('[data-folder-card=${js(id)}] .oa-card')`;
  const artifactCard = (title: string) => `[...document.querySelectorAll('.oa-item')].find((item) => item.querySelector('.oa-name')?.textContent === ${js(title)})`;
  const pinnedFolders = () => run<string[]>(`[...document.querySelectorAll('[data-testid=pinned] [data-folder] .row-title')].map((e) => e.textContent)`);
  const record = async (id: string) => library(daemon(), `artifact?id=${id}`) as Promise<ArtifactView>;

  before(async () => {
    profile = makeProfile('oa-desktop-folders-');
    const port = await freePort();
    app = await launchApp(profile, port);
    await app.line(/\[desktop\] ready /);
    await app.connect();
    page = app.chrome;
    ferry = await library(daemon(), 'artifacts.create', { type: 'docs', title: 'Ferry notes', blank: true, folder: join(profile.artifacts, 'ferry') });
    budget = await library(daemon(), 'artifacts.create', { type: 'sheets', title: '2027 Budget', blank: true, folder: join(profile.artifacts, 'budget') });
    trips = (await library(daemon(), 'folders.create', { name: 'Trips', parentId: null })).folder;
    harbour = (await library(daemon(), 'folders.create', { name: 'Harbour', parentId: trips.id })).folder;
    await library(daemon(), 'folders.move', { kind: 'artifact', id: ferry.id, to: trips.id });
    assert.ok(ferry.id && budget.id && trips.id && harbour.id, js({ ferry, budget, trips, harbour }));
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it("the library shows the daemon's folders; a folder's page shows what is in it", T, async () => {
    assert.ok(await waitFor(`!!${folderCard(trips.id)} && !!(${artifactCard('2027 Budget')})`), await run<string>('document.body.innerText'));
    // Filed in Trips: not at the top level, and no folder of Trips's at the top level either.
    assert.equal(await run<boolean>(`!!(${artifactCard('Ferry notes')})`), false);
    assert.equal(await run<boolean>(`!!${folderCard(harbour.id)}`), false);
    // The top level has the page's own New too, with New folder in its menu.
    const top = `[...document.querySelectorAll('.oa-tools .oa-tool')].find((b) => b.getAttribute('aria-label') === 'New')`;
    assert.ok(await waitFor(`!!(${top})`), 'no New at the top level');
    await run<boolean>(`${top}.click(), true`);
    assert.ok(await waitFor(`!!document.querySelector('[role=menu] .oa-menu-item[data-testid=new-folder]')`), 'no New folder in its menu');
    assert.equal(await run<boolean>(`[...document.querySelectorAll('[role=menu] .oa-menu-item')].some((b) => b.textContent === 'New session')`), false);
    await run<boolean>(`${top}.click(), true`);
    assert.ok(await waitFor(`!document.querySelector('[role=menu] .oa-menu-item[data-testid=new-folder]')`), 'the menu stayed open');
    await run<boolean>(`${folderCard(trips.id)}.click(), true`);
    assert.ok(await until(async () => (await folderTitle()) === 'Trips', 10_000), await run<string>('document.body.innerText'));
    assert.ok(await waitFor(`!!(${artifactCard('Ferry notes')}) && !!${folderCard(harbour.id)}`), await run<string>('document.body.innerText'));
    assert.equal(await run<boolean>(`!!(${artifactCard('2027 Budget')})`), false);
  });

  it("a folder's page has the page's own New: an artifact made there is filed in that folder", T, async () => {
    const before = new Set((await app.state()).tabs.map((tab) => tab.id));
    const button = `[...document.querySelectorAll('.oa-tools .oa-tool')].find((b) => b.getAttribute('aria-label') === 'New')`;
    assert.ok(await waitFor(`!!(${button})`), 'no New on the folder page');
    await run<boolean>(`${button}.click(), true`);
    assert.ok(await waitFor(`!!document.querySelector('[role=menu] .oa-menu-item[data-type=docs]')`), 'no types in its menu');
    // No new session in it (this app makes artifacts), and New folder after the types.
    const items = await run<string[]>(`[...document.querySelectorAll('[role=menu] .oa-menu-item')].map((b) => b.dataset.type ?? b.dataset.testid ?? b.textContent)`);
    assert.equal(items.includes('New session'), false, js(items));
    assert.ok(items.indexOf('new-folder') > items.indexOf('docs'), js(items));
    await run<boolean>(`document.querySelector('[role=menu] .oa-menu-item[data-type=docs]').click(), true`);
    assert.ok(await until(async () => (await app.state()).tabs.some((tab) => !before.has(tab.id)), 30_000), js(await app.state()));
    const made = (await app.state()).tabs.find((tab) => !before.has(tab.id))!;
    assert.equal((await record(made.id)).folderId, trips.id);
    // The library still shows Trips, the new one in it.
    await run<boolean>(`desktop.select('home')`);
    assert.equal(await folderTitle(), 'Trips');
    assert.ok(await until(async () => (await run<number>(`document.querySelectorAll('.oa-item').length`)) >= 2, 10_000));
  });

  it('a pinned folder is in the sidebar: it opens the library there from any tab, follows a rename, leaves when unpinned', T, async () => {
    // The folder's menu, from its path on its own page: the pin is a place in the sidebar.
    await run<boolean>(`document.querySelector('[data-testid=folder-path-current]').click(), true`);
    assert.ok(await waitFor(`!!document.querySelector('.oa-menu-item[data-act=pin]')`), 'no Pin in the folder menu');
    assert.equal(await run<string>(`document.querySelector('.oa-menu-item[data-act=pin]').textContent.trim()`), 'Pin to sidebar');
    await run<boolean>(`document.querySelector('.oa-menu-item[data-act=pin]').click(), true`);
    assert.ok(await until(async () => js(await pinnedFolders()) === js(['Trips']), 10_000), js(await pinnedFolders()));
    // The library at Trips: its row is the place in front, not the library's.
    const row = `document.querySelector('[data-testid=pinned] [data-folder=${js(trips.id)}]')`;
    assert.equal(await run<string | null>(`${row}.getAttribute('aria-current')`), 'page');
    assert.equal(await run<string | null>(`document.querySelector('[data-testid=nav-library]').getAttribute('aria-current')`), null);
    // From an artifact's tab, at the top level: the row brings the library forward at Trips.
    await run<boolean>(`document.querySelector('[data-testid=nav-library]').click(), true`);
    assert.ok(await until(async () => (await folderTitle()) === null, 5000), 'Artifacts in the sidebar did not go to the top level');
    await run(`desktop.open(${js(budget.id)})`);
    assert.ok(await until(async () => (await app.state()).current === budget.id, 15_000));
    await run<boolean>(`${row}.click(), true`);
    assert.ok(await until(async () => (await app.state()).current === 'home', 5000), js(await app.state()));
    assert.ok(await until(async () => (await folderTitle()) === 'Trips', 5000), 'the library did not open at Trips');
    // A rename and an unpin elsewhere (folders/changed) reach the sidebar.
    await library(daemon(), 'folders.update', { id: trips.id, name: 'Trips 2027' });
    assert.ok(await until(async () => js(await pinnedFolders()) === js(['Trips 2027']), 10_000), js(await pinnedFolders()));
    await library(daemon(), 'folders.update', { id: trips.id, pinned: false });
    assert.ok(await until(async () => (await pinnedFolders()).length === 0, 10_000), js(await pinnedFolders()));
    // A pinned folder that is deleted leaves too; what it held moves up a level.
    await library(daemon(), 'folders.update', { id: harbour.id, pinned: true });
    assert.ok(await until(async () => js(await pinnedFolders()) === js(['Harbour']), 10_000), js(await pinnedFolders()));
    await library(daemon(), 'folders.delete', { id: harbour.id });
    assert.ok(await until(async () => (await pinnedFolders()).length === 0, 10_000), js(await pinnedFolders()));
  });

  it('back and forward go up and down the folders opened, and over the tabs', T, async () => {
    harbour = (await library(daemon(), 'folders.create', { name: 'Harbour', parentId: trips.id })).folder;
    await run<boolean>(`document.querySelector('[data-testid=nav-library]').click(), true`);
    assert.ok(await until(async () => (await folderTitle()) === null, 5000));
    assert.ok(await waitFor(`!!${folderCard(trips.id)}`));
    await run<boolean>(`${folderCard(trips.id)}.click(), true`);
    assert.ok(await waitFor(`!!${folderCard(harbour.id)}`), 'Harbour is not in Trips');
    await run<boolean>(`${folderCard(harbour.id)}.click(), true`);
    assert.ok(await until(async () => (await folderTitle()) === 'Harbour', 5000));
    assert.equal((await app.state()).canBack, true);
    await run(`desktop.back()`);
    assert.ok(await until(async () => (await folderTitle()) === 'Trips 2027', 5000), String(await folderTitle()));
    await run(`desktop.back()`);
    assert.ok(await until(async () => (await folderTitle()) === null, 5000), String(await folderTitle()));
    await run(`desktop.forward()`);
    assert.ok(await until(async () => (await folderTitle()) === 'Trips 2027', 5000), String(await folderTitle()));
    // Its path back to the top level is a link of the page's own.
    await run<boolean>(`[...document.querySelectorAll('.oa-path .oa-crumb-link')].find((b) => b.textContent === 'Artifacts').click(), true`);
    assert.ok(await until(async () => (await folderTitle()) === null, 5000));
  });

  it("the main process checks what the page asks of the folders; the daemon's refusals reach it with their codes", T, async () => {
    const was = (await library(daemon(), 'folders')).folders.map((f) => [f.id, f.name, f.parentId, f.pinned]);
    // Refused here, before the daemon: a parent that is no folder id, a change of a field it has not, a move of a file.
    for (const call of [
      `desktop.library.folders.create('Elsewhere', 'nope')`,
      `desktop.library.folders.update(${js(trips.id)}, { parentId: null })`,
      `desktop.library.folders.update(${js(trips.id)}, { pinned: 'yes' })`,
      `desktop.library.folders.remove(${js(trips.id)}, { contents: 'all' })`,
      `desktop.library.folders.move({ kind: 'file', id: ${js(ferry.id)} }, null)`,
      `desktop.library.create('docs', 'Nowhere', '../x')`,
    ]) {
      const out = await run<{ ok: boolean; code?: string }>(call);
      assert.equal(out?.ok, false, `${call}: ${js(out)}`);
    }
    assert.deepEqual((await library(daemon(), 'folders')).folders.map((f) => [f.id, f.name, f.parentId, f.pinned]), was, 'a refused call changed the folders');
    // The daemon's refusals: their codes, as the page reads them.
    const cycle = await run<{ ok: boolean; code?: string }>(`desktop.library.folders.move({ kind: 'folder', id: ${js(trips.id)} }, ${js(harbour.id)})`);
    assert.deepEqual([cycle.ok, cycle.code], [false, 'folder_cycle'], js(cycle));
    const name = await run<{ ok: boolean; code?: string }>(`desktop.library.folders.create('   ', null)`);
    assert.deepEqual([name.ok, name.code], [false, 'folder_name_invalid'], js(name));
    const full = await run<{ ok: boolean; code?: string }>(`desktop.library.folders.remove(${js(trips.id)})`);
    assert.deepEqual([full.ok, full.code], [false, 'folder_not_empty'], js(full));
    const gone = await run<{ ok: boolean; code?: string }>(`desktop.library.folders.update('fld_gone000000', { name: 'x' })`);
    assert.deepEqual([gone.ok, gone.code], [false, 'not_found'], js(gone));
    // What the page asks rightly goes through: made, filed, then deleted with what it holds moved up.
    const made = await run<{ ok: boolean; value: FolderView }>(`desktop.library.folders.create('Ferries', ${js(trips.id)})`);
    assert.equal(made.ok, true, js(made));
    const moved = await run<{ ok: boolean }>(`desktop.library.folders.move({ kind: 'artifact', id: ${js(budget.id)} }, ${js(made.value.id)}, null)`);
    assert.equal(moved.ok, true, js(moved));
    assert.equal((await record(budget.id)).folderId, made.value.id);
    const removed = await run<{ ok: boolean }>(`desktop.library.folders.remove(${js(made.value.id)}, { contents: 'up' })`);
    assert.equal(removed.ok, true, js(removed));
    assert.equal((await record(budget.id)).folderId, trips.id);
    // The page never had the daemon's token.
    const token = present(daemon()).token;
    assert.equal(await run<boolean>(`document.documentElement.outerHTML.includes(${js(token)})`), false);
  });
});

/**
 * Sharing a folder from the app's library: the official site is a fake share service that takes folders (never a real
 * one). The folder's Share opens its sharing in the page; Share, the confirmation, then the card follows the upload as
 * the daemon's progress events say (they reach the page through the main process), and ends shared with the folder's
 * link. An artifact filed without sending makes the folder's page say so, with Send now; Stop sharing ends it.
 */
describe('sharing a library folder from the app', () => {
  let profile: TestProfile;
  let app: DesktopTestApp;
  let page: TestPage;
  let service: FakeShareServer;
  let notes: ArtifactView;
  let later: ArtifactView;
  let walks: FolderView;
  let coast: FolderView;

  const run = <T = unknown>(expression: string) => page.evaluate<T>(expression);
  const waitFor = (expression: string, timeoutMs = 15_000) => page.waitFor(expression, timeoutMs);
  const daemon = () => daemonState(profile);
  const body = () => run<string>('document.body.innerText');
  const CARD = `document.querySelector('[data-testid=folder-share-dialog] [data-testid=folder-share-site][data-site=official]')`;
  const click = (selector: string) => run<boolean>(`document.querySelector(${js(selector)}).click(), true`);
  const folderView = async (id: string) => (await library(daemon(), 'folders')).folders.find((f) => f.id === id)!;

  before(async () => {
    service = await startFakeShareServer({
      folders: true,
      discovery: (origin: string) => ({
        open_artifacts: 1,
        site: { name: 'Open Artifacts', account_url: `${origin}/account` },
        snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, folders: { max: 50 } },
      }),
    });
    profile = makeProfile('oa-desktop-folder-share-');
    const port = await freePort();
    app = await launchApp(profile, port, { env: { OPEN_ARTIFACTS_OFFICIAL_SITE_URL: service.origin } });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    page = app.chrome;
    // Signed in to the site, as the command line does.
    const started = (await library(daemon(), 'sites.signin', { site: 'official', browse: false })) as { site: string };
    assert.ok(await until(() => service.approve(), 10_000), 'a sign-in waits at the service');
    let done: { status: string };
    do done = (await library(daemon(), 'sites.add.wait', { site: started.site, ms: 5000 })) as { status: string };
    while (done.status === 'pending');
    assert.equal(done.status, 'done', js(done));
    notes = await library(daemon(), 'artifacts.create', { type: 'docs', title: 'Coast notes', blank: true, folder: join(profile.artifacts, 'coast-notes') });
    later = await library(daemon(), 'artifacts.create', { type: 'docs', title: 'Tide table', blank: true, folder: join(profile.artifacts, 'tide-table') });
    walks = (await library(daemon(), 'folders.create', { name: 'Walks', parentId: null, artifacts: [notes.id] })).folder;
    coast = (await library(daemon(), 'folders.create', { name: 'Coast', parentId: walks.id })).folder;
    assert.ok(notes.id && later.id && walks.id && coast.id, js({ notes, later, walks, coast }));
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    await service?.close();
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it("shares a folder from its page: the confirmation, the progress from the daemon's events, then its link", T, async () => {
    assert.ok(await waitFor(`!!document.querySelector('[data-folder-card=${js(walks.id)}] .oa-card')`), await body());
    await run<boolean>(`document.querySelector('[data-folder-card=${js(walks.id)}] .oa-card').click(), true`);
    assert.ok(await waitFor(`document.querySelector('[data-testid=folder-title]')?.textContent === 'Walks'`), await body());
    await click('[data-testid=folder-share]');
    assert.ok(await waitFor(`${CARD}?.dataset.state === 'off'`), await body());
    await run<boolean>(`${CARD}.querySelector('[data-testid=folder-share-start]').click(), true`);
    assert.ok(await waitFor(`document.querySelector('[data-testid=folder-share-facts]')?.dataset.sync === 'snapshot'`), await body());
    assert.equal(await run<string | null>(`document.querySelector('[data-testid=folder-share-subfolders]')?.textContent ?? null`), 'Its subfolder goes with it.');
    const release = service.holdUploads();
    try {
      await click('[data-testid=folder-share-confirm]');
      assert.ok(await waitFor(`${CARD}?.dataset.state === 'working' && ${CARD}.querySelector('[data-testid=folder-share-progress]')?.dataset.phase === 'uploading'`), await body());
    } finally {
      release();
    }
    assert.ok(await waitFor(`${CARD}?.dataset.state === 'on'`, 20_000), await body());
    const url = await run<string>(`${CARD}.querySelector('[data-testid=folder-share-url]').href`);
    assert.ok(url.startsWith(`${service.origin}/f/`), url);
    const shared = [...service.folders.values()].find((f) => f.title === 'Walks' && f.status === 'live');
    assert.ok(shared, 'the service has the folder');
    assert.deepEqual(shared.folders.map((f) => f.name), ['Coast']);
    assert.equal(shared.items.length, 1);
    await click('[data-testid=folder-share-done]');
  });

  it('an artifact filed without sending: the folder says so, and Send now sends it; Stop sharing ends it', T, async () => {
    // Asked first: the refusal carries what the move changes, through the main process.
    const moved = await run<{ ok: boolean; code?: string; preview?: { digest: string; sites?: unknown[] } }>(`desktop.library.folders.move({ kind: 'artifact', id: ${js(later.id)} }, ${js(walks.id)}, null)`);
    assert.deepEqual([moved.ok, moved.code], [false, 'move_preview_required'], js(moved));
    assert.ok(moved.preview?.digest && moved.preview.sites?.length, js(moved));
    // Filed without sending (`publish: false`, as an agent's move leaves it): confirmed, not sent.
    const only = await run<{ ok: boolean }>(`desktop.library.folders.move({ kind: 'artifact', id: ${js(later.id)} }, ${js(walks.id)}, null, { confirm: ${js(moved.preview.digest)}, publish: false })`);
    assert.equal(only.ok, true, js(only));
    const strip = `document.querySelector('[data-testid=folder-unsent][data-site=official]')`;
    assert.ok(await waitFor(`${strip}?.dataset.count === '1'`), await body());
    await run<boolean>(`${strip}.querySelector('[data-testid=folder-unsent-send]').click(), true`);
    assert.ok(await waitFor(`!${strip}`, 20_000), await body());
    assert.ok((await folderView(walks.id)).shares?.official?.members[later.id], 'sent');
    await click('[data-testid=folder-share]');
    assert.ok(await waitFor(`${CARD}?.dataset.state === 'on'`), await body());
    await run<boolean>(`${CARD}.querySelector('[data-testid=folder-share-stop]').click(), true`);
    assert.ok(await waitFor(`!!document.querySelector('[data-testid=folder-share-stop-confirm]')`), await body());
    await click('[data-testid=folder-share-stop-confirm]');
    assert.ok(await waitFor(`${CARD}?.dataset.state === 'off'`, 20_000), await body());
    assert.equal((await folderView(walks.id)).shares?.official, undefined);
    assert.ok([...service.folders.values()].every((f) => f.title !== 'Walks' || f.status === 'revoked'), 'the service ended it');
  });
});
