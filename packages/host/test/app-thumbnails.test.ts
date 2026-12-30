/**
 * The pictures that pages name for their cards, in the site's library (`core/thumbnails.ts`): the list has their
 * addresses once the pages were looked at, an open library is told, and only who may open a page gets its picture. Run
 * against the Worker too (`packages/host-cloudflare/test/site.test.ts`).
 */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ArtifactView } from '@openartifactsai/protocol';
import { FakePictures, makeApp, type TestApp } from './app-fixture.ts';

/** As `PAGES_PER_LOOK`: said again here, for this file runs on the Worker's fixture too. */
const PAGES_PER_LOOK = 48;

async function site(t: TestContext, pictures = new FakePictures()): Promise<{ app: TestApp; pictures: FakePictures }> {
  const app = await makeApp({ pictures });
  t.after(() => app.close());
  return { app, pictures };
}

async function list(app: TestApp, cookie: string, query = ''): Promise<ArtifactView[]> {
  const response = await app.fetch(`/api/open-artifacts.artifacts${query}`, { cookie });
  assert.equal(response.status, 200);
  return ((await response.json()) as { artifacts: ArtifactView[] }).artifacts;
}

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 3000; !(await check()); await new Promise((done) => setTimeout(done, 10))) if (Date.now() > end) assert.fail(`timed out: ${what}`);
}

/** Every page was looked at as it is now. */
const looked = (app: TestApp, ...ids: string[]): Promise<void> =>
  until('the pages were looked at', async () => (await Promise.all(ids.map((id) => app.catalog.getArtifact(id)))).every((row) => row?.thumbnailChange === row?.change));

/** The list as it is after the look that listing brings about. */
async function listed(app: TestApp, cookie: string, ...ids: string[]): Promise<Map<string, ArtifactView>> {
  await list(app, cookie);
  await looked(app, ...ids);
  return new Map((await list(app, cookie)).map((view) => [view.id, view]));
}

const page = (app: TestApp, owner: Parameters<TestApp['artifact']>[0], title: string) => app.artifact(owner, { type: 'page', title });

test("a page's own picture is in the list, light and dark; a page that names none, and any other type, has none", async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const [both, one, none] = [await page(app, ada.user, 'Morning brief'), await page(app, ada.user, 'River levels'), await page(app, ada.user, 'Reading notes')];
  const board = await app.artifact(ada.user);
  pictures.files.set(both.id, { light: 'sun', dark: 'moon' });
  pictures.files.set(one.id, { light: 'river' });
  pictures.files.set(board.id, { light: 'board' });

  const views = await listed(app, ada.cookie, both.id, one.id, none.id);
  assert.deepEqual([views.get(none.id)!.thumbnail, views.get(board.id)!.thumbnail], [null, null]);
  assert.deepEqual([views.get(both.id)!.thumbnailDark, views.get(one.id)!.thumbnailDark], [true, undefined]);
  assert.ok(!pictures.looked.includes(board.id), 'a board was asked for a picture');

  const get = async (path: string) => {
    const response = await app.fetch(path, { cookie: ada.cookie });
    assert.equal(response.status, 200, path);
    return [await response.text(), response.headers.get('content-type'), response.headers.get('cache-control')];
  };
  const kept = 'private, max-age=31536000, immutable';
  assert.deepEqual(await get(views.get(both.id)!.thumbnail!), ['sun', 'image/png', kept]);
  assert.deepEqual(await get(`${views.get(both.id)!.thumbnail}&scheme=dark`), ['moon', 'image/png', kept]);
  assert.deepEqual(await get(`${views.get(one.id)!.thumbnail}&scheme=dark`), ['river', 'image/png', kept]);
  // The artifact alone says the same (the Shell's Settings).
  const detail = (await (await app.fetch(`/api/open-artifacts.artifact?id=${both.id}`, { cookie: ada.cookie })).json()) as { artifact?: ArtifactView } & ArtifactView;
  assert.equal((detail.artifact ?? detail).thumbnail, views.get(both.id)!.thumbnail);
});

test('a page written again at the same address has a new picture at a new address; one that names none any more has none', async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const { id } = await page(app, ada.user, 'Morning brief');
  pictures.files.set(id, { light: 'tuesday' });
  const first = (await listed(app, ada.cookie, id)).get(id)!.thumbnail!;

  pictures.files.set(id, { light: 'wednesday' });
  await app.catalog.touchArtifact(id);
  const second = (await listed(app, ada.cookie, id)).get(id)!.thumbnail!;
  assert.notEqual(second, first);
  // A library that was not told yet: the new picture, but not to be kept under the old address.
  const old = await app.fetch(first, { cookie: ada.cookie });
  assert.deepEqual([await old.text(), old.headers.get('cache-control')], ['wednesday', 'no-store']);

  pictures.files.delete(id);
  await app.catalog.touchArtifact(id);
  assert.equal((await listed(app, ada.cookie, id)).get(id)!.thumbnail, null);
  assert.equal((await app.fetch(second, { cookie: ada.cookie })).status, 404);
});

test('a list that nothing changed since looks at no page again, and a look changes nothing of the artifact', async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const { id } = await page(app, ada.user, 'Morning brief');
  pictures.files.set(id, { light: 'sun' });
  const before = await app.catalog.getArtifact(id);
  await listed(app, ada.cookie, id);
  for (let i = 0; i < 3; i++) await list(app, ada.cookie);
  assert.deepEqual(pictures.looked, [id]);
  const { thumbnail, thumbnailChange, ...after } = (await app.catalog.getArtifact(id))!;
  assert.deepEqual([after, thumbnail, thumbnailChange], [before, 'sun', before!.change]);
  // Its computers would sync for this event, and the plugins hear of an edit.
  assert.deepEqual([app.heard['artifact-changed'], app.heard['artifact-touched']], [[], []]);
  assert.deepEqual(app.heard['thumbnails-changed'], [{ ids: [id] }]);
});

test('an open library is told to read again when a picture is not what it showed, and only who has the page in it', async (t) => {
  const { app, pictures } = await site(t);
  const [ada, bob] = [await app.person('Ada'), await app.person('Bob')];
  const { id } = await page(app, ada.user, 'Morning brief');
  const plain = await page(app, ada.user, 'Reading notes');
  pictures.files.set(id, { light: 'sun' });
  const hears = async (cookie: string) => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const response = await app.fetch('/api/open-artifacts.events', { cookie, signal: abort.signal });
    let text = '';
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) text += decoder.decode(chunk, { stream: true });
    })().catch(() => undefined);
    await until('the stream is open', () => text.includes(': hello'));
    return () => [...text.matchAll(/^data: (.*)$/gm)].map(([, data]) => JSON.parse(data!) as { type: string; id?: string });
  };
  const [adas, bobs] = [await hears(ada.cookie), await hears(bob.cookie)];
  await listed(app, ada.cookie, id, plain.id);
  await until('Ada is told', () => adas().length > 0);
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(adas(), [{ type: 'artifacts/changed', id }], 'once, and not of the page that names no picture');
  assert.deepEqual(bobs(), []);
});

test('only who may open the page gets its picture', async (t) => {
  const { app, pictures } = await site(t);
  const [ada, bob, eve] = [await app.person('Ada'), await app.person('Bob'), await app.person('Eve')];
  const { id } = await page(app, ada.user, 'Morning brief');
  pictures.files.set(id, { light: 'sun' });
  await app.catalog.upsertGrant({ artifactId: id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ada.user.id });
  const address = (await listed(app, ada.cookie, id)).get(id)!.thumbnail!;
  assert.equal((await list(app, bob.cookie))[0]!.thumbnail, address);
  assert.equal(await (await app.fetch(address, { cookie: bob.cookie })).text(), 'sun');
  for (const cookie of [eve.cookie, undefined]) {
    const refused = await app.fetch(address, cookie ? { cookie } : {});
    const missing = await app.fetch(address.replace(id, 'art_00000000000000000000'), cookie ? { cookie } : {});
    assert.ok(refused.status === 404 || refused.status === 401, String(refused.status));
    assert.deepEqual([refused.status, await refused.text()], [missing.status, await missing.text()], 'told apart from a page that does not exist');
  }
  await app.catalog.trashArtifact(id);
  assert.equal((await list(app, ada.cookie, '?trashed=1'))[0]!.thumbnail, null);
});

test('a page that cannot be read is looked at again with the next list, and keeps no other from its picture', async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const [away, fine] = [await page(app, ada.user, 'Away'), await page(app, ada.user, 'Fine')];
  for (const { id } of [away, fine]) pictures.files.set(id, { light: 'sun' });
  pictures.broken.add(away.id);
  let views = await listed(app, ada.cookie, fine.id);
  assert.deepEqual([views.get(away.id)!.thumbnail, typeof views.get(fine.id)!.thumbnail], [null, 'string']);
  assert.ok(app.logs.some((line) => line.includes(away.id)), app.logs.join('\n'));
  pictures.broken.clear();
  views = await listed(app, ada.cookie, away.id);
  assert.equal(typeof views.get(away.id)!.thumbnail, 'string');
});

test('a long library is looked at in parts, each page once', async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const ids: string[] = [];
  for (let i = 0; i < PAGES_PER_LOOK + 5; i++) ids.push((await page(app, ada.user, `Page ${i}`)).id);
  // Two lists at once, as the page and a reload ask for it.
  await Promise.all([list(app, ada.cookie), list(app, ada.cookie)]);
  await looked(app, ...pictures.looked);
  while (pictures.looked.length < ids.length) await list(app, ada.cookie), await looked(app, ...pictures.looked);
  await looked(app, ...ids);
  await list(app, ada.cookie);
  assert.deepEqual([...pictures.looked].sort(), [...ids].sort());
});

test('a list that was read before other pages were looked at has the next ones looked at, not the same again', async (t) => {
  const { app, pictures } = await site(t);
  const ada = await app.person('Ada');
  const ids: string[] = [];
  for (let i = 0; i < PAGES_PER_LOOK + 5; i++) ids.push((await page(app, ada.user, `Page ${i}`)).id);
  // One list has read the catalog and is held there, while another answers and its pages are looked at.
  const read = app.catalog.listArtifactsWithAccess.bind(app.catalog);
  let goOn!: () => void;
  const others = new Promise<void>((resolve) => (goOn = resolve));
  let hasRead = false;
  const reads = t.mock.method(app.catalog, 'listArtifactsWithAccess', async (...args: Parameters<typeof read>) => {
    const rows = await read(...args);
    hasRead = true;
    await others;
    return rows;
  });
  const held = list(app, ada.cookie);
  await until('the held list has read the catalog', () => hasRead);
  reads.mock.restore();
  await list(app, ada.cookie);
  await until('the first pages were looked at', () => pictures.looked.length === PAGES_PER_LOOK);
  await looked(app, ...pictures.looked);

  goOn();
  await held;
  await until('the rest was looked at', () => pictures.looked.length >= ids.length);
  assert.deepEqual([...pictures.looked].sort(), [...ids].sort());
  await looked(app, ...ids);
});

test('a site without pages shows no pictures', async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const { id } = await page(app, ada.user, 'From another time');
  assert.equal((await list(app, ada.cookie))[0]!.thumbnail, null);
  assert.equal((await app.fetch(`/api/open-artifacts.artifacts.thumbnail?id=${id}`, { cookie: ada.cookie })).status, 404);
  assert.equal((await app.catalog.getArtifact(id))!.thumbnailChange, undefined);
});
