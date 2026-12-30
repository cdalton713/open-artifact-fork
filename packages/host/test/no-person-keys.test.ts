/**
 * A lasting rule of the project: no server keeps a person's API keys (AGENTS.md, "Security rules that stay"). A site has
 * none of the routes a person's own computer keeps keys through, for models, media or send targets, whoever asks; and a
 * key sent to any route it does have is kept nowhere and said by nothing. The routes are read from the router the Node
 * host mounts, so a new one is held to this too.
 *
 * What a person enters on a site stays in their browser (`packages/shell/src/lib/browser-models.ts`). The keys of a
 * site's plugins are its operator's own, given in the site's configuration.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { LINK_API_PREFIX, MEDIA_LIBRARY_ROUTES, SAMPLE_LIBRARY_ROUTES, SEND_LIBRARY_ROUTES } from '@openartifactsai/protocol';
import { appRouter, type AppCtx } from '../src/core/app/index.ts';
import { HostEvents } from '../src/core/events.ts';
import type { Router } from '../src/core/http.ts';
import { linkApiRoutes } from '../src/core/link/routes.ts';
import type { LinkServices } from '../src/core/link/services.ts';
import { connectedAppRoutes } from '../src/core/mcp/oauth.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

const KEY = 'sk-person-secret-key-7f3a9c21';

/** The daemon's routes that take, use or list a person's keys. */
const KEY_ROUTES = [...Object.values(SAMPLE_LIBRARY_ROUTES), ...Object.values(MEDIA_LIBRARY_ROUTES), ...Object.values(SEND_LIBRARY_ROUTES), 'config', 'config.set', 'config.get'];

/** What a send target is, for a service and for the person's own site. */
const TARGETS = [
  { target: { provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: KEY } }, secrets: { appSecret: KEY } },
  { target: { provider: 'micropub', settings: { endpoint: 'https://example.com/micropub' }, secrets: { token: KEY } }, secrets: { token: KEY }, token: KEY },
];

/** A key in every place one of those routes takes it. */
const withKey = (id: string, target = TARGETS[0]!): Record<string, unknown> => ({
  id,
  name: 'mine',
  apiKey: KEY,
  key: 'keyStorage',
  value: 'file',
  provider: { kind: 'openai', baseUrl: 'https://models.example.com/v1', apiKey: KEY, models: { default: 'm' } },
  source: { provider: 'my-speech', kinds: ['speech'], apiKey: KEY },
  ...target,
  settings: { apiKey: KEY },
  models: { providers: { mine: { kind: 'openai', apiKey: KEY, models: { default: 'm' } } } },
  media: { sources: { mine: { provider: 'my-speech', kinds: ['speech'], apiKey: KEY } } },
});

/** Link services that do nothing: what a route keeps in the catalog is what is looked at. */
function linkStub(): LinkServices {
  const never = (): never => {
    throw new Error('not used by this test');
  };
  return {
    files: { manifest: async () => never(), read: async () => never(), write: async () => never() },
    importArchive: async () => never(),
    removeArtifact: async () => never(),
    archive: async () => never(),
    action: async () => never(),
    contentTitle: async () => undefined,
    refreshAccess: async () => undefined,
    presence: { connected: () => undefined, disconnected: () => undefined, online: () => false },
    events: new HostEvents(),
    version: '0.0.0-test',
  };
}

const pathOf = (pattern: string, id: string): string =>
  pattern
    .split('/')
    .map((segment) => (segment === '*' ? 'x' : segment.startsWith(':') ? (segment === ':id' ? id : 'x') : segment))
    .join('/');

describe('no server keeps a person’s API keys', () => {
  let app: TestApp;
  let router: Router<AppCtx>;
  const cookies: Record<string, string | undefined> = {};
  let boardId: string;
  let token: string;

  before(async () => {
    router = appRouter();
    linkApiRoutes(router, linkStub());
    connectedAppRoutes(router);
    app = await makeApp({ router });
    const ada = await app.person('Ada');
    const admin = await app.person('Root', 'root@example.com', { siteRole: 'admin' });
    Object.assign(cookies, { owner: ada.cookie, admin: admin.cookie, visitor: undefined });
    boardId = (await app.artifact(ada.user, { generalAccess: 'link' })).id;
    token = (await app.catalog.issueAgentToken({ userId: ada.user.id, label: 'Laptop', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken;
  });
  after(() => app.close());

  /** Everything the site's database holds, as text. */
  async function kept(): Promise<string> {
    // The table list of SQLite, or of Postgres (`postgres-catalog.test.ts` runs this test there too).
    const list = (sql: string): Promise<Array<{ name: string }>> => app.catalog.driver.all<{ name: string }>(sql);
    const tables = await list("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").catch(() =>
      list('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()'),
    );
    assert.ok(tables.length > 15, `only ${tables.length} tables`);
    return JSON.stringify(await Promise.all(tables.map(({ name }) => app.catalog.driver.all(`SELECT * FROM "${name}"`))));
  }

  it('a site has none of the routes that take, use or list keys', async () => {
    const before = await kept();
    for (const name of KEY_ROUTES) {
      for (const [who, cookie] of Object.entries(cookies)) {
        for (const [method, body] of [['GET'], ...TARGETS.flatMap((target) => ['POST', 'PUT'].map((method) => [method, withKey(boardId, target)] as const))] as const) {
          const response = await app.fetch(`/api/open-artifacts.${name}`, { method, ...(cookie ? { cookie } : {}), ...(body ? { body } : {}) });
          const text = await response.text();
          assert.equal(response.status, 404, `${method} ${name} as ${who}: ${text}`);
          assert.ok(!text.includes(KEY), `${method} ${name} says the key`);
        }
      }
      // The Link API, which a person's own computer calls, has none either.
      for (const target of TARGETS) {
        const linked = await app.fetch(`${LINK_API_PREFIX}${name}`, { headers: { authorization: `Bearer ${token}` }, origin: null, body: withKey(boardId, target) });
        assert.equal(linked.status, 404, `link ${name}`);
        await linked.body?.cancel();
      }
    }
    assert.equal(await kept(), before);
  });

  it('a key sent to any route the site has is kept nowhere: not in its database, its log or an answer', async () => {
    const writes = router.routes().filter((route) => !['GET', 'HEAD', 'OPTIONS'].includes(route.method));
    assert.ok(writes.length > 25, `only ${writes.length} write routes`);
    const answered = new Set<string>();
    for (const [n, route] of writes.entries()) {
      const method = route.method === '*' ? 'POST' : route.method;
      const link = route.pattern.startsWith(LINK_API_PREFIX);
      for (const [who, target] of (link ? ['computer'] : ['owner', 'admin', 'visitor']).flatMap((who) => TARGETS.map((target) => [who, target] as const))) {
        // Signed in anew, with an artifact of their own: a route before may have signed them out or deleted it.
        const person = await app.person(`P${n}`, `p${n}-${who}-${target.target.provider}@example.com`, who === 'admin' ? { siteRole: 'admin' } : {});
        const { id } = await app.artifact(person.user, { generalAccess: 'link' });
        const access = link ? (await app.catalog.issueAgentToken({ userId: person.user.id, label: 'Laptop', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken : '';
        const response = await app.fetch(pathOf(route.pattern, id), {
          method,
          body: withKey(id, target),
          ...(link ? { headers: { authorization: `Bearer ${access}` }, origin: null } : who === 'visitor' ? {} : { cookie: person.cookie }),
        });
        if (response.ok) answered.add(route.pattern);
        if (/event-stream/.test(response.headers.get('content-type') ?? '')) await response.body?.cancel();
        else assert.ok(!(await response.text()).includes(KEY), `${method} ${route.pattern} says the key`);
      }
    }
    assert.ok(answered.size >= 5, `too few routes took the request for this to say much: ${[...answered].join(', ')}`);
    assert.ok(!(await kept()).includes(KEY), 'the database has the key');
    assert.ok(!app.logs.join('\n').includes(KEY), 'the log has the key');
    assert.ok(!JSON.stringify(app.heard).includes(KEY), 'an event has the key');
  });

  it('the control: what this looks through does show a text a route keeps', async () => {
    const response = await app.fetch('/api/open-artifacts.artifacts.update', { cookie: (await app.person('Eve')).cookie, body: { id: boardId, title: 'x' } });
    assert.notEqual(response.status, 200, 'someone else’s artifact');
    const owner = await app.fetch('/api/open-artifacts.artifacts.update', { cookie: cookies.owner!, body: { id: boardId, title: 'a-title-to-find' } });
    assert.equal(owner.status, 200, await owner.text());
    assert.ok((await kept()).includes('a-title-to-find'));
  });
});
