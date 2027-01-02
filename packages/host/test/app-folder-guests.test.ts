/**
 * Guests of a library folder's link (Node's SQLite here, D1 when the Cloudflare suite runs this file): someone not
 * signed in opens the link under a name and has its role on the folder and on everything in it, now and later, while
 * guests are on, the link is on and the folder's access is `link`; the cookie per folder; what they see at `/f/<id>`;
 * the folder's Share view listing them with removal; and the access cache a page token goes through.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FolderShareView, FolderView, ShareGuest, ShellBoot } from '@openartifactsai/protocol';
import { SIGN_IN_PATH } from '../src/core/auth/routes.ts';
import { folderGuestCookie, MAX_FOLDER_GUEST_COOKIES } from '../src/core/auth/session.ts';
import { bootOf, cookiesSet, makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };
type ViewWithGuests = FolderShareView & { guests: ShareGuest[] };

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

const change = async (app: TestApp, cookie: string, id: string, body: Record<string, unknown>): Promise<ViewWithGuests> =>
  expect(await call(app, 'folder.share', cookie, { id, ...body }), 200) as unknown as ViewWithGuests;

const tokenOf = (url: string | undefined): string => {
  assert.ok(url, 'a link address');
  return url.slice(url.lastIndexOf('/') + 1);
};

/** Someone not signed in gives a name at a link: the cookie it sets, as a `Cookie` header. */
async function join(app: TestApp, token: string, name: string): Promise<{ response: Response; cookie: string }> {
  const response = await app.fetch(`/s/${token}`, { body: new URLSearchParams({ name }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = Object.entries(cookiesSet(response))
    .map(([key, value]) => `${key}=${value}`)
    .join('; ');
  return { response, cookie };
}

/** The role the artifact API answers for these cookies, or the status when it answers none. */
async function roleOf(app: TestApp, cookie: string, id: string): Promise<string | number> {
  const response = await app.fetch(`/api/open-artifacts.artifact?id=${id}`, { cookie });
  if (response.status !== 200) return response.status;
  return ((await response.json()) as { role: string }).role;
}

/** Files an artifact in a folder, confirming the preview when the move changes who may open it. */
async function move(app: TestApp, cookie: string, id: string, to: string): Promise<void> {
  const first = await call(app, 'folders.move', cookie, { kind: 'artifact', id, to });
  if (first.status === 200) return;
  const preview = expect(first, 409, 'move_preview_required').preview as { digest: string };
  expect(await call(app, 'folders.move', cookie, { kind: 'artifact', id, to, confirm: preview.digest }), 200);
}

/** Ada's Box (with Inner in it), Alpha in Box and Beta in Inner, its viewer link on. */
async function setUp(app: TestApp) {
  const ada = await app.person('Ada');
  const box = await create(app, ada.cookie, 'Box');
  const inner = await create(app, ada.cookie, 'Inner', box.id);
  const alpha = await app.artifact(ada.user, { title: 'Alpha' });
  const beta = await app.artifact(ada.user, { title: 'Beta' });
  const outside = await app.artifact(ada.user, { title: 'Outside' });
  expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: alpha.id, to: box.id }), 200);
  expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: beta.id, to: inner.id }), 200);
  const view = await change(app, ada.cookie, box.id, { access: 'link', links: { viewer: true } });
  return { ada, box, inner, alpha, beta, outside, token: tokenOf(view.links.viewer?.url) };
}

test('a guest by name: the form, the cookie per folder, the link\'s role on everything in it now and later, and the folder page they get', async () => {
  const app = await makeApp();
  try {
    const { ada, box, inner, alpha, beta, outside, token } = await setUp(app);
    const form = await app.fetch(`/s/${token}`);
    assert.equal(form.status, 200);
    assert.match(await form.text(), /You were invited to view what is in this folder/);

    const { response, cookie } = await join(app, token, 'Gus');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), `/f/${box.id}`);
    const name = folderGuestCookie(app.config, box.id).name;
    assert.equal(name, `oa_fguest_${box.id.replace('_', '-')}`);
    assert.ok(cookie.startsWith(`${name}=`));
    assert.match(response.headers.getSetCookie()[0]!, /HttpOnly/i);
    const [guest] = await app.catalog.listGuests(box.id);
    assert.equal(guest?.name, 'Gus');
    const audit = await app.catalog.listAudit({ actionPrefix: 'folder.join' });
    assert.deepEqual(audit.map((row) => [row.actorKind, row.actorId]), [['guest', guest!.id]]);
    // Opening the link again goes straight to the folder.
    assert.equal((await app.fetch(`/s/${token}`, { cookie })).headers.get('location'), `/f/${box.id}`);

    // The link's role on what is in the folder, at any depth; nothing outside it.
    assert.equal(await roleOf(app, cookie, alpha.id), 'viewer');
    assert.equal(await roleOf(app, cookie, beta.id), 'viewer');
    assert.equal(await roleOf(app, cookie, outside.id), 401);
    // And on what is put in it later.
    const later = await app.artifact(ada.user, { title: 'Later' });
    await move(app, ada.cookie, later.id, inner.id);
    assert.equal(await roleOf(app, cookie, later.id), 'viewer');

    // The page: no home, so the folder's contents as a list (a guest has no library), read-only.
    const page = await app.fetch(`/f/${box.id}`, { cookie });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<main class="oa-f-main"><h1>Box<\/h1>/);
    for (const row of [alpha, beta, later]) assert.ok(html.includes(`/f/${box.id}/${row.id}`), row.title);
    assert.doesNotMatch(html, /__OPEN_ARTIFACTS_HOME__/);
    assert.doesNotMatch(html, /class="oa-f-home"/, 'no way to a library of their own');
    assert.equal((await app.fetch(`/f/${box.id}?list`, { cookie })).status, 200);
    // The reading view, and Inner's own page (in the folder they joined).
    const reading = await app.fetch(`/f/${box.id}/${beta.id}`, { cookie });
    assert.equal(reading.status, 200);
    const boot = bootOf(await reading.text()) as ShellBoot;
    assert.deepEqual([boot.id, boot.cloud?.role, boot.cloud?.user], [beta.id, 'viewer', null]);
    assert.equal((await app.fetch(`/f/${inner.id}`, { cookie })).status, 200);
    // With a home page, /f/<id> opens it.
    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home: alpha.id }), 200);
    assert.equal((bootOf(await (await app.fetch(`/f/${box.id}`, { cookie })).text()) as ShellBoot).id, alpha.id);

    // A page token names the guest: the access cache gives the same role.
    const access = await app.ctx.access.role(alpha.id, { kind: 'guest', id: guest!.id });
    assert.equal(access?.role, 'viewer');
    assert.deepEqual(access && access.principal.kind === 'guest' ? access.principal.folder : null, box.id);
  } finally {
    await app.close();
  }
});

test('a folder guest loses it all when the link goes off, the folder goes back to restricted, the link is reset, or they are removed', async () => {
  const app = await makeApp();
  try {
    const { ada, box, alpha, token } = await setUp(app);
    const { cookie } = await join(app, token, 'Gus');
    // As a guest of an artifact whose link went off: "No access", not "not found" for someone not signed in.
    const noAccess = async (): Promise<void> => {
      const page = await app.fetch(`/f/${box.id}`, { cookie });
      assert.equal(page.status, 403);
      assert.match(await page.text(), /This folder is not shared with you/);
    };
    assert.equal(await roleOf(app, cookie, alpha.id), 'viewer');

    await change(app, ada.cookie, box.id, { links: { viewer: false } });
    assert.equal(await roleOf(app, cookie, alpha.id), 404);
    await noAccess();
    await change(app, ada.cookie, box.id, { links: { viewer: true } });
    assert.equal(await roleOf(app, cookie, alpha.id), 'viewer', 'back while the link works');

    await change(app, ada.cookie, box.id, { access: 'restricted' });
    assert.equal(await roleOf(app, cookie, alpha.id), 404);
    await change(app, ada.cookie, box.id, { access: 'link' });
    assert.equal(await roleOf(app, cookie, alpha.id), 'viewer');

    // The Share view lists them, as an artifact's does; removing them takes it away.
    const view = expect(await call(app, `folder.share?id=${box.id}`, ada.cookie), 200) as unknown as ViewWithGuests;
    assert.equal('signIn' in view, false, 'guests are on: a link lets in someone not signed in');
    assert.deepEqual(
      view.guests.map((g) => [g.name, g.role, g.active]),
      [['Gus', 'viewer', true]],
    );
    // A guest's role is the link's: only removal.
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, guests: { [view.guests[0]!.id]: 'editor' } }), 400, 'invalid_argument');
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, guests: { gst_nosuch: null } }), 404, 'not_found');
    const after = await change(app, ada.cookie, box.id, { guests: { [view.guests[0]!.id]: null } });
    assert.deepEqual(after.guests, []);
    assert.equal(await roleOf(app, cookie, alpha.id), 401, 'their cookie names nobody now');
    assert.ok(app.heard['access-changed'].some((e) => e.id === alpha.id));

    // Reset: a new guest of the old address is out.
    const again = await join(app, token, 'Gia');
    assert.equal(await roleOf(app, again.cookie, alpha.id), 'viewer');
    await change(app, ada.cookie, box.id, { reset: ['viewer'] });
    assert.equal(await roleOf(app, again.cookie, alpha.id), 401);
    assert.deepEqual(await app.catalog.listGuests(box.id), []);
  } finally {
    await app.close();
  }
});

test('a signed-in person who opened the link is listed among the guests and can be removed', async () => {
  const app = await makeApp();
  try {
    const { ada, box, alpha, token } = await setUp(app);
    const dan = await app.person('Dan');
    assert.equal((await app.fetch(`/s/${token}`, { cookie: dan.cookie })).headers.get('location'), `/f/${box.id}`);
    assert.equal(await roleOf(app, dan.cookie, alpha.id), 'viewer');
    const view = expect(await call(app, `folder.share?id=${box.id}`, ada.cookie), 200) as unknown as ViewWithGuests;
    assert.deepEqual(view.guests.map((g) => [g.name, g.role]), [['Dan', 'viewer']]);
    // Someone who only has a role on it does not see who came in.
    assert.deepEqual((expect(await call(app, `folder.share?id=${box.id}`, dan.cookie), 200) as unknown as ViewWithGuests).guests, []);
    await change(app, ada.cookie, box.id, { guests: { [view.guests[0]!.id]: null } });
    assert.equal(await roleOf(app, dan.cookie, alpha.id), 404);
    assert.deepEqual(await app.catalog.listFolderGuests(box.id), []);
  } finally {
    await app.close();
  }
});

test("the link's role is capped at OA_LINK_MAX_ROLE, and a link over it lets nobody in", async () => {
  const app = await makeApp({ env: { OA_LINK_MAX_ROLE: 'commenter' } });
  try {
    const ada = await app.person('Ada');
    const box = await create(app, ada.cookie, 'Box');
    const board = await app.artifact(ada.user);
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    await change(app, ada.cookie, box.id, { access: 'link' });
    // An editor link made while the site allowed it.
    const { link, token } = await app.catalog.createFolderLink(box.id, 'editor');
    assert.equal((await app.fetch(`/s/${token}`)).status, 404, 'over the maximum: it does not work');
    const { guest, secret } = await app.catalog.joinFolderLinkGuest(link.id, 'Old');
    const cookie = `${folderGuestCookie(app.config, box.id).name}=${secret}`;
    assert.equal(await roleOf(app, cookie, board.id), 'commenter');
    assert.equal((await app.ctx.access.role(board.id, { kind: 'guest', id: guest.id }))?.role, 'commenter');
  } finally {
    await app.close();
  }
});

test('OA_GUESTS=false: no name form, and a guest who joined before gets nothing', async () => {
  const app = await makeApp({ env: { OA_GUESTS: 'false' } });
  try {
    const { ada, box, alpha, token } = await setUp(app);
    // The Share view says the links need a signed-in person, so the dialog words them that way.
    assert.equal((expect(await call(app, `folder.share?id=${box.id}`, ada.cookie), 200) as { signIn?: unknown }).signIn, true);
    const anonymous = await app.fetch(`/s/${token}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('location'), `${SIGN_IN_PATH}?${new URLSearchParams({ return_to: `/s/${token}` })}`);
    assert.deepEqual(await app.catalog.listGuests(box.id), []);
    const link = (await app.catalog.listFolderLinks(box.id)).find((l) => l.role === 'viewer')!;
    const { guest, secret } = await app.catalog.joinFolderLinkGuest(link.id, 'Before');
    const cookie = `${folderGuestCookie(app.config, box.id).name}=${secret}`;
    assert.equal(await roleOf(app, cookie, alpha.id), 401);
    assert.equal((await app.fetch(`/f/${box.id}`, { cookie })).status, 303);
    assert.equal(await app.ctx.access.role(alpha.id, { kind: 'guest', id: guest.id }), null);
  } finally {
    await app.close();
  }
});

test(`at most ${MAX_FOLDER_GUEST_COOKIES} folder guest cookies are read; with an artifact's guest cookie too, the link that gives more wins`, async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user);
    const cookies: string[] = [];
    let last = '';
    for (let i = 0; i <= MAX_FOLDER_GUEST_COOKIES; i++) {
      const folder = await create(app, ada.cookie, `F${i}`);
      const view = await change(app, ada.cookie, folder.id, { access: 'link', links: { viewer: true } });
      const { cookie } = await join(app, tokenOf(view.links.viewer?.url), 'Gus');
      cookies.push(cookie);
      last = folder.id;
    }
    // The board is in the last folder only: its cookie is past the cap.
    await move(app, ada.cookie, board.id, last);
    assert.equal(await roleOf(app, cookies.join('; '), board.id), 401);
    assert.equal(await roleOf(app, cookies[cookies.length - 1]!, board.id), 'viewer');

    // The board's own commenter link beside the folder's viewer one: commenter wins, whichever cookie comes first.
    await app.catalog.setGeneralAccess(board.id, 'link');
    const own = await app.catalog.createLink(board.id, 'commenter');
    const { secret } = await app.catalog.joinGuest(own.link.id, 'Gus');
    const artifactCookie = `oa_guest_${board.id.replace('_', '-')}=${secret}`;
    assert.equal(await roleOf(app, `${cookies[cookies.length - 1]}; ${artifactCookie}`, board.id), 'commenter');
    assert.equal(await roleOf(app, `${artifactCookie}; ${cookies[cookies.length - 1]}`, board.id), 'commenter');
  } finally {
    await app.close();
  }
});

test("a folder guest's event stream hears what is in the folder, and that it is gone when the link goes off", async () => {
  const app = await makeApp();
  try {
    const { ada, box, alpha, token } = await setUp(app);
    const { cookie } = await join(app, token, 'Gus');
    const abort = new AbortController();
    const stream = await app.fetch('/api/open-artifacts.events', { cookie, signal: abort.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    const until = async (needle: string): Promise<void> => {
      const end = Date.now() + 2000;
      while (!text.includes(needle)) {
        if (Date.now() > end) throw new Error(`no ${needle} in ${JSON.stringify(text)}`);
        pending ??= reader.read();
        const step = await Promise.race([pending, new Promise<null>((done) => setTimeout(() => done(null), 100))]);
        if (!step) continue;
        pending = null;
        if (!step.done) text += decoder.decode(step.value, { stream: true });
      }
    };
    await until(': hello');
    expect(await call(app, 'artifacts.update', ada.cookie, { id: alpha.id, title: 'Alpha 2' }), 200);
    await until(`"id":"${alpha.id}"`);
    await change(app, ada.cookie, box.id, { links: { viewer: false } });
    await until(`{"type":"artifacts/changed","id":"${alpha.id}","removed":true}`);
    abort.abort();
    await reader.cancel().catch(() => undefined);
  } finally {
    await app.close();
  }
});
