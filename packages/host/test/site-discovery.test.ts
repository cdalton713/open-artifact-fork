/**
 * The site's discovery document (`GET /.well-known/open-artifacts`) and the per-account `capabilities` of `link.hello`:
 *
 * - the settings behind them (`OA_SITE_NAME`, `OA_SITE_ICON`);
 * - the document the app handler answers, read back with the protocol's own `readSiteDiscovery`: the Link API's
 *   address, the access levels (`OA_PUBLIC_ACCESS`), the roles (`OA_LINK_MAX_ROLE`), the name and icon, no cookie, any
 *   origin may read it, `GET` and `HEAD` only, none for an address a client would not use;
 * - the running Node host: the app's host answers it, a content host and a stray name do not;
 * - `link.hello` carrying what a plugin's `capabilities` say for the account, checked, and never failing because of it.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it, test } from 'node:test';
import { LINK_API_PREFIX, readSiteDiscovery, SITE_DISCOVERY_MAX_BYTES, SITE_DISCOVERY_PATH, type LinkHello, type SiteDiscovery } from '@openartifactsai/protocol';
import { parseConfig, ConfigError } from '../src/core/config.ts';
import { parseNodeEnv } from '../src/node/env.ts';
import { startHost, type RunningHost } from '../src/node/host.ts';
import { makeApp } from './app-fixture.ts';
import { makeLinkHost } from './link-fixture.ts';

const KEY = 'k'.repeat(40);
const HTTPS = { OA_APP_ORIGIN: 'https://artifacts.example.com', OA_CONTENT_ORIGIN: 'https://{id}.example.net' };

function fails(env: Record<string, string>, variable: string, pattern?: RegExp): void {
  assert.throws(
    () => parseConfig({ OA_SIGNING_KEYS: KEY, ...env }),
    (error: unknown) => error instanceof ConfigError && error.variable === variable && error.message.startsWith(`${variable}:`) && (!pattern || pattern.test(error.message)),
  );
}

/** The document an app answers, read as a client reads it. */
async function documentOf(env: Record<string, string>): Promise<{ response: Response; discovery: SiteDiscovery }> {
  const app = await makeApp({ env });
  try {
    const response = await app.fetch(SITE_DISCOVERY_PATH);
    assert.equal(response.status, 200);
    const read = readSiteDiscovery(await response.json(), app.config.appOrigin);
    assert.ok('discovery' in read, 'problem' in read ? read.problem : '');
    return { response, discovery: read.discovery };
  } finally {
    await app.close();
  }
}

test('OA_SITE_NAME and OA_SITE_ICON: absent by default, read as written, refused when they could not be shown', () => {
  const base = parseConfig({ OA_SIGNING_KEYS: KEY });
  assert.equal(base.siteName, undefined);
  assert.equal(base.siteIcon, undefined);
  const config = parseConfig({ OA_SIGNING_KEYS: KEY, OA_SITE_NAME: '  Acme Artifacts ', OA_SITE_ICON: 'https://cdn.example.com/icon.png' });
  assert.equal(config.siteName, 'Acme Artifacts');
  assert.equal(config.siteIcon, 'https://cdn.example.com/icon.png');
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_SITE_NAME: '   ' }).siteName, undefined);
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_SITE_NAME: 'x'.repeat(80) }).siteName?.length, 80);
  fails({ OA_SITE_NAME: 'x'.repeat(81) }, 'OA_SITE_NAME', /at most 80/);
  fails({ OA_SITE_NAME: 'one\ntwo' }, 'OA_SITE_NAME', /one line/);
  fails({ OA_SITE_ICON: 'not a url' }, 'OA_SITE_ICON', /not a URL/);
  fails({ OA_SITE_ICON: 'http://cdn.example.com/icon.png' }, 'OA_SITE_ICON', /https/);
  fails({ OA_SITE_ICON: 'https://user:pass@cdn.example.com/icon.png' }, 'OA_SITE_ICON', /https/);
  fails({ OA_SITE_ICON: 'javascript:alert(1)' }, 'OA_SITE_ICON', /https/);
});

describe('the document the app origin answers', () => {
  it('is what the site offers by default, and a client accepts it', async () => {
    const { response, discovery } = await documentOf(HTTPS);
    assert.deepEqual(discovery, {
      open_artifacts: 1,
      site: { name: 'artifacts.example.com', account_url: 'https://artifacts.example.com/' },
      live: {
        protocol: 1,
        api: `https://artifacts.example.com${LINK_API_PREFIX}`,
        access: ['restricted', 'link', 'public'],
        roles: ['viewer', 'commenter', 'editor'],
        people: ['email', 'domain', 'group'],
        folders: { max: 1000 },
      },
    });
    assert.equal(discovery.snapshot, undefined, 'a self-hosted site serves no snapshots');
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });

  it('is small, and answers on the dev default address too', async () => {
    const app = await makeApp();
    try {
      const text = await (await app.fetch(SITE_DISCOVERY_PATH)).text();
      assert.ok(text.length < SITE_DISCOVERY_MAX_BYTES / 10, `${text.length} bytes`);
      const read = readSiteDiscovery(JSON.parse(text), app.config.appOrigin);
      assert.ok('discovery' in read, 'problem' in read ? read.problem : '');
      assert.equal(read.discovery.site.name, 'localhost:4900');
    } finally {
      await app.close();
    }
  });

  it('drops public when OA_PUBLIC_ACCESS is off', async () => {
    assert.deepEqual((await documentOf({ ...HTTPS, OA_PUBLIC_ACCESS: 'false' })).discovery.live?.access, ['restricted', 'link']);
    assert.deepEqual((await documentOf({ ...HTTPS, OA_PUBLIC_ACCESS: 'true' })).discovery.live?.access, ['restricted', 'link', 'public']);
  });

  it('says a link lets in only people signed in when OA_GUESTS is off', async () => {
    assert.equal((await documentOf({ ...HTTPS, OA_GUESTS: 'false' })).discovery.live?.guests, false);
    assert.equal((await documentOf({ ...HTTPS, OA_GUESTS: 'true' })).discovery.live?.guests, undefined, 'absent: guests may join');
  });

  it("says folders can be shared, up to the folder limit, and that a folder's link needs a sign-in when OA_GUESTS is off", async () => {
    assert.deepEqual((await documentOf({ ...HTTPS, OA_GUESTS: 'false' })).discovery.live?.folders, { max: 1000, sign_in: true });
    assert.deepEqual((await documentOf({ ...HTTPS, OA_GUESTS: 'true' })).discovery.live?.folders, { max: 1000 });
  });

  it('gives the roles up to OA_LINK_MAX_ROLE', async () => {
    assert.deepEqual((await documentOf({ ...HTTPS, OA_LINK_MAX_ROLE: 'editor' })).discovery.live?.roles, ['viewer', 'commenter', 'editor']);
    assert.deepEqual((await documentOf({ ...HTTPS, OA_LINK_MAX_ROLE: 'commenter' })).discovery.live?.roles, ['viewer', 'commenter']);
    assert.deepEqual((await documentOf({ ...HTTPS, OA_LINK_MAX_ROLE: 'viewer' })).discovery.live?.roles, ['viewer']);
  });

  it('carries OA_SITE_NAME and OA_SITE_ICON', async () => {
    const { discovery } = await documentOf({ ...HTTPS, OA_SITE_NAME: 'Acme Artifacts', OA_SITE_ICON: 'https://cdn.example.com/icon.png' });
    assert.equal(discovery.site.name, 'Acme Artifacts');
    assert.equal(discovery.site.icon, 'https://cdn.example.com/icon.png');
    assert.equal(discovery.site.account_url, 'https://artifacts.example.com/');
    assert.equal(discovery.site.terms_url, undefined);
  });

  it('needs no sign-in and reads and sets no cookie, even when the app\'s cookie came twice', async () => {
    const app = await makeApp({ env: HTTPS });
    try {
      const ada = await app.person('Ada');
      const withSession = await app.fetch(SITE_DISCOVERY_PATH, { cookie: ada.cookie });
      const twice = await app.fetch(SITE_DISCOVERY_PATH, { cookie: `${ada.cookie}; ${ada.cookie}` });
      const bearer = await app.fetch(SITE_DISCOVERY_PATH, { headers: { authorization: 'Bearer nonsense' } });
      for (const response of [withSession, twice, bearer]) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('set-cookie'), null);
      }
      // The duplicate-cookie guard did not run: the session still stands and nothing was audited.
      assert.ok(await app.catalog.findSession(ada.cookie.split('=')[1]!), 'the session was not ended');
      assert.equal((await app.fetch('/api/open-artifacts.artifacts', { cookie: ada.cookie })).status, 200);
    } finally {
      await app.close();
    }
  });

  it('is for GET and HEAD only', async () => {
    const app = await makeApp({ env: HTTPS });
    try {
      const head = await app.fetch(SITE_DISCOVERY_PATH, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      assert.equal(head.headers.get('access-control-allow-origin'), '*');
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const refused = await app.fetch(SITE_DISCOVERY_PATH, { method, body: '{}', origin: null });
        assert.equal(refused.status, 405, method);
        assert.equal(refused.headers.get('allow'), 'GET, HEAD');
        assert.equal(((await refused.json()) as { code: string }).code, 'invalid_argument');
      }
      // Only that path: a neighbour is the app's own 404, not the document.
      assert.equal((await app.fetch('/.well-known/open-artifacts/x')).status, 404);
    } finally {
      await app.close();
    }
  });

  it('lists only the kinds of people OA_SHARE_PEOPLE allows, and none at all when it allows none', async () => {
    assert.deepEqual((await documentOf({ ...HTTPS, OA_SHARE_PEOPLE: 'email' })).discovery.live?.people, ['email']);
    assert.deepEqual((await documentOf({ ...HTTPS, OA_SHARE_PEOPLE: 'group,email' })).discovery.live?.people, ['email', 'group']);
    // Nobody by name: `people` is left out, which the contract reads as none.
    const { response, discovery } = await (async () => {
      const app = await makeApp({ env: { ...HTTPS, OA_SHARE_PEOPLE: 'none' } });
      try {
        const answer = await app.fetch(SITE_DISCOVERY_PATH);
        const body = (await answer.json()) as { live: Record<string, unknown> };
        return { response: answer, discovery: body };
      } finally {
        await app.close();
      }
    })();
    assert.equal(response.status, 200);
    assert.equal('people' in discovery.live, false);
  });

  it('is not made for an address a client would not use (plain http beyond this computer)', async () => {
    const app = await makeApp({ env: { OA_APP_ORIGIN: 'http://nas.lan:4900', OA_CONTENT_ORIGIN: 'http://{id}.oa-content.lan:4900' } });
    try {
      const response = await app.fetch(SITE_DISCOVERY_PATH);
      assert.equal(response.status, 404);
      assert.equal(((await response.json()) as { code: string }).code, 'not_found');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
    } finally {
      await app.close();
    }
  });
});

describe('the running Node host answers the document on the app\'s host only', () => {
  let dir: string;
  let host: RunningHost;
  const APP = 'artifacts.example.com';
  const CONTENT_HOST = 'art-0000000000000000.example.net';

  const get = async (name: string, path: string, init: RequestInit = {}): Promise<Response> => {
    const { request } = await import('node:http');
    return await new Promise<Response>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: host.port, method: init.method ?? 'GET', path, headers: { host: name, ...(init.headers as Record<string, string> | undefined) } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) if (typeof value === 'string') headers.set(key, value);
          resolve(new Response(res.statusCode === 204 || init.method === 'HEAD' ? null : Buffer.concat(chunks), { status: res.statusCode ?? 0, headers }));
        });
      });
      req.on('error', reject);
      req.end();
    });
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-site-discovery-'));
    await mkdir(join(dir, 'assets', 'editors'), { recursive: true });
    const config = parseConfig({ OA_SIGNING_KEYS: KEY, OA_OWNER_KEY: 'o'.repeat(30), ...HTTPS, OA_SITE_NAME: 'Acme' });
    const env = parseNodeEnv({ OA_DATA_DIR: join(dir, 'data'), OA_PORT: '0', OA_BIND: '127.0.0.1', OA_ASSETS_DIR: join(dir, 'assets') });
    host = await startHost({ config, env, uiDir: join(dir, 'ui'), log: () => undefined });
  });
  after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('answers on the app\'s host, read by a client', async () => {
    const response = await get(APP, SITE_DISCOVERY_PATH);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const read = readSiteDiscovery(await response.json(), `https://${APP}`);
    assert.ok('discovery' in read, 'problem' in read ? read.problem : '');
    assert.equal(read.discovery.site.name, 'Acme');
    assert.equal(read.discovery.live?.api, `https://${APP}${LINK_API_PREFIX}`);
  });

  it('does not answer on a content host, nor on a name that is neither', async () => {
    const content = await get(CONTENT_HOST, SITE_DISCOVERY_PATH);
    assert.notEqual(content.status, 200);
    assert.doesNotMatch(content.headers.get('content-type') ?? '', /json.*open_artifacts/);
    assert.doesNotMatch(await content.text(), /open_artifacts/);
    assert.equal(content.headers.get('access-control-allow-origin'), null, 'the content host\'s own rules, not the document\'s');
    const stray = await get('www.example.com', SITE_DISCOVERY_PATH);
    assert.equal(stray.status, 421);
    assert.doesNotMatch(await stray.text(), /open_artifacts/);
  });
});

describe('link.hello and the plugins\' capabilities', () => {
  const UPGRADE = 'https://artifacts.example.com/upgrade';
  const noLive = { live: null, upgrade: { live: true, roles: ['commenter', 'editor'], people: true, url: UPGRADE } };
  const hello = async (host: Awaited<ReturnType<typeof makeLinkHost>>, who = 'Ada'): Promise<LinkHello> => {
    const { user } = await host.person(who);
    const token = await host.token(user);
    const response = await host.fetch(`${LINK_API_PREFIX}hello`, { token: token.access });
    assert.equal(response.status, 200);
    return (await response.json()) as LinkHello;
  };
  const withCaps = (id: string, answer: unknown) => ({ plugin: { id, apiVersion: 1, capabilities: typeof answer === 'function' ? answer : () => answer } });

  it('has no capabilities without a plugin that has the hook', async () => {
    for (const options of [{}, { plugins: [{ plugin: { id: 'quiet', apiVersion: 1, on: { 'artifact.changed': () => undefined } } }] }]) {
      const host = await makeLinkHost({ env: HTTPS, ...options });
      try {
        assert.equal('capabilities' in (await hello(host)), false);
      } finally {
        await host.close();
      }
    }
  });

  it('carries what the plugin says for this account', async () => {
    const seen: string[] = [];
    const host = await makeLinkHost({
      env: HTTPS,
      plugins: [
        withCaps('plans', ({ principal }: { principal: { kind: string; user?: { email?: string } } }) => {
          seen.push(`${principal.kind}:${principal.user?.email}`);
          return principal.user?.email === 'ada@example.com' ? noLive : undefined;
        }),
      ],
    });
    try {
      assert.deepEqual((await hello(host, 'Ada')).capabilities, noLive);
      assert.equal('capabilities' in (await hello(host, 'Bob')), false, 'no answer for this account: the site\'s offer stands');
      assert.deepEqual(seen, ['agent:ada@example.com', 'agent:bob@example.com']);
    } finally {
      await host.close();
    }
  });

  it('names the site as its discovery document does', async () => {
    for (const [env, name] of [[HTTPS, 'artifacts.example.com'], [{ ...HTTPS, OA_SITE_NAME: 'Acme Artifacts' }, 'Acme Artifacts']] as const) {
      const host = await makeLinkHost({ env });
      try {
        assert.deepEqual((await hello(host)).site, { name });
      } finally {
        await host.close();
      }
    }
  });

  it('keeps a plugin from offering a kind of people the site does not allow', async () => {
    const host = await makeLinkHost({
      env: { ...HTTPS, OA_SHARE_PEOPLE: 'email' },
      plugins: [withCaps('plans', { live: { access: ['restricted', 'link'], roles: ['viewer'], people: ['email', 'domain', 'group'] } })],
    });
    try {
      assert.deepEqual((await hello(host)).capabilities, { live: { access: ['restricted', 'link'], roles: ['viewer'], people: ['email'] } });
    } finally {
      await host.close();
    }
    const none = await makeLinkHost({
      env: { ...HTTPS, OA_SHARE_PEOPLE: 'none' },
      plugins: [withCaps('plans', { live: { access: ['restricted'], roles: ['viewer'], people: ['domain'] } })],
    });
    try {
      assert.deepEqual((await hello(none)).capabilities, { live: { access: ['restricted'], roles: ['viewer'] } });
    } finally {
      await none.close();
    }
  });

  it('merges several plugins, a later one\'s key replacing an earlier one\'s', async () => {
    const host = await makeLinkHost({
      env: HTTPS,
      plugins: [
        withCaps('first', { live: { access: ['restricted'], roles: ['viewer'] }, upgrade: { live: false, roles: ['editor'], url: UPGRADE } }),
        withCaps('second', { live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter'], people: ['email'] } }),
      ],
    });
    try {
      assert.deepEqual((await hello(host)).capabilities, {
        live: { access: ['restricted', 'link'], roles: ['viewer', 'commenter'], people: ['email'] },
        upgrade: { roles: ['editor'], url: UPGRADE },
      });
    } finally {
      await host.close();
    }
  });

  it('keeps guests out of a plugin\'s live offer when OA_GUESTS is off', async () => {
    const host = await makeLinkHost({ env: { ...HTTPS, OA_GUESTS: 'false' }, plugins: [withCaps('plans', { live: { access: ['restricted', 'link'], roles: ['viewer'] } })] });
    try {
      assert.deepEqual((await hello(host)).capabilities, { live: { access: ['restricted', 'link'], roles: ['viewer'], guests: false } });
    } finally {
      await host.close();
    }
  });

  it("keeps a plugin's folder offer within the folder limit, and says a sign-in is needed when OA_GUESTS is off", async () => {
    const live = { access: ['restricted', 'link'], roles: ['viewer'], folders: { max: 5000 } };
    const off = await makeLinkHost({ env: { ...HTTPS, OA_GUESTS: 'false' }, plugins: [withCaps('plans', { live })] });
    const on = await makeLinkHost({ env: HTTPS, plugins: [withCaps('plans', { live: { ...live, folders: { max: 3 } } })] });
    try {
      assert.deepEqual((await hello(off)).capabilities?.live?.folders, { max: 1000, sign_in: true });
      assert.deepEqual((await hello(on)).capabilities?.live?.folders, { max: 3 });
    } finally {
      await off.close();
      await on.close();
    }
  });

  it('keeps only what a client would accept', async () => {
    const host = await makeLinkHost({
      env: HTTPS,
      plugins: [
        withCaps('sloppy', {
          snapshot: { access: ['link'], roles: ['viewer'] },
          live: { access: ['everyone'], roles: [] },
          upgrade: { live: true, url: 'https://elsewhere.example.org/pay' },
          price: '$5',
        }),
      ],
    });
    try {
      // The snapshot key is not a self-hosted site's, the live offer names nothing, the upgrade page is not on the site.
      assert.equal('capabilities' in (await hello(host)), false);
    } finally {
      await host.close();
    }
  });

  it('is not broken by a plugin that throws, or answers nonsense', async () => {
    const host = await makeLinkHost({
      env: HTTPS,
      plugins: [
        withCaps('throws', () => {
          throw new Error('the plan service is down');
        }),
        withCaps('nonsense', () => 'free'),
        withCaps('works', noLive),
      ],
    });
    try {
      const answered = await hello(host);
      assert.equal(answered.openArtifacts, 1);
      assert.deepEqual(answered.capabilities, noLive);
      assert.ok(host.logs.some((line) => /capabilities failed \(ignored\)/.test(line)), host.logs.join('\n'));
    } finally {
      await host.close();
    }
  });

  it('is left out on an address a client would not read the document from', async () => {
    const host = await makeLinkHost({ env: { OA_APP_ORIGIN: 'http://nas.lan:4900', OA_CONTENT_ORIGIN: 'http://{id}.oa-content.lan:4900' }, plugins: [withCaps('plans', noLive)] });
    try {
      assert.equal('capabilities' in (await hello(host)), false);
    } finally {
      await host.close();
    }
  });
});
