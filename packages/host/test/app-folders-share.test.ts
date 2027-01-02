/**
 * Sharing a library folder on the site (Node's SQLite here, D1 when the Cloudflare suite runs this file):
 * `folder.share` read and changed (who may do which), the shared folders above one (`inherited`), its links at
 * `/s/<token>` (signed in, anonymous, a link that does not work, one reset), a folder's page `/f/<id>`, and the guards
 * `folder.share` and `folder.move`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FolderMovePreview, FolderShareView, FolderView, HomeBoot } from '@openartifactsai/protocol';
import { SIGN_IN_PATH } from '../src/core/auth/routes.ts';
import { bootOf, makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };

async function call(app: TestApp, route: string, cookie: string | undefined, body?: unknown): Promise<Answer> {
  const response = await app.fetch(`/api/open-artifacts.${route}`, { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

async function create(app: TestApp, cookie: string, name: string, parentId?: string): Promise<FolderView> {
  return expect(await call(app, 'folders.create', cookie, { name, ...(parentId ? { parentId } : {}) }), 201).folder as FolderView;
}

/** Text as `escapeHtml` writes it into an attribute (only `&` occurs in a sign-in address). */
const escapeAmp = (text: string): string => text.replace(/&/g, '&amp;');

const share = async (app: TestApp, cookie: string | undefined, id: string): Promise<Answer> => call(app, `folder.share?id=${encodeURIComponent(id)}`, cookie);
const change = async (app: TestApp, cookie: string, id: string, body: Record<string, unknown>): Promise<FolderShareView> => expect(await call(app, 'folder.share', cookie, { id, ...body }), 200) as unknown as FolderShareView;

/** The token of a link address. */
const tokenOf = (url: string | undefined): string => {
  assert.ok(url, 'a link address');
  return url.slice(url.lastIndexOf('/') + 1);
};

async function opens(app: TestApp, cookie: string, id: string): Promise<boolean> {
  return (await app.fetch(`/api/open-artifacts.artifact?id=${id}`, { cookie })).status === 200;
}

test('sharing a folder with a plugin group grants access to its subfolders only for that provider and group', async () => {
  const app = await makeApp();
  try {
    const owner = await app.person('Ada');
    const editor = await app.person('Bo');
    const other = await app.person('Cy');
    await app.catalog.setUserGroups(owner.user.id, 'plugin:team-login', ['plugin:team-login:design']);
    await app.catalog.setUserGroups(editor.user.id, 'plugin:team-login', ['plugin:team-login:design']);
    await app.catalog.setUserGroups(other.user.id, 'plugin:other', ['plugin:other:design']);
    const team = await create(app, owner.cookie, 'Team');
    const child = await create(app, owner.cookie, 'Plans', team.id);
    const board = await app.artifact(owner.user);
    expect(await call(app, 'folders.move', owner.cookie, { kind: 'artifact', id: board.id, to: child.id }), 200);

    const member = 'group:plugin:team-login:design';
    const shared = await change(app, owner.cookie, team.id, { members: { [member]: 'editor' } });
    assert.deepEqual(shared.cloud.groups, [{ id: member, label: 'design', provider: 'plugin:team-login' }]);
    assert.deepEqual(shared.cloud.members.map((m) => [m.id, m.role, m.label, m.provider]), [[member, 'editor', 'design', 'plugin:team-login']]);
    const asEditor = expect(await share(app, editor.cookie, team.id), 200) as unknown as FolderShareView;
    assert.equal(asEditor.cloud.groups, undefined);
    assert.equal(await opens(app, editor.cookie, board.id), true);
    assert.equal(await opens(app, other.cookie, board.id), false);
    await change(app, owner.cookie, team.id, { members: { [member]: null } });
    assert.equal(await opens(app, editor.cookie, board.id), false);
  } finally {
    await app.close();
  }
});

test("folder.share: every role reads it, only the owner changes it, a stranger finds nothing; the folder's lists say it is shared", async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const eve = await app.person('Eve');
    const team = await create(app, ada.cookie, 'Team');

    // The owner's first look makes the links (off while the folder is restricted).
    const first = expect(await share(app, ada.cookie, team.id), 200) as unknown as FolderShareView;
    assert.equal(first.id, team.id);
    assert.equal(first.name, 'Team');
    assert.equal(first.cloud.access, 'restricted');
    assert.equal(first.cloud.canManage, true);
    assert.equal(first.cloud.url, `${app.config.appOrigin}/f/${team.id}`);
    assert.deepEqual(first.cloud.owner, { id: ada.user.id, name: 'Ada', email: 'ada@example.com' });
    assert.deepEqual(first.cloud.members, []);
    assert.deepEqual(first.inherited, []);
    assert.deepEqual(Object.keys(first.links).sort(), ['commenter', 'editor', 'viewer']);
    for (const link of Object.values(first.links)) assert.match(link!.url ?? '', new RegExp(`^${app.config.appOrigin}/s/[A-Za-z0-9_-]{16,64}$`));

    // A change: Bob as a viewer, an invited address, the general access to `link` and the viewer link on.
    const changed = await change(app, ada.cookie, team.id, { members: { 'email:bob@example.com': 'viewer', 'email:new@example.com': 'commenter' }, access: 'link', links: { viewer: true, editor: false } });
    assert.equal(changed.cloud.access, 'link');
    assert.deepEqual(
      // Members made in the same millisecond have no order of their own.
      changed.cloud.members.map((m) => [m.id, m.role, m.pending ?? false]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      [
        ['email:new@example.com', 'commenter', true],
        [`user:${bob.user.id}`, 'viewer', false],
      ],
    );
    assert.equal(changed.links.editor?.on, false);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'folder.share' })).length, 1);
    assert.equal(((await call(app, 'folders', ada.cookie)).body.folders as FolderView[]).find((f) => f.id === team.id)?.shared, true);

    // Bob reads it: no way to manage, no address above his own role, no email of others.
    const bobs = expect(await share(app, bob.cookie, team.id), 200) as unknown as FolderShareView;
    assert.equal(bobs.cloud.canManage, false);
    assert.ok(bobs.links.viewer?.url, 'the viewer link works and is not above his role');
    assert.equal(bobs.links.editor?.url, undefined);
    assert.equal(bobs.links.commenter?.url, undefined);
    expect(await call(app, 'folder.share', bob.cookie, { id: team.id, access: 'restricted' }), 403, 'not_granted');

    // A stranger: nothing there; signed out: 401.
    expect(await share(app, eve.cookie, team.id), 404, 'not_found');
    expect(await call(app, 'folder.share', eve.cookie, { id: team.id, access: 'restricted' }), 404, 'not_found');
    expect(await share(app, undefined, team.id), 401, 'unauthorized');

    // A change is checked whole: nothing applies when one part is wrong.
    expect(await call(app, 'folder.share', ada.cookie, { id: team.id, access: 'public' }), 400, 'invalid_argument');
    expect(await call(app, 'folder.share', ada.cookie, { id: team.id, members: { 'email:cy@example.com': 'viewer', [`user:${ada.user.id}`]: 'viewer' } }), 400, 'invalid_argument');
    expect(await call(app, 'folder.share', ada.cookie, { id: team.id, settings: { viewersCanExport: true } }), 400, 'invalid_argument');
    assert.equal((await change(app, ada.cookie, team.id, {})).cloud.members.length, 2);

    // Removing Bob takes the folder away from him.
    await change(app, ada.cookie, team.id, { members: { [`user:${bob.user.id}`]: null } });
    expect(await share(app, bob.cookie, team.id), 404, 'not_found');
  } finally {
    await app.close();
  }
});

test('folder.share: an address invited before someone proved it keeps its grant; the row names them, also above an artifact', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const team = await create(app, ada.cookie, 'Team');
    const board = await app.artifact(ada.user, { title: 'Board' });
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: team.id }), 200);
    await change(app, ada.cookie, team.id, { members: { 'email:ann@example.com': 'commenter' } });
    const ann = await app.person('Ann', 'ann@example.com');
    const listed = (expect(await share(app, ada.cookie, team.id), 200) as unknown as FolderShareView).cloud.members;
    assert.deepEqual(listed.map((m) => [m.id, m.label, m.email, m.role, m.pending ?? false]), [['email:ann@example.com', 'Ann', 'ann@example.com', 'commenter', false]]);
    const changed = await change(app, ada.cookie, team.id, { members: { 'email:ann@example.com': 'viewer' } });
    assert.deepEqual(changed.cloud.members.map((m) => [m.id, m.role]), [['email:ann@example.com', 'viewer']]);
    assert.deepEqual((await app.catalog.listFolderGrants(team.id)).map((g) => [g.subjectKind, g.subject, g.role]), [['email', 'ann@example.com', 'viewer']]);
    expect(await share(app, ann.cookie, team.id), 200);

    // An artifact filed in the folder lists the folder's row the same way.
    const view = (await (await app.fetch(`/api/open-artifacts.artifact.share?id=${board.id}`, { cookie: ada.cookie })).json()) as { cloud: { inherited?: { members: { id: string; label: string; pending?: boolean }[] }[] } };
    const above = view.cloud.inherited?.[0]?.members.find((m) => m.id === 'email:ann@example.com');
    assert.equal(above?.label, 'Ann');
    assert.equal(above?.pending, undefined);
  } finally {
    await app.close();
  }
});

test('inherited: the shared folders above one, nearest first, only those the reader has a role on', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const cy = await app.person('Cy');
    const top = await create(app, ada.cookie, 'Top');
    const middle = await create(app, ada.cookie, 'Middle', top.id);
    const leaf = await create(app, ada.cookie, 'Leaf', middle.id);
    await change(app, ada.cookie, top.id, { members: { [`user:${bob.user.id}`]: 'viewer' } });
    await change(app, ada.cookie, middle.id, { access: 'link', links: { viewer: true } });
    await change(app, ada.cookie, leaf.id, { members: { [`user:${cy.user.id}`]: 'editor' } });

    const view = expect(await share(app, ada.cookie, leaf.id), 200) as unknown as FolderShareView;
    assert.deepEqual(
      view.inherited.map((i) => [i.id, i.name, i.access, i.members.map((m) => m.id)]),
      [
        [middle.id, 'Middle', 'link', []],
        [top.id, 'Top', 'restricted', [`user:${bob.user.id}`]],
      ],
    );
    // Bob has his role from Top: he sees both above.
    assert.equal((expect(await share(app, bob.cookie, leaf.id), 200) as unknown as FolderShareView).inherited.length, 2);
    // Cy has hers on Leaf only: nothing above it is shown to her.
    const cys = expect(await share(app, cy.cookie, leaf.id), 200) as unknown as FolderShareView;
    assert.deepEqual(cys.inherited, []);
    assert.deepEqual(cys.cloud.members.map((m) => m.id), [`user:${cy.user.id}`]);
    expect(await share(app, cy.cookie, top.id), 404, 'not_found');
  } finally {
    await app.close();
  }
});

test("a folder's link: a signed-in person joins and goes to the folder's page, an anonymous one is asked a name; off, restricted or reset, it does not work", async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const dan = await app.person('Dan');
    const box = await create(app, ada.cookie, 'Box');
    const board = await app.artifact(ada.user);
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    const view = await change(app, ada.cookie, box.id, { access: 'link', links: { commenter: true } });
    const token = tokenOf(view.links.commenter?.url);

    // Anonymous: the name form (guests are on), with a way to sign in instead that comes back here.
    const anonymous = await app.fetch(`/s/${token}`);
    assert.equal(anonymous.status, 200);
    const form = await anonymous.text();
    assert.match(form, /<input id="n" name="name"/);
    assert.ok(form.includes(escapeAmp(`${SIGN_IN_PATH}?${new URLSearchParams({ return_to: `/s/${token}` })}`)));

    // A request that is not the person's own visit asks first and joins nobody.
    const framed = await app.fetch(`/s/${token}`, { cookie: dan.cookie, headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' } });
    assert.equal(framed.status, 200);
    assert.match(await framed.text(), /<form method="post">/);
    assert.equal(await opens(app, dan.cookie, board.id), false);

    // Signed in: joins, lands on the folder's page, and opens what is in it with the link's role.
    const joined = await app.fetch(`/s/${token}`, { cookie: dan.cookie });
    assert.equal(joined.status, 303);
    assert.equal(joined.headers.get('location'), `/f/${box.id}`);
    assert.deepEqual((await app.catalog.listFolderGuests(box.id)).map((g) => g.userId), [dan.user.id]);
    assert.equal(((await call(app, `artifact?id=${board.id}`, dan.cookie)).body as { role?: string }).role, 'commenter');
    const dans = ((await call(app, 'folders', dan.cookie)).body.folders as FolderView[]).find((f) => f.id === box.id);
    assert.equal(dans?.role, 'commenter');
    assert.ok(app.heard['access-changed'].some((e) => e.id === board.id));
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'folder.join' })).length, 1);
    // Again: straight to the page.
    assert.equal((await app.fetch(`/s/${token}`, { cookie: dan.cookie })).headers.get('location'), `/f/${box.id}`);

    const dead = async (path: string, cookie?: string): Promise<void> => {
      const response = await app.fetch(path, { ...(cookie ? { cookie } : {}) });
      assert.equal(response.status, 404, path);
      assert.match(await response.text(), /This link does not work/);
    };
    // The link off: it does not work, and Dan's role through it is gone.
    await change(app, ada.cookie, box.id, { links: { commenter: false } });
    await dead(`/s/${token}`, dan.cookie);
    assert.equal(await opens(app, dan.cookie, board.id), false);
    // On again but the folder restricted: still not.
    await change(app, ada.cookie, box.id, { links: { commenter: true }, access: 'restricted' });
    await dead(`/s/${token}`, dan.cookie);
    await dead(`/s/${token}`);
    assert.equal(await opens(app, dan.cookie, board.id), false);
    await change(app, ada.cookie, box.id, { access: 'link' });
    assert.ok(await opens(app, dan.cookie, board.id), 'Dan is back while the link works');
    // Reset: the old address is dead, the people who opened it are out, the new one works.
    const reset = await change(app, ada.cookie, box.id, { reset: ['commenter'] });
    const fresh = tokenOf(reset.links.commenter?.url);
    assert.notEqual(fresh, token);
    await dead(`/s/${token}`, dan.cookie);
    assert.equal(await opens(app, dan.cookie, board.id), false);
    assert.equal((await app.fetch(`/s/${fresh}`, { cookie: dan.cookie })).headers.get('location'), `/f/${box.id}`);
    assert.ok(await opens(app, dan.cookie, board.id));
    // An artifact's link still works as before beside them.
    await app.catalog.setGeneralAccess(board.id, 'link');
    const artifactLink = await app.catalog.createLink(board.id, 'viewer');
    assert.equal((await app.fetch(`/s/${artifactLink.token}`, { cookie: (await app.person('Fay')).cookie })).headers.get('location'), `/a/${board.id}`);
  } finally {
    await app.close();
  }
});

test("a folder's page /f/<id>: the home page in that folder for whoever has a role; sign in first; the same page for no role and no folder", async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const box = await create(app, ada.cookie, 'Box');

    const page = await app.fetch(`/f/${box.id}`, { cookie: ada.cookie });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const boot = bootOf(await page.text(), '__OPEN_ARTIFACTS_HOME__') as HomeBoot;
    assert.deepEqual(boot.folderPage, { id: box.id });
    assert.equal(boot.cloud?.user?.id, ada.user.id);
    assert.match(boot.cloud?.signInUrl ?? '', new RegExp(encodeURIComponent(`/f/${box.id}`)));

    const anonymous = await app.fetch(`/f/${box.id}`);
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('location'), `${SIGN_IN_PATH}?${new URLSearchParams({ return_to: `/f/${box.id}` })}`);

    const stranger = await app.fetch(`/f/${box.id}`, { cookie: bob.cookie });
    const nowhere = await app.fetch('/f/fld_0000000000nothere0000', { cookie: bob.cookie });
    assert.equal(stranger.status, 403);
    assert.equal(nowhere.status, 403, 'a folder that is not there answers as one that is not shared');
    const text = await stranger.text();
    assert.match(text, /This folder is not shared with you/);
    assert.doesNotMatch(text, /Box/);
    assert.equal((await nowhere.text()).replace(/fld_[0-9a-z]+/g, ''), text.replace(/fld_[0-9a-z]+/g, ''));

    await change(app, ada.cookie, box.id, { members: { [`user:${bob.user.id}`]: 'viewer' } });
    const shared = await app.fetch(`/f/${box.id}`, { cookie: bob.cookie });
    assert.equal(shared.status, 200);
    assert.deepEqual((bootOf(await shared.text(), '__OPEN_ARTIFACTS_HOME__') as HomeBoot).folderPage, { id: box.id });
  } finally {
    await app.close();
  }
});

test('the guards folder.share and folder.move refuse with their sentence, and nothing changes', async () => {
  const asked: Array<{ action: string; detail: Record<string, unknown>; artifact?: { id: string } }> = [];
  const app = await makeApp({
    plugins: [
      {
        plugin: {
          id: 'folders',
          apiVersion: 1,
          guard: (input: (typeof asked)[number]) => {
            asked.push(input);
            if (input.action === 'folder.share' && (input.detail.changes as { access?: string }).access === 'link') return { deny: 'No links here.' };
            if (input.action === 'folder.move' && (input.detail.gains as { people: number }).people > 1) return { deny: 'Not to so many.' };
            return undefined;
          },
        },
      },
    ],
  });
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const cy = await app.person('Cy');
    const box = await create(app, ada.cookie, 'Box');
    const board = await app.artifact(ada.user);

    const refused = expect(await call(app, 'folder.share', ada.cookie, { id: box.id, access: 'link' }), 403, 'not_granted');
    assert.equal(refused.message, 'No links here.');
    assert.equal((await app.catalog.getFolder(box.id))?.generalAccess, 'restricted');
    const share = asked.find((a) => a.action === 'folder.share')!;
    assert.deepEqual(share.detail.folder, { id: box.id, name: 'Box', owner: ada.user.id });

    await change(app, ada.cookie, box.id, { members: { [`user:${bob.user.id}`]: 'viewer', [`user:${cy.user.id}`]: 'viewer' } });
    const preview = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 409, 'move_preview_required').preview as FolderMovePreview;
    assert.equal(asked.filter((a) => a.action === 'folder.move').length, 0, 'asked only once the move is confirmed');
    const denied = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id, confirm: preview.digest }), 403, 'not_granted');
    assert.equal(denied.message, 'Not to so many.');
    assert.equal(await app.catalog.artifactFolderId(board.id), null);
    assert.equal(await opens(app, bob.cookie, board.id), false);
    const move = asked.find((a) => a.action === 'folder.move')!;
    assert.deepEqual(move.detail, { kind: 'artifact', id: board.id, from: null, to: box.id, gains: { people: 2, link: false }, loses: { people: 0, link: false }, via: 'site' });
    assert.equal(share.detail.via, 'site');
    assert.equal(move.artifact?.id, board.id);
    // A move that changes nothing is not asked.
    const other = await create(app, ada.cookie, 'Other');
    const before = asked.length;
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: other.id }), 200);
    assert.equal(asked.length, before);
  } finally {
    await app.close();
  }
});

test("OA_SHARE_PEOPLE on folders: a kind that is off is refused with a sentence about folders; a share of it made before is listed, gives nothing on the folder or in it, and is removable; the view says the kinds", async () => {
  const site = await makeApp({ env: { OA_SHARE_PEOPLE: 'email' } });
  try {
    const ann = await site.person('Ann', 'ann@example.com');
    const kim = await site.person('Kim', 'kim@acme.org');
    const box = await create(site, ann.cookie, 'Box');
    const inner = await create(site, ann.cookie, 'Inner', box.id);
    const board = await site.artifact(ann.user);
    expect(await call(site, 'folders.move', ann.cookie, { kind: 'artifact', id: board.id, to: inner.id }), 200);
    // Made while domains were allowed.
    await site.catalog.upsertFolderGrant({ folderId: box.id, subjectKind: 'domain', subject: 'acme.org', role: 'editor', createdBy: ann.user.id });

    for (const [member, sentence] of [
      ['domain:acme.org', 'This site does not let folders be shared with everyone at an email domain.'],
      ['group:github:acme/devs', 'This site does not let folders be shared with a sign-in group.'],
      ['group:plugin:team-login:design', 'This site does not let folders be shared with a sign-in group.'],
    ] as const) {
      expect(await call(site, 'folder.share', ann.cookie, { id: box.id, members: { [member]: 'viewer', 'email:bob@example.org': 'viewer' } }), 403, 'not_granted');
      const refused = await call(site, 'folder.share', ann.cookie, { id: box.id, members: { [member]: 'viewer' } });
      assert.equal(refused.body.message, sentence);
    }
    // Nothing of a refused change applied; the old domain share is listed, and the view says which kinds the site takes.
    await site.catalog.setUserGroups(ann.user.id, 'oidc:corp', ['oidc:corp:ops']);
    const view = expect(await share(site, ann.cookie, box.id), 200) as unknown as FolderShareView;
    assert.equal(view.cloud.groups, undefined);
    assert.deepEqual(view.cloud.members.map((m) => m.id), ['domain:acme.org']);
    assert.deepEqual(view.people, ['email']);
    // It gives Kim nothing: not the folder, not the folder in it, not the artifact below.
    expect(await share(site, kim.cookie, box.id), 404, 'not_found');
    expect(await share(site, kim.cookie, inner.id), 404, 'not_found');
    assert.deepEqual(((await call(site, 'folders', kim.cookie)).body.folders as FolderView[]).map((f) => f.id), []);
    assert.equal(await opens(site, kim.cookie, board.id), false);
    // A move into a folder whose only share gives nothing changes nobody's access: no preview to confirm.
    const other = await site.artifact(ann.user);
    expect(await call(site, 'folders.move', ann.cookie, { kind: 'artifact', id: other.id, to: box.id }), 200);
    // Nor can it be given another role; it can be removed, and an email share still works, down the tree.
    expect(await call(site, 'folder.share', ann.cookie, { id: box.id, members: { 'domain:acme.org': 'viewer' } }), 403, 'not_granted');
    const done = await change(site, ann.cookie, box.id, { members: { 'domain:acme.org': null, 'email:kim@acme.org': 'commenter' } });
    assert.deepEqual(done.cloud.members.map((m) => m.id), [`user:${kim.user.id}`]);
    assert.equal(((await call(site, `artifact?id=${board.id}`, kim.cookie)).body as { role?: string }).role, 'commenter');
  } finally {
    await site.close();
  }

  // A site that allows every kind: the same domain share gives the role, and the view leaves `people` out.
  const open = await makeApp();
  try {
    const ann = await open.person('Ann', 'ann@example.com');
    const kim = await open.person('Kim', 'kim@acme.org');
    const box = await create(open, ann.cookie, 'Box');
    const board = await open.artifact(ann.user);
    expect(await call(open, 'folders.move', ann.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    await change(open, ann.cookie, box.id, { members: { 'domain:acme.org': 'viewer' } });
    const view = expect(await share(open, ann.cookie, box.id), 200) as unknown as FolderShareView;
    assert.equal(view.people, undefined);
    assert.ok(await opens(open, kim.cookie, board.id));
  } finally {
    await open.close();
  }

  // `none`: nobody by name, a person with an account here included; the view says so.
  const closed = await makeApp({ env: { OA_SHARE_PEOPLE: 'none' } });
  try {
    const ann = await closed.person('Ann', 'ann@example.com');
    const kim = await closed.person('Kim', 'kim@acme.org');
    const box = await create(closed, ann.cookie, 'Box');
    for (const member of ['email:kim@acme.org', `user:${kim.user.id}`, 'email:new@example.org']) {
      const refused = expect(await call(closed, 'folder.share', ann.cookie, { id: box.id, members: { [member]: 'viewer' } }), 403, 'not_granted');
      assert.equal(refused.message, 'This site does not let folders be shared with a person by name or email address.');
    }
    assert.deepEqual(await closed.catalog.listFolderGrants(box.id), []);
    assert.deepEqual((expect(await share(closed, ann.cookie, box.id), 200) as unknown as FolderShareView).people, []);
  } finally {
    await closed.close();
  }
});

test("OA_GUESTS=false: a folder's link works as before (it is for signed-in people), and its view is the same", async () => {
  const app = await makeApp({ env: { OA_GUESTS: 'false' } });
  try {
    const ada = await app.person('Ada');
    const dan = await app.person('Dan');
    const box = await create(app, ada.cookie, 'Box');
    const board = await app.artifact(ada.user);
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    const view = await change(app, ada.cookie, box.id, { access: 'link', links: { viewer: true } });
    assert.equal(view.cloud.access, 'link');
    assert.equal(view.links.viewer?.on, true);
    const token = tokenOf(view.links.viewer?.url);
    const anonymous = await app.fetch(`/s/${token}`);
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('location'), `${SIGN_IN_PATH}?${new URLSearchParams({ return_to: `/s/${token}` })}`);
    const joined = await app.fetch(`/s/${token}`, { cookie: dan.cookie });
    assert.equal(joined.status, 303);
    assert.equal(joined.headers.get('location'), `/f/${box.id}`);
    assert.equal(((await call(app, `artifact?id=${board.id}`, dan.cookie)).body as { role?: string }).role, 'viewer');
  } finally {
    await app.close();
  }
});

test('a role that came through a folder goes when the person\'s sessions end or their account is closed, as any other', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const cy = await app.person('Cy');
    const box = await create(app, ada.cookie, 'Box');
    const board = await app.artifact(ada.user);
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    await change(app, ada.cookie, box.id, { members: { [`user:${bob.user.id}`]: 'editor', [`user:${cy.user.id}`]: 'viewer' } });
    assert.ok(await opens(app, bob.cookie, board.id));
    assert.ok(await opens(app, cy.cookie, board.id));

    // Bob's sessions end (`ctx.host.users.endSessions`): his cookie reaches neither the folder nor what is in it.
    await app.catalog.endUserSessions(bob.user.id);
    assert.equal(await opens(app, bob.cookie, board.id), false);
    expect(await share(app, bob.cookie, box.id), 401, 'unauthorized');
    assert.equal((await call(app, 'folders', bob.cookie)).status, 401);

    // Cy's account is closed: the same, and the live role lookup (page connections) has no role for her either.
    await app.catalog.disableUser(cy.user.id);
    app.ctx.access.invalidate();
    assert.equal(await opens(app, cy.cookie, board.id), false);
    assert.equal(await app.ctx.access.role(board.id, { kind: 'user', id: cy.user.id }), null);
    // The share itself stays, as an artifact's does.
    assert.equal((await app.catalog.listFolderGrants(box.id)).length, 2);
  } finally {
    await app.close();
  }
});
