/**
 * Choosing several artifacts on the page: what a click and a Shift-click choose, what stays chosen as the list changes,
 * the places Move to offers for several, and the store's actions on them over fake routes. Then the folders the list
 * view opens in place.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { FolderApi, PageApi } from '../src/api.ts';
import { NO_FILTERS } from '../src/filters.ts';
import { listing, moveOptions, refusalWords, type Listing } from '../src/folders.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import { RouteError, type PageArtifact, type PageFolder } from '../src/library/routes.ts';
import { canPick, keepPicked, listedArtifacts, NOTHING_PICKED, pickClick } from '../src/pick.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);

const art = (id: string, over: Partial<PageArtifact> = {}): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title: id,
  openedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `http://127.0.0.1:1/a/${id}`,
  folderId: null,
  ...over,
});

const fold = (id: string, name: string, parentId: string | null = null, over: Partial<PageFolder> = {}): PageFolder => ({
  id,
  name,
  parentId,
  path: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  pinned: false,
  etag: '1',
  shared: false,
  can: ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'],
  ...over,
});

describe('choosing artifacts', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('a click chooses one, a second click lets it go, and the choice reads in the list’s order', () => {
    let picked = pickClick(NOTHING_PICKED, 'd', order);
    picked = pickClick(picked, 'b', order);
    assert.deepEqual(picked, { ids: ['b', 'd'], from: 'b' });
    assert.deepEqual(pickClick(picked, 'd', order), { ids: ['b'], from: 'd' });
  });

  it('Shift chooses everything between the last click and this one, either way, and lets a range go the same way', () => {
    const down = pickClick(pickClick(NOTHING_PICKED, 'b', order), 'd', order, true);
    assert.deepEqual(down.ids, ['b', 'c', 'd']);
    const up = pickClick(pickClick(NOTHING_PICKED, 'd', order), 'a', order, true);
    assert.deepEqual(up.ids, ['a', 'b', 'c', 'd']);
    // The one clicked was chosen: the whole range is let go.
    assert.deepEqual(pickClick(up, 'c', order, true).ids, ['d']);
  });

  it('Shift with nothing clicked before is a click, and something not in the list chooses nothing', () => {
    assert.deepEqual(pickClick(NOTHING_PICKED, 'c', order, true), { ids: ['c'], from: 'c' });
    assert.equal(pickClick(NOTHING_PICKED, 'gone', order), NOTHING_PICKED);
  });

  it('what a search takes off the list is no longer chosen', () => {
    const picked = { ids: ['a', 'c'], from: 'c' };
    assert.equal(keepPicked(picked, order), picked);
    assert.deepEqual(keepPicked(picked, ['a', 'b']), { ids: ['a'], from: null });
  });

  it('only what the person may move and delete: their own, not an editor’s or a viewer’s', () => {
    assert.equal(canPick({}), true);
    assert.equal(canPick({ role: 'owner' }), true);
    assert.equal(canPick({ role: 'editor' }), false);
    assert.equal(canPick({ role: 'viewer' }), false);
  });

  it('those in a folder open in place are listed where they show; a closed folder’s are not', () => {
    const folders = [fold('f1', 'Design'), fold('f2', 'Inner', 'f1')];
    const artifacts = [art('top'), art('one', { folderId: 'f1' }), art('two', { folderId: 'f2' })];
    const at = (folder: string | null) => listing(artifacts, folders, { filters: NO_FILTERS, query: '', now: Date.now(), locale: 'en', folder });
    const inside = (...open: string[]) => (id: string): Listing | null => (open.includes(id) ? at(id) : null);
    const ids = (list: PageArtifact[]) => list.map((a) => a.id);
    assert.deepEqual(ids(listedArtifacts(at(null))), ['top']);
    assert.deepEqual(ids(listedArtifacts(at(null), inside('f1'))).sort(), ['one', 'top']);
    assert.deepEqual(ids(listedArtifacts(at(null), inside('f1', 'f2'))).sort(), ['one', 'top', 'two']);
  });
});

describe('Move to for several artifacts', () => {
  const folders = [fold('f1', 'Design'), fold('f2', 'Docs')];
  const subjects = (...ids: string[]) => ids.map((id) => ({ kind: 'artifact' as const, id }));
  const why = (what: ReturnType<typeof subjects>, artifacts: PageArtifact[], list = folders) =>
    Object.fromEntries(moveOptions(what, list, artifacts, FOLDER_LIMITS, { noFolder: 'No folder' }).map((o) => [o.name, o.refusal]));

  it('a place where some of them are is offered; one where all of them are is not', () => {
    const artifacts = [art('a', { folderId: 'f1' }), art('b')];
    assert.deepEqual(why(subjects('a', 'b'), artifacts), { 'No folder': null, Design: null, Docs: null });
    const together = [art('a', { folderId: 'f1' }), art('b', { folderId: 'f1' })];
    assert.deepEqual(why(subjects('a', 'b'), together), { 'No folder': null, Design: 'here', Docs: null });
    assert.equal(refusalWords('here', t, FOLDER_LIMITS, false, true), 'They’re in this folder now.');
    assert.equal(refusalWords('here', t, FOLDER_LIMITS, true, true), 'They’re in No folder now.');
  });

  it('a shared folder takes them one at a time, since each would ask who it lets in', () => {
    const shared = [fold('f1', 'Design'), fold('f2', 'Team', null, { shared: true })];
    assert.deepEqual(why(subjects('a', 'b'), [art('a'), art('b')], shared), { 'No folder': 'here', Design: null, Team: 'asks' });
    assert.equal(why(subjects('a'), [art('a')], shared).Team, null);
    assert.equal(refusalWords('asks', t, FOLDER_LIMITS), 'Moving artifacts here can change who can open them. Move them one at a time.');
  });
});

function fakeStore(options: { artifacts?: PageArtifact[]; list?: PageFolder[]; move?: FolderApi['move']; api?: Partial<PageApi>; storage?: PageHost['storage'] } = {}) {
  let artifacts = options.artifacts ?? [];
  let list = options.list ?? [];
  const moves: unknown[][] = [];
  const api: PageApi = {
    list: async () => ({ artifacts, types: [{ id: 'docs', title: 'Docs', description: '' }] }),
    open: async (id) => ({ url: `/a/${id}`, sessionId: '', title: '' }),
    preview: async () => null,
    update: async (id, patch) => {
      const next = { ...artifacts.find((a) => a.id === id)!, ...patch };
      artifacts = artifacts.map((a) => (a.id === id ? next : a));
      return next;
    },
    remove: async (id) => {
      artifacts = artifacts.filter((a) => a.id !== id);
      return { trash: `trash-${id}`, path: '' };
    },
    restore: async () => artifacts[0]!,
    saveThumbnail: async () => null,
    thumbnailUrl: () => '',
    events: () => null,
    folders: {
      list: async () => ({ folders: list, limits: FOLDER_LIMITS }),
      create: async () => list[0]!,
      update: async () => list[0]!,
      remove: async () => {},
      move: async (...args) => {
        moves.push(args);
        await options.move?.(...args);
        const [what, to] = args;
        artifacts = artifacts.map((a) => (a.id === what.id ? { ...a, folderId: to } : a));
      },
    },
    ...options.api,
  };
  const host: PageHost = {
    canCreate: () => true,
    create: () => {},
    away: () => false,
    pendingWindow: () => null,
    show: async () => ({ sessionGone: false }),
    copy: async () => {},
    visible: () => true,
    folderLink: (id) => `http://127.0.0.1:1/#folder/${id}`,
    ...(options.storage ? { storage: options.storage } : {}),
  };
  const store = createPageStore({ api, host, t, eventDelayMs: 0 });
  const pick = (...ids: string[]) => {
    store.getState().startPick();
    store.getState().setPicked({ ids, from: null });
  };
  return { store, moves, pick, setFolders: (next: PageFolder[]) => (list = next), left: () => artifacts.map((a) => a.id) };
}

describe('the store and several artifacts', () => {
  it('starts with the artifact whose menu it was, never one the person may not choose', () => {
    const { store } = fakeStore();
    store.getState().startPick(art('a'));
    assert.deepEqual(store.getState().picked, { ids: ['a'], from: 'a' });
    store.getState().endPick();
    assert.equal(store.getState().picked, null);
    // Nothing is chosen while the person is not choosing.
    store.getState().setPicked({ ids: ['a'], from: null });
    assert.equal(store.getState().picked, null);
    store.getState().startPick(art('b', { role: 'viewer' }));
    assert.deepEqual(store.getState().picked, NOTHING_PICKED);
  });

  it('moves them one after another, leaves out the ones there already, and says how many', async () => {
    const { store, moves, pick } = fakeStore({ artifacts: [art('a'), art('b', { folderId: 'f1' }), art('c')], list: [fold('f1', 'Design')] });
    await store.getState().reload();
    pick('a', 'b', 'c');
    await store.getState().movePicked('f1');
    assert.deepEqual(moves.map(([what, to, from]) => [(what as { id: string }).id, to, from]), [['a', 'f1', null], ['c', 'f1', null]]);
    assert.deepEqual(store.getState().artifacts.map((a) => a.folderId), ['f1', 'f1', 'f1']);
    assert.equal(store.getState().toast?.message, '2 artifacts moved to Design');
    assert.equal(store.getState().toast?.kind, 'info');
    assert.equal(store.getState().picked, null);
    assert.equal(store.getState().pickBusy, null);
  });

  it('moves them out of their folders, and says where a single one came from', async () => {
    const { store, pick } = fakeStore({ artifacts: [art('a', { folderId: 'f1' }), art('b', { folderId: 'f1' }), art('c', { folderId: 'f1' }), art('d')], list: [fold('f1', 'Design')] });
    await store.getState().reload();
    pick('a', 'b');
    await store.getState().movePicked(null);
    assert.equal(store.getState().toast?.message, '2 artifacts moved out of folders');
    pick('c', 'd');
    await store.getState().movePicked(null);
    assert.equal(store.getState().toast?.message, 'Moved out of Design');
    assert.deepEqual(store.getState().artifacts.map((a) => a.folderId), [null, null, null, null]);
  });

  it('one whose move would change who can open it stays where it is, and stays chosen', async () => {
    const { store, pick } = fakeStore({
      artifacts: [art('a'), art('b'), art('c')],
      list: [fold('f1', 'Design')],
      move: async (what) => {
        if (what.id === 'b') throw new RouteError('confirm', 'move_preview_required', { preview: { digest: 'one' } });
      },
    });
    await store.getState().reload();
    pick('a', 'b', 'c');
    await store.getState().movePicked('f1');
    assert.deepEqual(store.getState().artifacts.map((a) => a.folderId), ['f1', null, 'f1']);
    assert.deepEqual(store.getState().picked?.ids, ['b']);
    assert.equal(store.getState().toast?.message, '2 of 3 moved. Not moved: 1. Moving them changes who can open them, so move them one at a time.');
    assert.equal(store.getState().toast?.kind, 'error');
    // It is not waiting for an answer either: nobody asked for one.
    assert.equal(store.getState().moveConfirm, null);
  });

  it('stops at the first one that gets no answer, and keeps the rest chosen', async () => {
    const { store, moves, pick } = fakeStore({
      artifacts: [art('a'), art('b'), art('c')],
      list: [fold('f1', 'Design')],
      move: async (what) => {
        if (what.id === 'b') throw new TypeError('Failed to fetch');
      },
    });
    await store.getState().reload();
    pick('a', 'b', 'c');
    await store.getState().movePicked('f1');
    assert.equal(moves.length, 2);
    assert.deepEqual(store.getState().picked?.ids, ['b', 'c']);
    assert.match(store.getState().toast!.message, /^1 of 3 moved\. Couldn’t move b/);
  });

  it('pins the ones that are not pinned, and keeps them chosen', async () => {
    const pinned: string[] = [];
    const { store, pick } = fakeStore({
      artifacts: [art('a', { pinned: true }), art('b')],
      api: { update: async (id, patch) => (pinned.push(id), { ...art(id), ...patch }) },
    });
    await store.getState().reload();
    pick('a', 'b');
    await store.getState().pinPicked(true);
    assert.deepEqual(pinned, ['b']);
    assert.deepEqual(store.getState().picked?.ids, ['a', 'b']);
    assert.equal(store.getState().pickBusy, null);
  });

  it('deletes them, and one Undo puts all of them back', async () => {
    const restored: string[] = [];
    const { store, pick, left } = fakeStore({ artifacts: [art('a'), art('b'), art('c')], api: { restore: async (id) => (restored.push(id), art('a')) } });
    await store.getState().reload();
    pick('a', 'c');
    await store.getState().removePicked();
    assert.deepEqual(left(), ['b']);
    assert.equal(store.getState().toast?.message, 'Deleted 2 artifacts.');
    assert.deepEqual(store.getState().toast?.undo, ['trash-a', 'trash-c']);
    assert.equal(store.getState().picked, null);
    await store.getState().undo(store.getState().toast!.undo!);
    assert.deepEqual(restored, ['trash-a', 'trash-c']);
  });

  it('one that cannot be deleted stays, chosen, and Undo still has the others', async () => {
    const { store, pick } = fakeStore({
      artifacts: [art('a'), art('b')],
      api: { remove: async (id) => (id === 'b' ? Promise.reject(new Error('busy')) : { trash: 'trash-a', path: '' }) },
    });
    await store.getState().reload();
    pick('a', 'b');
    await store.getState().removePicked();
    assert.deepEqual(store.getState().picked?.ids, ['b']);
    assert.match(store.getState().toast!.message, /^Deleted 1 of 2\. .*busy/);
    assert.deepEqual(store.getState().toast?.undo, ['trash-a']);
  });

  it('takes no second action, and does not stop choosing, while one is under way', async () => {
    let go = () => {};
    const { store, moves, pick } = fakeStore({ artifacts: [art('a'), art('b')], list: [fold('f1', 'Design')], move: () => new Promise<void>((done) => (go = done)) });
    await store.getState().reload();
    pick('a');
    const moving = store.getState().movePicked('f1');
    store.getState().endPick();
    assert.deepEqual(store.getState().picked?.ids, ['a']);
    await store.getState().removePicked();
    assert.equal(store.getState().artifacts.length, 2);
    go();
    await moving;
    assert.equal(moves.length, 1);
  });
});

describe('folders open in place in the list', () => {
  const memory = (): NonNullable<PageHost['storage']> & { kept: Map<string, string> } => {
    const kept = new Map<string, string>();
    return { kept, getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
  };

  it('stay open on the next visit, and a deleted folder is forgotten', async () => {
    const storage = memory();
    const first = fakeStore({ storage, list: [fold('f1', 'A'), fold('f2', 'B'), fold('f3', 'C')] });
    await first.store.getState().reload();
    first.store.getState().expandFolder('f1', true);
    first.store.getState().expandFolder('f2', true);
    assert.deepEqual(fakeStore({ storage }).store.getState().expanded, ['f1', 'f2']);
    first.setFolders([fold('f2', 'B'), fold('f3', 'C')]);
    await first.store.getState().reload();
    first.store.getState().expandFolder('f3', true);
    assert.deepEqual(fakeStore({ storage }).store.getState().expanded, ['f2', 'f3']);
    first.store.getState().expandFolder('f2', false);
    assert.deepEqual(first.store.getState().expanded, ['f3']);
  });

  it('nothing kept, or something else under the key: none are open', () => {
    const storage = memory();
    assert.deepEqual(fakeStore({ storage }).store.getState().expanded, []);
    storage.kept.set('open-artifacts.folders.open', '{"f1":true}');
    assert.deepEqual(fakeStore({ storage }).store.getState().expanded, []);
    storage.kept.set('open-artifacts.folders.open', 'not json');
    assert.deepEqual(fakeStore({ storage }).store.getState().expanded, []);
  });
});
