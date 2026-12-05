/**
 * The collection page, `/c/<id>` and `/c/<id>/<artifact id>`: who sees it (exactly what `GET site.collection` says),
 * the rail (order, sections, the open item, the manager's link home, the narrow screen's bar and drawer), the open item
 * booted as `/a/<id>` boots it, the answers for what you cannot see (sign-in, the same "No access" page, the 302 back to
 * the collection), the empty state, the headers (CSP, framing, no cookie), link previews and `OA_COLLECTIONS=false`.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { ShareView, ShellBoot, SiteCollection } from '@openartifactsai/protocol';
import { collectionGuestCookie } from '../src/core/auth/session.ts';
import type { ArtifactRow, HostConfig, UserRecord } from '../src/core/types.ts';
import { contentOriginOf } from '../src/core/page-token.ts';
import { bootOf, cookiesSet, makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

const api = (name: string): string => `/api/open-artifacts.${name}`;
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

let app: TestApp;
let ada: Person, bea: Person, eve: Person, root: Person;
let one: ArtifactRow, two: ArtifactRow, three: ArtifactRow, four: ArtifactRow;
let col: SiteCollection;

/**
 * Ada's collection "Course <b>notes</b>" with sections Intro and Labs and four items in this order: two (Labs), one,
 * three (Intro), four; shown as one, four, then Intro: three, then Labs: two.
 */
async function setUp(options: FakeOptions = {}, extra: Record<string, unknown> = {}): Promise<void> {
  app = await makeApp(options);
  ada = await app.person('Ada');
  bea = await app.person('Bea');
  eve = await app.person('Eve');
  root = await app.person('Root', 'root@example.com', { siteRole: 'admin' });
  one = await app.artifact(ada.user, { title: 'One' });
  two = await app.artifact(ada.user, { title: 'Two', type: 'docs' });
  three = await app.artifact(ada.user, { title: 'Three', type: 'design' });
  four = await app.artifact(ada.user, { title: 'Four' });
  const response = await app.fetch(api('site.collections.create'), {
    cookie: ada.cookie,
    body: {
      title: 'Course <b>notes</b>',
      description: 'Week one.\nWeek two.',
      sections: ['Intro', 'Labs'],
      items: [{ artifact: two.id, section: 'Labs' }, { artifact: one.id }, { artifact: three.id, section: 'Intro' }, { artifact: four.id }],
      ...extra,
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  col = ((await response.json()) as { collection: SiteCollection }).collection;
}

afterEach(() => app.close());

/** The page as `cookie` gets it: status, headers and HTML. */
async function page(path: string, cookie?: string): Promise<{ response: Response; html: string }> {
  const response = await app.fetch(path, { ...(cookie ? { cookie } : {}), headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
  return { response, html: await response.text() };
}

/** The artifact ids the wide rail links to, in order, and which one is current. */
function railOf(html: string): { links: string[]; current: string[]; sections: string[] } {
  const rail = /<nav class="oa-c-rail"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  const links = [...rail.matchAll(/<a class="oa-c-item" href="\/c\/col_[a-z0-9]+\/(art_[a-z0-9]+)"/g)].map((m) => m[1]!);
  const current = [...rail.matchAll(/href="\/c\/col_[a-z0-9]+\/(art_[a-z0-9]+)" aria-current="page"/g)].map((m) => m[1]!);
  const sections = [...rail.matchAll(/<p class="oa-c-section">([^<]*)<\/p>/g)].map((m) => m[1]!);
  return { links, current, sections };
}

function assertSignIn(response: Response, path: string): void {
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get('location') ?? '', 'http://x');
  assert.equal(location.pathname, '/auth/sign-in');
  assert.equal(location.searchParams.get('return_to'), path);
}

/** The collection's link tokens, after its owner gives it `access`. */
async function collectionLinks(access: 'link' | 'public' = 'link'): Promise<Record<'viewer' | 'commenter' | 'editor', string>> {
  assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, access } })).status, 200);
  const view = (await (await app.fetch(`${api('site.collection.share')}?id=${col.id}`, { cookie: ada.cookie })).json()) as ShareView;
  const out = {} as Record<'viewer' | 'commenter' | 'editor', string>;
  for (const role of ['viewer', 'commenter', 'editor'] as const) out[role] = view.links[role]!.url!.split('/s/')[1]!;
  return out;
}

describe('the collection page', () => {
  it('shows the owner the rail in order with sections, the first item open as /a/<id> boots it, and a link home', async () => {
    await setUp();
    const { response, html } = await page(`/c/${col.id}`, ada.cookie);
    assert.equal(response.status, 200);
    const rail = railOf(html);
    assert.deepEqual(rail.links, [one.id, four.id, three.id, two.id]);
    assert.deepEqual(rail.sections, ['Intro', 'Labs']);
    assert.deepEqual(rail.current, [one.id]);
    assert.match(html, /<a class="oa-c-home" href="\/">/, 'the manager has a link home');
    assert.match(html, /<h1 class="oa-c-title">Course &lt;b&gt;notes&lt;\/b&gt;<\/h1>/, 'the title is text');
    assert.match(html, /<p class="oa-c-desc">Week one.\nWeek two.<\/p>/);
    assert.match(html, /<p class="oa-c-count">4 artifacts<\/p>/);
    const boot = bootOf(html) as ShellBoot;
    assert.equal(boot.id, one.id);
    assert.equal(boot.cloud?.role, 'owner');
    assert.equal(boot.url, `${app.config.appOrigin}/a/${one.id}`, 'the Shell still shares the artifact by its own address');
    assert.equal(new URL(boot.cloud!.signInUrl).searchParams.get('return_to'), `/c/${col.id}`);
    // The same boot /a/<id> gives (page addresses are minted per request).
    const direct = bootOf(await (await app.fetch(`/a/${one.id}`, { cookie: ada.cookie })).text()) as ShellBoot;
    assert.deepEqual({ ...boot, page: '', pageUrl: '', cloud: { ...boot.cloud, signInUrl: '' } }, { ...direct, page: '', pageUrl: '', cloud: { ...direct.cloud, signInUrl: '' } });
  });

  it('opens the item named, with the bar\'s position and previous / next in rail order', async () => {
    await setUp();
    const { response, html } = await page(`/c/${col.id}/${three.id}`, ada.cookie);
    assert.equal(response.status, 200);
    assert.equal((bootOf(html) as ShellBoot).id, three.id);
    assert.deepEqual(railOf(html).current, [three.id]);
    const bar = /<header class="oa-c-bar">[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
    assert.match(bar, /<span class="oa-c-pos"[^>]*>3 \/ 4<\/span>/);
    assert.match(bar, new RegExp(`href="/c/${col.id}/${four.id}" rel="prev"`));
    assert.match(bar, new RegExp(`href="/c/${col.id}/${two.id}" rel="next"`));
    assert.match(bar, /popovertarget="oa-c-drawer"/);
    // The drawer holds the same list, with the open item focused when it opens; the wide rail takes no focus.
    const drawer = /<div class="oa-c-drawer" id="oa-c-drawer" popover[\s\S]*$/.exec(html)?.[0] ?? '';
    assert.match(drawer, new RegExp(`href="/c/${col.id}/${three.id}" aria-current="page" autofocus`));
    assert.match(drawer, /popovertargetaction="hide"/);
    assert.equal((/<nav class="oa-c-rail"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '').includes('autofocus'), false);
    // The first has no previous, the last no next.
    const first = (await page(`/c/${col.id}/${one.id}`, ada.cookie)).html;
    assert.match(first, /<span class="oa-c-step" aria-disabled="true" role="link" aria-label="Previous">/);
    const last = (await page(`/c/${col.id}/${two.id}`, ada.cookie)).html;
    assert.match(last, /<span class="oa-c-step" aria-disabled="true" role="link" aria-label="Next">/);
  });

  it('sends an artifact id that is not a visible item back to the collection (302, no-store)', async () => {
    await setUp();
    const stranger = await app.artifact(ada.user, { title: 'Not in it' });
    for (const item of [stranger.id, 'art_000000000000', 'nonsense']) {
      const { response } = await page(`/c/${col.id}/${item}`, ada.cookie);
      assert.equal(response.status, 302, item);
      assert.equal(response.headers.get('location'), `/c/${col.id}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    // An item in the trash is not visible: not listed, and its address goes back.
    await app.catalog.trashArtifact(four.id);
    const { response, html } = await page(`/c/${col.id}/${four.id}`, ada.cookie);
    assert.equal(response.status, 302);
    assert.deepEqual(railOf((await page(`/c/${col.id}`, ada.cookie)).html).links, [one.id, three.id, two.id]);
    assert.equal(html, '');
  });

  it('carries the security headers of /a/<id>: CSP with the item\'s content origin, no framing, no cookie', async () => {
    await setUp();
    const { response, html } = await page(`/c/${col.id}/${two.id}`, ada.cookie);
    const csp = response.headers.get('content-security-policy') ?? '';
    const direct = await app.fetch(`/a/${two.id}`, { cookie: ada.cookie });
    assert.match(csp, new RegExp(`frame-src ${contentOriginOf(app.config, two.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self' 'sha256-[^']+'(;| )/, 'only the boot script, by its hash');
    assert.equal((html.match(/<script>/g) ?? []).length, 1, 'the rail adds no script');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    // /a/<id> keeps its own: never framed.
    assert.equal(direct.headers.get('x-frame-options'), 'DENY');
    assert.match(direct.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  });

  it('shows a site admin everything, with the link home', async () => {
    await setUp();
    const { response, html } = await page(`/c/${col.id}`, root.cookie);
    assert.equal(response.status, 200);
    assert.deepEqual(railOf(html).links, [one.id, four.id, three.id, two.id]);
    assert.match(html, /class="oa-c-home"/);
    assert.equal((bootOf(html) as ShellBoot).cloud?.role, 'owner');
  });

  it('shows a person with a grant on the collection their items as their role, no link home', async () => {
    await setUp();
    assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, members: { [`user:${bea.user.id}`]: 'commenter' } } })).status, 200);
    const { response, html } = await page(`/c/${col.id}/${two.id}`, bea.cookie);
    assert.equal(response.status, 200);
    assert.equal((bootOf(html) as ShellBoot).cloud?.role, 'commenter');
    assert.deepEqual(railOf(html).links, [one.id, four.id, three.id, two.id]);
    assert.doesNotMatch(html, /class="oa-c-home"/);
  });

  it('shows a signed-in person who opened the collection\'s link its items', async () => {
    await setUp();
    const { viewer } = await collectionLinks();
    assert.equal((await app.fetch(`/s/${viewer}`, { cookie: bea.cookie })).headers.get('location'), `/c/${col.id}`);
    const { response, html } = await page(`/c/${col.id}`, bea.cookie);
    assert.equal(response.status, 200);
    assert.equal((bootOf(html) as ShellBoot).cloud?.role, 'viewer');
  });

  it("shows a guest of the collection's link (OA_GUESTS on) its items, as that guest", async () => {
    await setUp();
    const { editor } = await collectionLinks();
    const joined = await app.fetch(`/s/${editor}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: FORM });
    const name = collectionGuestCookie(app.config, col.id).name;
    const cookie = `${name}=${cookiesSet(joined)[name]}`;
    const { response, html } = await page(`/c/${col.id}/${three.id}`, cookie);
    assert.equal(response.status, 200);
    const boot = bootOf(html) as ShellBoot;
    assert.equal(boot.cloud?.role, 'editor');
    assert.equal(boot.cloud?.user, null, 'a guest, not a person');
    assert.match(boot.page ?? '', /\.guest\.editor\//, 'the page token names the guest');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.doesNotMatch(html, /class="oa-c-home"/);
  });

  it('sends that guest to sign in with OA_GUESTS=false, and so anyone without a session', async () => {
    await setUp({ env: { OA_GUESTS: 'false' } });
    await collectionLinks();
    // A cookie from before the switch (a row made directly): it gives nothing.
    const [link] = await app.catalog.listLinks(col.id);
    const { secret } = await app.catalog.joinGuest(link!.id, 'Gus');
    const cookie = `${collectionGuestCookie(app.config, col.id).name}=${secret}`;
    assertSignIn((await page(`/c/${col.id}`, cookie)).response, `/c/${col.id}`);
    assertSignIn((await page(`/c/${col.id}/${three.id}`)).response, `/c/${col.id}/${three.id}`);
  });

  it('answers someone with nothing as /a/<id> does: the same "No access" page as for an unknown collection', async () => {
    await setUp();
    const mine = await page(`/c/${col.id}`, eve.cookie);
    const unknown = await page('/c/col_000000000000', eve.cookie);
    const item = await page(`/c/${col.id}/${one.id}`, eve.cookie);
    assert.equal(mine.response.status, 403);
    assert.equal(mine.html.replace(col.id, 'X'), unknown.html.replace('col_000000000000', 'X'));
    assert.equal(item.response.status, 403);
    for (const html of [mine.html, item.html]) {
      assert.doesNotMatch(html, /Course|One|oa-c-rail/);
      assert.match(html, /No access/);
    }
    assertSignIn((await page(`/c/${col.id}/${one.id}`)).response, `/c/${col.id}/${one.id}`);
    assertSignIn((await page('/c/col_000000000000')).response, '/c/col_000000000000');
    // Not a collection id at all.
    assertSignIn((await page('/c/nope')).response, '/');
  });

  it('answers as for an unknown collection when it is in the trash (but its owner still sees it)', async () => {
    await setUp();
    assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, members: { [`user:${bea.user.id}`]: 'viewer' } } })).status, 200);
    assert.equal((await page(`/c/${col.id}`, bea.cookie)).response.status, 200);
    assert.equal((await app.fetch(api('site.collections.trash'), { cookie: ada.cookie, body: { id: col.id } })).status, 200);
    const { response, html } = await page(`/c/${col.id}`, bea.cookie);
    assert.equal(response.status, 403);
    assert.doesNotMatch(html, /Course/);
    assert.equal((await page(`/c/${col.id}`, ada.cookie)).response.status, 200);
  });

  it('shows an empty collection as the rail and a sentence, no Shell', async () => {
    await setUp({}, { items: [], sections: [] });
    const { response, html } = await page(`/c/${col.id}`, ada.cookie);
    assert.equal(response.status, 200);
    assert.match(html, /<main class="oa-c-empty"><p>There is nothing in this collection you can open yet.<\/p><\/main>/);
    assert.match(html, /<p class="oa-c-count">0 artifacts<\/p>/);
    assert.doesNotMatch(html, /__OPEN_ARTIFACTS_BOOT__|<script/);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('set-cookie'), null);
    // In the page's language.
    const zh = await app.fetch(`/c/${col.id}`, { cookie: ada.cookie, headers: { 'accept-language': 'zh-CN,zh;q=0.9' } });
    assert.match(await zh.text(), /这个合集里还没有你能打开的 artifact。/);
  });

  it("follows a plugin's authz.role: it hides every item, so the manager sees it empty and anyone else nothing", async () => {
    await setUp({ plugins: [{ plugin: { id: 'policy', apiVersion: 1, authz: { cacheSeconds: 0, role: () => null } } }] });
    assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, members: { [`user:${bea.user.id}`]: 'editor' } } })).status, 200);
    const owner = await page(`/c/${col.id}`, ada.cookie);
    assert.equal(owner.response.status, 200);
    assert.deepEqual(railOf(owner.html).links, []);
    assert.match(owner.html, /oa-c-empty/);
    assert.equal((await page(`/c/${col.id}/${one.id}`, ada.cookie)).response.status, 302);
    assert.equal((await page(`/c/${col.id}`, bea.cookie)).response.status, 403);
  });

  it('answers as for an unknown collection with OA_COLLECTIONS=false', async () => {
    await setUp();
    (app.config as HostConfig).collections = false;
    const { response, html } = await page(`/c/${col.id}`, ada.cookie);
    assert.equal(response.status, 403);
    assert.doesNotMatch(html, /Course/);
    assertSignIn((await page(`/c/${col.id}`)).response, `/c/${col.id}`);
  });

  it('gives a link preview the title and description only when the collection is public on a site that allows it', async () => {
    await setUp();
    const shared = await page(`/c/${col.id}`, ada.cookie);
    assert.doesNotMatch(shared.html, /og:|name="description"/);
    assert.doesNotMatch(/<title>[^<]*<\/title>/.exec(shared.html)?.[0] ?? '', /Course/);
    await collectionLinks('public');
    const open = await page(`/c/${col.id}`);
    assert.equal(open.response.status, 200, 'anyone sees a public collection');
    assert.match(open.html, /<meta property="og:title" content="Course &lt;b&gt;notes&lt;\/b&gt;">/);
    assert.match(open.html, /<meta property="og:description" content="Week one.\nWeek two.">/);
    assert.match(open.html, /<title>Course &lt;b&gt;notes&lt;\/b&gt;<\/title>/);
    // The same collection on a site without public access: nobody anonymous sees it, its owner gets no preview tags.
    (app.config as HostConfig).publicAccess = false;
    app.ctx.access.invalidate();
    assertSignIn((await page(`/c/${col.id}`)).response, `/c/${col.id}`);
    assert.doesNotMatch((await page(`/c/${col.id}`, ada.cookie)).html, /og:/);
  });
});
