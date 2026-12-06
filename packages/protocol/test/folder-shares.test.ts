/**
 * Sharing a library folder (`folder-shares.ts`): its description and home page, which shares take a folder or an
 * artifact, what a share sends, whether the shared copy is behind, what a move gains and loses, the suggestions, and
 * how a site says it takes folders (`sites.ts`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FOLDER_DESCRIPTION_MAX,
  FOLDER_ERRORS,
  LIBRARY_ROUTES,
  LINK_FOLDER_ROUTES,
  LINK_ROUTES,
  SITE_DISCOVERY_VERSION,
  WEB_FOLDER_LIMITS,
  artifactSharesOver,
  folderCoveringShare,
  folderDescription,
  folderHomeOf,
  folderMoveShares,
  folderSentBehind,
  folderSentOf,
  folderShareContent,
  folderShared,
  folderSharedBy,
  folderSharedWithin,
  folderSharesOver,
  folderSubtreeHas,
  folderSuggested,
  folderSyncModesOf,
  isFolderHome,
  readSiteDiscovery,
  siteCapsOf,
  withAccountCaps,
  type FolderArtifactNode,
  type FolderSent,
  type FolderShareNode,
} from '../src/index.ts';

function node(id: string, parentId: string | null, shares?: Record<string, { excluded?: string[] }>, name = id): FolderShareNode {
  return { id, name, parentId, createdAt: '2026-01-01T00:00:00.000Z', ...(shares ? { shares } : {}) };
}

const art = (id: string, folderId: string | null): FolderArtifactNode => ({ id, folderId });

/**
 * top (shared on `official`, excluding `secret` and `a-hidden`)
 *   ├ team (shared on `mine`)
 *   │   └ inner
 *   └ secret
 *       └ deep
 * other
 */
const TREE: FolderShareNode[] = [
  node('top', null, { official: { excluded: ['secret', 'a-hidden', 'nothing'] } }),
  node('team', 'top', { mine: {} }),
  node('inner', 'team'),
  node('secret', 'top'),
  node('deep', 'secret'),
  node('other', null),
];

const ARTIFACTS: FolderArtifactNode[] = [
  art('a-top', 'top'),
  art('a-hidden', 'top'),
  art('a-team', 'team'),
  art('a-inner', 'inner'),
  art('a-secret', 'secret'),
  art('a-deep', 'deep'),
  art('a-other', 'other'),
  art('a-loose', null),
  { id: 'a-undefined' },
  art('a-lost', 'fld_gone'),
];

test('folder descriptions: plain text, line breaks kept as \\n, trimmed, at most 2000 code points', () => {
  assert.equal(FOLDER_DESCRIPTION_MAX, 2000);
  assert.deepEqual(folderDescription('  Two lines\r\nand\rthree\tcolumns  '), { description: 'Two lines\nand\nthree\tcolumns' });
  assert.deepEqual(folderDescription('   '), { description: '' });
  assert.deepEqual(folderDescription('emoji 😀 and 中文'), { description: 'emoji 😀 and 中文' });
  for (const bad of ['a\u0000b', 'a\u0007b', 'a\u001bb', 'a\u007fb', 'a\u0085b', 'a\ud800b', 'a￾b']) {
    assert.deepEqual(folderDescription(bad), { problem: 'characters' }, JSON.stringify(bad));
  }
  assert.deepEqual(folderDescription('a'.repeat(2000)), { description: 'a'.repeat(2000) });
  assert.deepEqual(folderDescription('a'.repeat(2001)), { problem: 'too_long' });
  assert.deepEqual(folderDescription('😀'.repeat(2000)), { description: '😀'.repeat(2000) });
  assert.deepEqual(folderDescription('😀'.repeat(2001)), { problem: 'too_long' });
});

test('home page: only an artifact directly in the folder; one that is gone or moved away reads as none', () => {
  assert.ok(isFolderHome('top', 'a-top', ARTIFACTS));
  assert.ok(!isFolderHome('top', 'a-team', ARTIFACTS), 'in a subfolder');
  assert.ok(!isFolderHome('top', 'a-other', ARTIFACTS), 'in another folder');
  assert.ok(!isFolderHome('top', 'nothing', ARTIFACTS), 'no such artifact');
  assert.equal(folderHomeOf({ id: 'top', home: 'a-top' }, ARTIFACTS), 'a-top');
  assert.equal(folderHomeOf({ id: 'top', home: 'gone' }, ARTIFACTS), null);
  assert.equal(folderHomeOf({ id: 'top', home: 'a-inner' }, ARTIFACTS), null);
  assert.equal(folderHomeOf({ id: 'top' }, ARTIFACTS), null);
  assert.equal(folderHomeOf({ id: 'top', home: null }, ARTIFACTS), null);
});

test('which shares take a folder: its own first, then those above that do not exclude it or a folder between', () => {
  assert.deepEqual(folderSharesOver(TREE, 'top'), [{ site: 'official', id: 'top', name: 'top' }]);
  assert.deepEqual(folderSharesOver(TREE, 'team'), [
    { site: 'mine', id: 'team', name: 'team' },
    { site: 'official', id: 'top', name: 'top' },
  ]);
  assert.deepEqual(folderSharesOver(TREE, 'inner').map((s) => `${s.site}:${s.id}`), ['mine:team', 'official:top']);
  assert.deepEqual(folderSharesOver(TREE, 'secret'), [], 'excluded itself');
  assert.deepEqual(folderSharesOver(TREE, 'deep'), [], 'a folder it is in is excluded');
  assert.deepEqual(folderSharesOver(TREE, 'other'), []);
  assert.deepEqual(folderSharesOver(TREE, 'fld_none'), []);

  assert.deepEqual(folderCoveringShare(TREE, 'inner', 'official'), { site: 'official', id: 'top', name: 'top' });
  assert.deepEqual(folderCoveringShare(TREE, 'inner', 'mine'), { site: 'mine', id: 'team', name: 'team' });
  assert.equal(folderCoveringShare(TREE, 'deep', 'official'), null);
  assert.equal(folderCoveringShare(TREE, 'inner', 'elsewhere'), null);

  assert.deepEqual(folderSharedBy(TREE, 'team'), [{ site: 'official', id: 'top', name: 'top' }], 'its own share is not among them');
  assert.deepEqual(folderSharedBy(TREE, 'top'), []);
  assert.ok(folderShared(TREE, 'inner'));
  assert.ok(!folderShared(TREE, 'deep'));
  assert.ok(!folderShared(TREE, 'other'));
});

test('the nearest share per site is the one a folder is shared by', () => {
  const tree = [node('a', null, { s: {} }), node('b', 'a', { s: {} }), node('c', 'b')];
  assert.deepEqual(folderSharedBy(tree, 'c'), [{ site: 's', id: 'b', name: 'b' }]);
  assert.deepEqual(folderSharesOver(tree, 'c').map((s) => s.id), ['b', 'a']);
});

test('which shares take an artifact: its own exclusion counts; a folder that is gone is the top level', () => {
  assert.deepEqual(artifactSharesOver(TREE, art('a-top', 'top')).map((s) => s.site), ['official']);
  assert.deepEqual(artifactSharesOver(TREE, art('a-hidden', 'top')), []);
  assert.deepEqual(artifactSharesOver(TREE, art('a-inner', 'inner')).map((s) => s.site), ['mine', 'official']);
  assert.deepEqual(artifactSharesOver(TREE, art('a-deep', 'deep')), []);
  assert.deepEqual(artifactSharesOver(TREE, art('a-lost', 'fld_gone')), []);
  assert.deepEqual(artifactSharesOver(TREE, { id: 'a-undefined' }), []);
});

test('a folder is not deleted while it or one inside it is shared', () => {
  assert.ok(folderSharedWithin(TREE, 'top'));
  assert.ok(folderSharedWithin(TREE, 'team'));
  assert.ok(!folderSharedWithin(TREE, 'inner'), 'only shared by the folder above');
  assert.ok(!folderSharedWithin(TREE, 'other'));
  assert.ok(!folderSharedWithin(TREE, 'fld_none'));
});

test('what a share sends: the whole tree but what it excludes, an excluded subfolder with its tree', () => {
  const content = folderShareContent(TREE, ARTIFACTS, 'top', 'official');
  assert.deepEqual(content.folders, [
    { id: 'team', name: 'team', parentId: null },
    { id: 'inner', name: 'inner', parentId: 'team' },
  ]);
  assert.deepEqual(content.artifacts, [
    { id: 'a-top', folderId: null },
    { id: 'a-team', folderId: 'team' },
    { id: 'a-inner', folderId: 'inner' },
  ]);
  // No share on that site yet (a first share): everything.
  const first = folderShareContent(TREE, ARTIFACTS, 'top', 'elsewhere');
  assert.deepEqual(first.folders.map((f) => f.id), ['secret', 'deep', 'team', 'inner']);
  assert.deepEqual(first.artifacts.map((a) => a.id), ['a-top', 'a-hidden', 'a-team', 'a-inner', 'a-secret', 'a-deep']);
  assert.deepEqual(folderShareContent(TREE, ARTIFACTS, 'top'), first);
  // A subfolder's own share: only its tree, the folders above left out.
  assert.deepEqual(folderShareContent(TREE, ARTIFACTS, 'team', 'mine'), {
    folders: [{ id: 'inner', name: 'inner', parentId: null }],
    artifacts: [
      { id: 'a-team', folderId: null },
      { id: 'a-inner', folderId: 'inner' },
    ],
  });
  assert.deepEqual(folderShareContent(TREE, ARTIFACTS, 'fld_none', 'official'), { folders: [], artifacts: [] });
});

test('what a share sends stands a cycle and a parent that is gone', () => {
  const tree = [node('a', null, { s: {} }), node('b', 'a'), node('x', 'y'), node('y', 'x'), node('orphan', 'fld_gone')];
  const content = folderShareContent(tree, [art('in-b', 'b'), art('in-x', 'x')], 'a', 's');
  assert.deepEqual(content.folders.map((f) => f.id), ['b']);
  assert.deepEqual(content.artifacts.map((a) => a.id), ['in-b']);
  // Sharing a folder of the cycle: the cycle is walked once.
  const cycle = folderShareContent(tree, [art('in-x', 'x'), art('in-y', 'y')], 'x');
  assert.deepEqual(cycle.folders, [{ id: 'y', name: 'y', parentId: null }]);
  assert.deepEqual(cycle.artifacts, [
    { id: 'in-x', folderId: null },
    { id: 'in-y', folderId: 'y' },
  ]);
  assert.deepEqual(folderSharesOver([node('x', 'y', { s: {} }), node('y', 'x', { t: {} })], 'x').map((s) => s.site), ['s', 't']);
});

test('subfolders come in name order, depth first', () => {
  const tree = [node('r', null), node('b', 'r', undefined, 'Beta'), node('a', 'r', undefined, 'alpha'), node('a1', 'a', undefined, 'Folder 10'), node('a2', 'a', undefined, 'Folder 9')];
  assert.deepEqual(folderShareContent(tree, [], 'r', undefined, 'en').folders.map((f) => f.id), ['a', 'a2', 'a1', 'b']);
});

test('what can be excluded: an artifact or a folder of the tree, at any depth, not the folder itself', () => {
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'deep'), 'folder');
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'a-deep'), 'artifact');
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'top'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'other'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'a-other'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'a-lost'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'top', 'nothing'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'team', 'a-top'), null);
  assert.equal(folderSubtreeHas(TREE, ARTIFACTS, 'fld_none', 'a-top'), null);
});

test('what a send has now: sent artifacts by their id on the site, the others unsent; the home page only when sent', () => {
  const content = folderShareContent(TREE, ARTIFACTS, 'top', 'official');
  const { sent, unsent } = folderSentOf({ name: 'Top', description: 'About', home: 'a-top' }, content, { 'a-top': 's1', 'a-team': 's2', 'a-gone': 's9' });
  assert.deepEqual(sent, {
    name: 'Top',
    description: 'About',
    home: 's1',
    folders: [
      ['team', 'team', null],
      ['inner', 'inner', 'team'],
    ],
    items: [
      ['s1', null],
      ['s2', 'team'],
    ],
  });
  assert.deepEqual(unsent, ['a-inner']);
  // A home page not sent yet, excluded, gone, or in a subfolder is not sent as one.
  assert.equal(folderSentOf({ name: 'Top', home: 'a-top' }, content, {}).sent.home, null);
  assert.equal(folderSentOf({ name: 'Top', home: 'a-hidden' }, content, { 'a-hidden': 's3' }).sent.home, null);
  assert.equal(folderSentOf({ name: 'Top', home: 'a-team' }, content, { 'a-team': 's2' }).sent.home, null);
  assert.equal(folderSentOf({ name: 'Top', home: 'gone' }, content, {}).sent.home, null);
  assert.equal(folderSentOf({ name: 'Top' }, content, {}).sent.description, '');
  // A name an object has by its prototype is not a member.
  assert.deepEqual(folderSentOf({ name: 'T' }, { folders: [], artifacts: [{ id: 'toString', folderId: null }] }, {}).unsent, ['toString']);
});

test('behind: what was sent and the tree now differ, order aside; nothing known is behind', () => {
  const now: FolderSent = {
    name: 'Top',
    description: '',
    home: null,
    folders: [
      ['team', 'team', null],
      ['inner', 'inner', 'team'],
    ],
    items: [
      ['s1', null],
      ['s2', 'team'],
    ],
  };
  const same: FolderSent = { ...now, folders: [...now.folders].reverse(), items: [...now.items].reverse() };
  assert.equal(folderSentBehind(same, now), false);
  assert.equal(folderSentBehind(undefined, now), true);
  assert.equal(folderSentBehind({ ...now, name: 'Old' }, now), true);
  assert.equal(folderSentBehind({ ...now, description: 'Old' }, now), true);
  assert.equal(folderSentBehind({ ...now, home: 's1' }, now), true);
  assert.equal(folderSentBehind({ ...now, folders: [['team', 'Team old', null], now.folders[1]!] }, now), true, 'a subfolder renamed');
  assert.equal(folderSentBehind({ ...now, items: [['s1', null], ['s2', null]] }, now), true, 'an artifact moved');
  assert.equal(folderSentBehind({ ...now, items: [...now.items, ['s3', null]] }, now), true, 'an artifact taken out');
  assert.equal(folderSentBehind({ ...now, folders: [now.folders[0]!] }, now), true, 'a subfolder added');
  // A record from an older daemon may lack fields.
  assert.equal(folderSentBehind({ name: 'Top', home: null } as unknown as FolderSent, now), true);
});

test('moving: the shares an artifact joins and leaves', () => {
  const into = folderMoveShares(TREE, { kind: 'artifact', id: 'a-other', folderId: 'other' }, 'inner');
  assert.deepEqual(into.gains.map((s) => `${s.site}:${s.id}`), ['mine:team', 'official:top']);
  assert.deepEqual(into.loses, []);
  const out = folderMoveShares(TREE, { kind: 'artifact', id: 'a-inner', folderId: 'inner' }, null);
  assert.deepEqual(out.gains, []);
  assert.deepEqual(out.loses.map((s) => `${s.site}:${s.id}`), ['mine:team', 'official:top']);
  const within = folderMoveShares(TREE, { kind: 'artifact', id: 'a-inner', folderId: 'inner' }, 'top');
  assert.deepEqual(within.gains, []);
  assert.deepEqual(within.loses.map((s) => `${s.site}:${s.id}`), ['mine:team'], 'still in the share of top');
  const excluded = folderMoveShares(TREE, { kind: 'artifact', id: 'a-top', folderId: 'top' }, 'deep');
  assert.deepEqual(excluded.loses.map((s) => s.site), ['official'], 'into an excluded subfolder');
  const hidden = folderMoveShares(TREE, { kind: 'artifact', id: 'a-hidden', folderId: 'top' }, 'team');
  assert.deepEqual(hidden.gains.map((s) => s.site), ['mine'], 'still excluded from the share of top');
  assert.deepEqual(folderMoveShares(TREE, { kind: 'artifact', id: 'a-top', folderId: 'top' }, 'top'), { gains: [], loses: [] });
  assert.deepEqual(folderMoveShares(TREE, { kind: 'artifact', id: 'a-x', folderId: null }, 'fld_none'), { gains: [], loses: [] });
});

test('moving: a folder takes its own shares along; only those above change', () => {
  const up = folderMoveShares(TREE, { kind: 'folder', id: 'team' }, null);
  assert.deepEqual(up.gains, []);
  assert.deepEqual(up.loses.map((s) => `${s.site}:${s.id}`), ['official:top']);
  const into = folderMoveShares(TREE, { kind: 'folder', id: 'other' }, 'inner');
  assert.deepEqual(into.gains.map((s) => `${s.site}:${s.id}`), ['mine:team', 'official:top']);
  const between = [node('p', null, { s: {} }), node('q', null, { s: {} }), node('f', 'p')];
  const moved = folderMoveShares(between, { kind: 'folder', id: 'f' }, 'q');
  assert.deepEqual(moved.gains.map((s) => s.id), ['q'], 'the same site, another share');
  assert.deepEqual(moved.loses.map((s) => s.id), ['p']);
  // Into itself: refused elsewhere (`moveRefusal`); the walk still ends.
  assert.deepEqual(folderMoveShares(TREE, { kind: 'folder', id: 'top' }, 'inner').loses, []);
});

test('suggestions: the source\'s artifacts in no folder, but those passed over; none when follow is off', () => {
  const source = [art('n1', null), art('n2', 'other'), art('n3', 'fld_gone'), { id: 'n4' }, art('n5', null)];
  assert.deepEqual(folderSuggested(TREE, { dismissed: ['n5', 'unknown'] }, source), ['n1', 'n3', 'n4']);
  assert.deepEqual(folderSuggested(TREE, { follow: 'suggest' }, source), ['n1', 'n3', 'n4', 'n5']);
  assert.deepEqual(folderSuggested(TREE, { follow: 'off' }, source), []);
});

test('a site says how it takes folders, per way of sharing; the account may say otherwise', () => {
  const SITE = 'https://share.example.com';
  const read = readSiteDiscovery(
    {
      open_artifacts: SITE_DISCOVERY_VERSION,
      site: { name: 'Example' },
      snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'], folders: { max: 50, sign_in: false, extra: 1 } },
      live: { protocol: 1, api: `${SITE}/link`, access: ['restricted', 'link'], roles: ['viewer'], folders: true },
    },
    SITE,
  );
  assert.ok('discovery' in read);
  const caps = siteCapsOf(read.discovery);
  assert.deepEqual(caps.snapshot?.folders, { max: 50 });
  assert.deepEqual(caps.live?.folders, {});
  assert.deepEqual(folderSyncModesOf(caps), ['live', 'snapshot']);

  for (const bad of [false, 'yes', 3, null, []]) {
    const doc = readSiteDiscovery({ open_artifacts: SITE_DISCOVERY_VERSION, site: {}, snapshot: { protocol: 1, api: `${SITE}/api/v1`, access: ['link'], roles: ['viewer'], folders: bad } }, SITE);
    assert.ok('discovery' in doc);
    assert.equal(doc.discovery.snapshot?.folders, undefined, JSON.stringify(bad));
  }
  const odd = readSiteDiscovery({ open_artifacts: SITE_DISCOVERY_VERSION, site: {}, live: { protocol: 1, api: `${SITE}/l`, access: ['link'], roles: ['viewer'], folders: { max: -1, sign_in: 'yes' } } }, SITE);
  assert.ok('discovery' in odd);
  assert.deepEqual(odd.discovery.live?.folders, {});

  const account = withAccountCaps(caps, { live: { access: ['link'], roles: ['viewer'], folders: { sign_in: true, max: 5 } }, snapshot: { access: ['link'], roles: ['viewer'] } }, SITE);
  assert.deepEqual(account.live?.folders, { max: 5, sign_in: true });
  assert.equal(account.snapshot?.folders, undefined);
  assert.deepEqual(folderSyncModesOf(account), ['live']);
  assert.deepEqual(folderSyncModesOf({}), []);
});

test('folder sharing routes, codes and limits', () => {
  assert.deepEqual(
    Object.values(LIBRARY_ROUTES).filter((route) => route.startsWith('folders.s')).sort(),
    ['folders.share', 'folders.share.exclude', 'folders.share.facts', 'folders.share.settings', 'folders.share.status', 'folders.share.stop', 'folders.suggestions', 'folders.suggestions.dismiss'],
  );
  assert.deepEqual(Object.values(LINK_FOLDER_ROUTES).sort(), ['folder.share', 'folders', 'folders.stop']);
  for (const route of Object.values(LINK_FOLDER_ROUTES)) assert.ok(!(Object.values(LINK_ROUTES) as string[]).includes(route), route);
  assert.equal(FOLDER_ERRORS.shared, 'folder_shared');
  assert.equal(FOLDER_ERRORS.unsupported, 'folders_unsupported');
  assert.equal(FOLDER_ERRORS.homeInvalid, 'folder_home_invalid');
  assert.equal(FOLDER_ERRORS.descriptionInvalid, 'folder_description_invalid');
  assert.deepEqual(WEB_FOLDER_LIMITS, { folders: 50, items: 500, subfolders: 200, depth: 8 });
});
