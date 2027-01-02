/**
 * A library folder's pages (Node's SQLite here, D1 when the Cloudflare suite runs this file): the reading view
 * `/f/<id>/<artifact id>` (the Shell booted as `/a/<id>` boots it, with the rail the server writes), `/f/<id>` with
 * and without a home page and with `?list`, what each kind of visitor gets, the tree, the redirects, the headers, and
 * the home page and description that `folders.update` sets.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FolderView, HomeBoot, ShellBoot } from '@openartifactsai/protocol';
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

async function file(app: TestApp, cookie: string, id: string, to: string): Promise<void> {
  expect(await call(app, 'folders.move', cookie, { kind: 'artifact', id, to }), 200);
}

/** The rail of a page: what the wide `<nav>` holds. */
function railOf(html: string): string {
  const match = /<nav class="oa-f-rail"[\s\S]*?<\/nav>/.exec(html);
  assert.ok(match, 'the page has the rail');
  return match[0];
}

/** A small tree of Ada's: Box (Alpha, a trashed one) with Inner (Beta) in it, and Bob's own artifact elsewhere. */
async function setUp(app: TestApp) {
  const ada = await app.person('Ada');
  const bob = await app.person('Bob');
  const box = await create(app, ada.cookie, 'Box');
  const inner = await create(app, ada.cookie, 'Inner', box.id);
  const alpha = await app.artifact(ada.user, { title: 'Alpha' });
  const beta = await app.artifact(ada.user, { title: 'Beta', type: 'docs' });
  const gone = await app.artifact(ada.user, { title: 'Gone' });
  const elsewhere = await app.artifact(bob.user, { title: 'Elsewhere' });
  await file(app, ada.cookie, alpha.id, box.id);
  await file(app, ada.cookie, beta.id, inner.id);
  await file(app, ada.cookie, gone.id, box.id);
  await app.catalog.trashArtifact(gone.id);
  return { ada, bob, box, inner, alpha, beta, gone, elsewhere };
}

test('the reading view: the Shell booted as /a/<id> boots it, the rail with the tree, the same headers, nothing for a link preview', async () => {
  const app = await makeApp();
  try {
    const { ada, box, inner, alpha, beta } = await setUp(app);
    const page = await app.fetch(`/f/${box.id}/${alpha.id}`, { cookie: ada.cookie });
    assert.equal(page.status, 200);
    const html = await page.text();
    const boot = bootOf(html) as ShellBoot;
    const own = bootOf(await (await app.fetch(`/a/${alpha.id}`, { cookie: ada.cookie })).text()) as ShellBoot;
    assert.equal(boot.id, alpha.id);
    assert.equal(boot.cloud?.role, 'owner');
    // The same boot as the artifact's own address, but signing in comes back to this page.
    assert.equal(boot.cloud?.signInUrl, `${app.config.appOrigin}${SIGN_IN_PATH}?${new URLSearchParams({ return_to: `/f/${box.id}/${alpha.id}` })}`);
    const strip = (b: ShellBoot) => ({ ...b, page: '', pageUrl: '', cloud: { ...b.cloud, signInUrl: '' } });
    assert.deepEqual(strip(boot), strip(own));

    const rail = railOf(html);
    assert.match(rail, new RegExp(`<a href="/f/${box.id}">Box</a>`));
    assert.match(rail, new RegExp(`href="/f/${box.id}\\?list"`));
    assert.match(rail, /All contents/);
    assert.match(rail, /<a class="oa-f-home" href="\/">/, 'a signed-in person has the way home');
    assert.match(rail, new RegExp(`href="/f/${box.id}/${alpha.id}" aria-current="page"`));
    assert.match(rail, new RegExp(`<details class="oa-f-folder"><summary>[\\s\\S]*?Inner</span></summary>[\\s\\S]*?href="/f/${box.id}/${beta.id}"`), 'Inner is closed, Beta in it');
    assert.doesNotMatch(rail, /Gone/, 'not what is in the trash');
    assert.ok(rail.indexOf('Inner') < rail.indexOf('Alpha'), 'folders before artifacts');
    // The narrow bar and its drawer (a popover: no script).
    assert.match(html, /<header class="oa-f-bar">/);
    assert.match(html, /<div class="oa-f-drawer" id="oa-f-drawer" popover/);
    assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /<script/);

    // Beta open: the way to it is open.
    const deeper = railOf(await (await app.fetch(`/f/${box.id}/${beta.id}`, { cookie: ada.cookie })).text());
    assert.match(deeper, /<details class="oa-f-folder" open>/);
    assert.equal(inner.parentId, box.id);

    // A link preview learns nothing: the generic title, no Open Graph.
    assert.match(html, /<title>Folder<\/title>/);
    assert.doesNotMatch(html, /og:/);
    // (The boot is the Shell's, as at /a/<id>; nothing else before the body names them.)
    assert.doesNotMatch(html.slice(0, html.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, ''), /Box|Alpha/);

    // The headers of /a/<id>, and a CSP with the artifact's content origin.
    const a = await app.fetch(`/a/${alpha.id}`, { cookie: ada.cookie });
    for (const name of ['cache-control', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy']) {
      assert.equal(page.headers.get(name), a.headers.get(name), name);
    }
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'none'/);
    const frameSrc = (value: string) => /frame-src [^;]+/.exec(value)?.[0];
    assert.equal(frameSrc(csp), frameSrc(a.headers.get('content-security-policy') ?? ''));

    // In Chinese.
    const zh = await (await app.fetch(`/f/${box.id}/${alpha.id}`, { cookie: ada.cookie, headers: { 'accept-language': 'zh-CN' } })).text();
    assert.match(railOf(zh), /全部内容/);
    assert.match(zh, /<title>文件夹<\/title>/);
  } finally {
    await app.close();
  }
});

test('allowing a portal to frame one artifact never exposes a folder or its reading view', async (t) => {
  const app = await makeApp({ env: { OA_FRAME_ANCESTORS: 'https://portal.example.com' } });
  t.after(() => app.close());
  const { ada, box, alpha } = await setUp(app);
  // Asked for as an embed too: only an artifact's own Shell (`/a/<id>`) is ever shown inside another's page.
  for (const path of [`/f/${box.id}`, `/f/${box.id}/${alpha.id}`, `/f/${box.id}/${alpha.id}?open_artifacts_embed=1`]) {
    const res = await app.fetch(path, { cookie: ada.cookie });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.ok(!(await res.text()).includes('portal.example.com'), 'a page no portal may frame does not name them');
  }
});

test('an artifact not in the subtree, in the trash, or not one at all goes back to the folder', async () => {
  const app = await makeApp();
  try {
    const { ada, box, inner, beta, gone, elsewhere } = await setUp(app);
    for (const item of [elsewhere.id, gone.id, 'not-an-id', 'art_0000000000nothere0000']) {
      const response = await app.fetch(`/f/${box.id}/${item}`, { cookie: ada.cookie });
      assert.equal(response.status, 302, item);
      assert.equal(response.headers.get('location'), `/f/${box.id}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    // Inner's page holds Beta; Box's page holds it too (the subtree); Inner's does not hold what is above it.
    assert.equal((await app.fetch(`/f/${inner.id}/${beta.id}`, { cookie: ada.cookie })).status, 200);
    const alpha = (await app.catalog.folderSubtreeContents(box.id)).find((row) => row.title === 'Alpha')!;
    assert.equal((await app.fetch(`/f/${inner.id}/${alpha.id}`, { cookie: ada.cookie })).headers.get('location'), `/f/${inner.id}`);
  } finally {
    await app.close();
  }
});

test('who gets what: no role and no folder answer the same, someone not signed in signs in first, a member reads it', async () => {
  const app = await makeApp();
  try {
    const { ada, bob, box, alpha } = await setUp(app);
    for (const path of [`/f/${box.id}`, `/f/${box.id}/${alpha.id}`]) {
      const anonymous = await app.fetch(path);
      assert.equal(anonymous.status, 303, path);
      assert.equal(anonymous.headers.get('location'), `${SIGN_IN_PATH}?${new URLSearchParams({ return_to: path })}`);
      const stranger = await app.fetch(path, { cookie: bob.cookie });
      assert.equal(stranger.status, 403, path);
      const text = await stranger.text();
      assert.match(text, /This folder is not shared with you/);
      assert.doesNotMatch(text, /Box|Alpha/);
    }
    const nowhere = await app.fetch(`/f/fld_0000000000nothere0000/${alpha.id}`, { cookie: bob.cookie });
    assert.equal(nowhere.status, 403);

    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);
    const read = await app.fetch(`/f/${box.id}/${alpha.id}`, { cookie: bob.cookie });
    assert.equal(read.status, 200);
    assert.equal((bootOf(await read.text()) as ShellBoot).cloud?.role, 'viewer');
  } finally {
    await app.close();
  }
});

test('/f/<id>: the library page without a home, the home page with one, and ?list the library page again', async () => {
  const app = await makeApp();
  try {
    const { ada, box, alpha } = await setUp(app);
    const library = async (path: string): Promise<HomeBoot> => {
      const response = await app.fetch(path, { cookie: ada.cookie });
      assert.equal(response.status, 200, path);
      return bootOf(await response.text(), '__OPEN_ARTIFACTS_HOME__') as HomeBoot;
    };
    assert.deepEqual((await library(`/f/${box.id}`)).folderPage, { id: box.id });

    const updated = expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home: alpha.id, description: '  What the team made.\r\nRead it first.  ' }), 200).folder as FolderView;
    assert.equal(updated.home, alpha.id);
    assert.equal(updated.description, 'What the team made.\nRead it first.');
    const listed = ((await call(app, 'folders', ada.cookie)).body.folders as FolderView[]).find((f) => f.id === box.id);
    assert.deepEqual([listed?.home, listed?.description], [alpha.id, 'What the team made.\nRead it first.']);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'folder.update' })).length, 1);

    const home = await app.fetch(`/f/${box.id}`, { cookie: ada.cookie });
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.equal((bootOf(html) as ShellBoot).id, alpha.id);
    assert.match(railOf(html), /<p class="oa-f-desc">What the team made.\nRead it first.<\/p>/);
    assert.match(railOf(html), new RegExp(`href="/f/${box.id}/${alpha.id}" aria-current="page"`));
    assert.deepEqual((await library(`/f/${box.id}?list`)).folderPage, { id: box.id });

    // Cleared, and the description too.
    const cleared = expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home: null, description: '' }), 200).folder as FolderView;
    assert.equal(cleared.home, null);
    assert.equal(cleared.description, undefined);
  } finally {
    await app.close();
  }
});

test('folders.update: a home that is not directly in the folder, or not openable, and a bad description are refused; only the owner sets them', async () => {
  const app = await makeApp();
  try {
    const { ada, bob, box, inner, beta, gone, elsewhere } = await setUp(app);
    for (const home of [beta.id, gone.id, elsewhere.id, 'art_0000000000nothere0000', 42]) {
      expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home }), 400, 'folder_home_invalid');
    }
    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, description: 'x'.repeat(2001) }), 400, 'folder_description_invalid');
    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, description: 'bell \u0007' }), 400, 'folder_description_invalid');
    expect(await call(app, 'folders.update', ada.cookie, { id: inner.id, home: beta.id }), 200);
    // An editor of the folder may not set them; nothing changed.
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, members: { [`user:${bob.user.id}`]: 'editor' } }), 200);
    expect(await call(app, 'folders.update', bob.cookie, { id: inner.id, home: null }), 403, 'not_granted');
    assert.equal((await app.catalog.getFolder(inner.id))?.homeArtifact, beta.id);
  } finally {
    await app.close();
  }
});

test('the home page goes back to none when its artifact moves out, goes to the trash, or is deleted', async () => {
  const app = await makeApp();
  try {
    const { ada, box, inner, alpha } = await setUp(app);
    const home = async (id = box.id) => (await app.catalog.getFolder(id))?.homeArtifact ?? null;
    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home: alpha.id }), 200);
    await file(app, ada.cookie, alpha.id, inner.id);
    assert.equal(await home(), null, 'moved out');
    await file(app, ada.cookie, alpha.id, box.id);
    assert.equal(await home(), null, 'and not back by moving in again');

    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, home: alpha.id }), 200);
    expect(await call(app, 'artifacts.delete', ada.cookie, { id: alpha.id }), 200);
    assert.equal(await home(), null, 'to the trash');
    // The page then answers as one without a home.
    const page = await app.fetch(`/f/${box.id}`, { cookie: ada.cookie });
    assert.ok(bootOf(await page.text(), '__OPEN_ARTIFACTS_HOME__'));

    const other = await app.artifact(ada.user, { title: 'Other' });
    await file(app, ada.cookie, other.id, inner.id);
    expect(await call(app, 'folders.update', ada.cookie, { id: inner.id, home: other.id }), 200);
    await app.catalog.deleteArtifact(other.id);
    assert.equal(await home(inner.id), null, 'deleted');
  } finally {
    await app.close();
  }
});

test('a plugin that takes an artifact away leaves it out of the tree, and its page goes back to the folder', async () => {
  const app = await makeApp({
    plugins: [{ plugin: { id: 'hide', apiVersion: 1, authz: { role: ({ principal, artifact, role }: { principal: { name?: string }; artifact: { title: string }; role: string | null }) => (principal.name === 'Bob' && artifact.title === 'Alpha' ? null : role) } } }],
  });
  try {
    const { ada, bob, box, alpha, beta } = await setUp(app);
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);
    const page = await app.fetch(`/f/${box.id}/${beta.id}`, { cookie: bob.cookie });
    assert.equal(page.status, 200);
    assert.doesNotMatch(railOf(await page.text()), /Alpha/);
    assert.equal((await app.fetch(`/f/${box.id}/${alpha.id}`, { cookie: bob.cookie })).headers.get('location'), `/f/${box.id}`);
  } finally {
    await app.close();
  }
});
