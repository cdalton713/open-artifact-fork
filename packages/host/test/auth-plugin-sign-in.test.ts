/**
 * A plugin as the only way to sign in (`OA_AUTH=[]`), the sign-in page going straight to a site's one redirect sign-in
 * (`?choose=1` for the page), a plugin's sign-in bound to the browser by the host (`auth.signIn.state`), and a
 * plugin's refusal in its own words (`finish` answering `{reject}`).
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigError, parseConfig } from '../src/core/config.ts';
import { parseNodeEnv } from '../src/node/env.ts';
import { startHost } from '../src/node/host.ts';
import { cookiesSet, makeApp, type TestApp } from './app-fixture.ts';

const SECRET = 'acme-client-secret-0123456789';

/** A plugin sign-in that records what it was given; `state` and `answer` chosen per test. */
function acme(options: { state?: boolean; answer?: (request: Request) => unknown } = {}) {
  const seen = { starts: [] as Array<Record<string, unknown>>, finishes: [] as Array<Record<string, unknown>>, languages: [] as Array<string | undefined> };
  const plugin = {
    id: 'acme',
    apiVersion: 1,
    config: { secret: { type: 'secret' } },
    auth: {
      signIn: {
        label: 'Acme SSO',
        ...(options.state !== undefined ? { state: options.state } : {}),
        start(input: { returnTo: string; callbackUrl: string; state?: string }) {
          seen.starts.push({ ...input, request: undefined });
          const url = new URL('https://sso.acme.test/login');
          url.searchParams.set('cb', input.callbackUrl);
          if (input.state) url.searchParams.set('state', input.state);
          return Response.redirect(url.href, 302);
        },
        finish(input: { request: Request; state?: string; language?: string }) {
          seen.finishes.push({ state: input.state });
          seen.languages.push(input.language);
          if (options.answer) return options.answer(input.request);
          return { identity: { subject: 'u-1', email: 'ann@example.com', emailVerified: true, name: 'Ann' } };
        },
      },
    },
  };
  return { plugin, seen };
}

async function withApp(env: Record<string, string>, plugins: Array<{ plugin: unknown; config?: Record<string, unknown> }>, body: (app: TestApp) => Promise<void>): Promise<void> {
  const app = await makeApp({ env: { ACME_SECRET: SECRET, ...env }, plugins });
  try {
    await body(app);
  } finally {
    await app.close();
  }
}

const withSecret = (plugin: unknown) => ({ plugin, config: { secret: { env: 'ACME_SECRET' } } });

test('OA_AUTH=[] with a plugin sign-in: only its button, no owner-key route, and the sign-in page goes straight to it', async () => {
  const { plugin } = acme();
  await withApp({ OA_AUTH: '[]' }, [withSecret(plugin)], async (app) => {
    assert.equal(app.config.ownerKey, undefined);
    const straight = await app.fetch('/auth/sign-in?return_to=%2Fa%2Fart_1%3Fx%3D1');
    assert.equal(straight.status, 303);
    assert.equal(straight.headers.get('location'), '/auth/plugin%3Aacme/start?return_to=%2Fa%2Fart_1%3Fx%3D1');
    const followed = await app.fetch(straight.headers.get('location')!);
    assert.equal(followed.status, 302);
    assert.match(followed.headers.get('location')!, /^https:\/\/sso\.acme\.test\/login/);
    // A return_to that would leave the site is not carried.
    assert.equal((await app.fetch('/auth/sign-in?return_to=//evil.test/x')).headers.get('location'), '/auth/plugin%3Aacme/start?return_to=%2F');

    const page = await app.fetch('/auth/sign-in?choose=1&return_to=%2Fa%2Fart_1');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Acme SSO/);
    assert.doesNotMatch(html, /owner-key/);

    const ownerKey = await app.fetch('/auth/owner-key', { body: 'key=whatever-0123456789-abcdef', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(ownerKey.status, 404);
    assert.equal(((await ownerKey.json()) as { code: string }).code, 'not_found');

    const me = (await (await app.fetch('/api/open-artifacts.auth.me')).json()) as { providers: Array<{ id: string }> };
    assert.deepEqual(me.providers.map((p) => p.id), ['plugin:acme']);

    // Someone signed in sees the page (they are not sent away again).
    const ann = await app.person('Ann');
    assert.equal((await app.fetch('/auth/sign-in', { cookie: ann.cookie })).status, 200);
  });
});

test('OA_AUTH=[] with a plugin that only authenticates is a working site too; with no such plugin every request says the site is not configured', async () => {
  const proxy = { id: 'proxy', apiVersion: 1, auth: { authenticate: () => null } };
  await withApp({ OA_AUTH: '[]' }, [{ plugin: proxy }], async (app) => {
    assert.equal((await app.fetch('/auth/sign-in')).status, 200, 'no button to go to: the page');
  });
  const guardOnly = { id: 'guard-only', apiVersion: 1, guard: () => undefined };
  for (const plugins of [[], [{ plugin: guardOnly }]]) {
    await withApp({ OA_AUTH: '[]' }, plugins, async (app) => {
      for (const path of ['/', '/auth/sign-in', '/api/open-artifacts.auth.me', '/.well-known/open-artifacts']) {
        const response = await app.fetch(path);
        assert.equal(response.status, 500, path);
        assert.match(await response.text(), /^Open Artifacts is not configured: OA_AUTH: is \[\] \(no built-in sign-in\), but no plugin that runs offers auth\.signIn or auth\.authenticate/);
      }
    });
  }
});

test('the Node host refuses to start with OA_AUTH=[] and no plugin that signs anyone in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-host-plugin-only-'));
  try {
    await mkdir(join(dir, 'assets', 'editors'), { recursive: true });
    const config = parseConfig({ OA_SIGNING_KEYS: 's'.repeat(40), OA_AUTH: '[]' });
    const env = parseNodeEnv({ OA_DATA_DIR: join(dir, 'data'), OA_PORT: '0', OA_BIND: '127.0.0.1', OA_ASSETS_DIR: join(dir, 'assets') });
    await assert.rejects(startHost({ config, env, uiDir: join(dir, 'ui'), log: () => undefined }), (error: unknown) => error instanceof ConfigError && error.variable === 'OA_AUTH' && /nobody could sign in/.test(error.message));
    const { plugin } = acme();
    const host = await startHost({ config, env, uiDir: join(dir, 'ui'), log: () => undefined, plugins: [{ entry: { use: 'acme' }, plugin }] });
    await host.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('one OAuth provider: the sign-in page goes straight to it; a failed callback lands on a page with the reason and a try-again button', async () => {
  await withApp({ OA_AUTH: '[{"kind":"github","clientId":"c","clientSecret":"s"}]' }, [], async (app) => {
    const straight = await app.fetch('/auth/sign-in?return_to=%2Fa%2Fart_1');
    assert.equal(straight.status, 303);
    assert.equal(straight.headers.get('location'), '/auth/github/start?return_to=%2Fa%2Fart_1');
    // The provider sends the person back without a matching state (or with an error): a page, never another redirect.
    const failed = await app.fetch('/auth/github/callback?code=x&state=forged');
    assert.equal(failed.status, 400);
    assert.equal(failed.headers.get('location'), null);
    const html = await failed.text();
    assert.match(html, /took too long or was started elsewhere/);
    assert.match(html, /href="\/auth\/github\/start\?return_to=%2F">Try again with GitHub</);
    assert.equal((await app.fetch('/auth/sign-in?choose=1')).status, 200);
  });
  // Two ways in, or the owner key alone: the page, as before.
  for (const auth of ['[{"kind":"github","clientId":"c","clientSecret":"s"},{"kind":"owner-key"}]', '[{"kind":"owner-key"}]']) {
    await withApp({ OA_AUTH: auth }, [], async (app) => {
      assert.equal((await app.fetch('/auth/sign-in')).status, 200, auth);
    });
  }
  // One OAuth provider and a plugin's button: two ways in.
  await withApp({ OA_AUTH: '[{"kind":"github","clientId":"c","clientSecret":"s"}]' }, [withSecret(acme().plugin)], async (app) => {
    assert.equal((await app.fetch('/auth/sign-in')).status, 200);
  });
});

test('auth.signIn.state: start gets a state bound to the browser; finish runs only for a callback that brings it back, once', async () => {
  const { plugin, seen } = acme({ state: true });
  await withApp({ OA_AUTH: '[]', OA_OWNERS: 'ann@example.com' }, [withSecret(plugin)], async (app) => {
    const started = await app.fetch('/auth/plugin:acme/start?return_to=%2Fa%2Fart_1');
    assert.equal(started.status, 302);
    const state = new URL(started.headers.get('location')!).searchParams.get('state')!;
    assert.ok(state.length >= 24);
    assert.equal(seen.starts[0]!.state, state);
    assert.equal(seen.starts[0]!.returnTo, '/a/art_1');
    const flow = cookiesSet(started).oa_flow;
    assert.ok(flow, 'the flow cookie is set beside the plugin\'s answer');
    const flowCookie = `oa_flow=${flow}`;

    // Another browser (no flow cookie), another state, or no state: refused before finish.
    for (const [path, cookie] of [
      [`/auth/plugin:acme/callback?state=${state}`, undefined],
      ['/auth/plugin:acme/callback?state=someone-elses', flowCookie],
      ['/auth/plugin:acme/callback', flowCookie],
    ] as const) {
      const refused = await app.fetch(path, cookie ? { cookie } : {});
      assert.equal(refused.status, 400, path);
      assert.match(await refused.text(), /took too long or was started elsewhere/);
    }
    assert.equal(seen.finishes.length, 0);

    const done = await app.fetch(`/auth/plugin:acme/callback?state=${state}`, { cookie: flowCookie });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/a/art_1', 'return_to from the flow when finish gives none');
    const cookies = cookiesSet(done);
    assert.equal(cookies.oa_flow, '', 'the flow cookie is cleared: single use');
    assert.ok(cookies.oa_session);
    assert.deepEqual(seen.finishes, [{ state }]);
    const audit = await app.catalog.listAudit({ actionPrefix: 'auth.sign_in' });
    assert.ok(audit.some((entry) => entry.action === 'auth.sign_in' && (entry.detail as { provider: string }).provider === 'plugin:acme'));
  });
});

test('auth.signIn.state: the same callback and flow cookie sent again never reach finish, nor do two sent at once', async () => {
  const { plugin, seen } = acme({ state: true });
  await withApp({ OA_AUTH: '[]', OA_OWNERS: 'ann@example.com' }, [withSecret(plugin)], async (app) => {
    const callbackOf = async (): Promise<{ path: string; cookie: string }> => {
      const started = await app.fetch('/auth/plugin:acme/start');
      const state = new URL(started.headers.get('location')!).searchParams.get('state')!;
      return { path: `/auth/plugin:acme/callback?state=${state}`, cookie: `oa_flow=${cookiesSet(started).oa_flow}` };
    };
    const first = await callbackOf();
    assert.equal((await app.fetch(first.path, { cookie: first.cookie })).status, 303);
    // A copy of the cookie (the browser kept it, or someone took it) with the same callback, within its 10 minutes.
    const replayed = await app.fetch(first.path, { cookie: first.cookie });
    assert.equal(replayed.status, 400);
    assert.match(await replayed.text(), /took too long or was started elsewhere/);
    assert.equal(seen.finishes.length, 1);

    const second = await callbackOf();
    const answers = await Promise.all([app.fetch(second.path, { cookie: second.cookie }), app.fetch(second.path, { cookie: second.cookie })]);
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [303, 400]);
    assert.equal(seen.finishes.length, 2, 'finish ran once for the second sign-in');
    // The mark is the host's own (no plugin reads it) and lasts as long as the flow cookie could.
    const marks = await app.catalog.driver.all<{ plugin_id: string; expires_at: string }>("SELECT plugin_id, expires_at FROM plugin_kv WHERE plugin_id = 'host:once'");
    assert.equal(marks.length, 2);
    assert.ok(marks.every((mark) => Date.parse(mark.expires_at) > Date.now()));
  });
});

test('auth.signIn: start and finish get the sign-in page\'s language, so a {reject} sentence can be in it', async () => {
  const { plugin, seen } = acme({ answer: (request) => (new URL(request.url).searchParams.get('closed') ? { reject: '你的账号已关闭。' } : { identity: { subject: 'u-1', email: 'ann@example.com', emailVerified: true } }) });
  await withApp({ OA_SIGNUP: 'open' }, [withSecret(plugin)], async (app) => {
    const zh = { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
    await app.fetch('/auth/plugin:acme/start', { headers: zh });
    await app.fetch('/auth/plugin:acme/start', { headers: { 'accept-language': 'en-GB' } });
    await app.fetch('/auth/plugin:acme/start');
    assert.deepEqual(seen.starts.map((start) => start.language), ['zh-CN', 'en', 'en']);
    const refused = await app.fetch('/auth/plugin:acme/callback?closed=1', { headers: zh });
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /这个站点不允许这个账号登录。原因：你的账号已关闭。/);
    assert.equal((await app.fetch('/auth/plugin:acme/callback')).status, 303);
    assert.deepEqual(seen.languages, ['zh-CN', 'en']);
  });
});

test('without auth.signIn.state nothing changes: no state, no flow cookie, the callback goes to finish as it is', async () => {
  const { plugin, seen } = acme();
  await withApp({ OA_SIGNUP: 'open' }, [withSecret(plugin)], async (app) => {
    const started = await app.fetch('/auth/plugin:acme/start?return_to=%2Fa%2Fart_1');
    assert.equal(started.status, 302);
    assert.equal(seen.starts[0]!.state, undefined);
    assert.equal(cookiesSet(started).oa_flow, undefined);
    const done = await app.fetch('/auth/plugin:acme/callback?code=1');
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/');
    assert.deepEqual(seen.finishes, [{ state: undefined }]);
  });
});

test("a plugin's {reject} shows its sentence, escaped and cut to 500 characters; anything else it throws stays generic and keeps its secrets out of the log", async () => {
  const sentence = `<b>Your account is closed.</b> ${'x'.repeat(600)}`;
  const { plugin } = acme({
    answer: (request) => {
      if (new URL(request.url).searchParams.get('mode') === 'throw') throw new Error(`upstream said no to ${SECRET}`);
      return { reject: sentence };
    },
  });
  await withApp({ OA_AUTH: '[]' }, [withSecret(plugin)], async (app) => {
    const refused = await app.fetch('/auth/plugin:acme/callback?mode=reject');
    assert.equal(refused.status, 403);
    const html = await refused.text();
    assert.match(html, /This site does not let this account in\. It says: &lt;b&gt;Your account is closed\.&lt;\/b&gt; x+\.\.\./);
    assert.doesNotMatch(html, /<b>Your account/);
    assert.ok(!html.includes('x'.repeat(480)), 'cut to 500 characters');
    assert.match(html, />Try again with Acme SSO</);
    const audit = await app.catalog.listAudit({ actionPrefix: 'auth.sign_in_refused' });
    assert.deepEqual(audit[0]!.detail, { provider: 'plugin:acme', reason: 'plugin_refused', plugin: 'acme' });

    const failed = await app.fetch('/auth/plugin:acme/callback?mode=throw');
    assert.equal(failed.status, 502);
    assert.match(await failed.text(), /could not be reached or gave an unusable answer/);
    assert.ok(app.logs.some((line) => line.includes('auth.signIn failed')));
    assert.ok(!app.logs.some((line) => line.includes(SECRET)), 'the secret is blanked out of the log');
  });
});
