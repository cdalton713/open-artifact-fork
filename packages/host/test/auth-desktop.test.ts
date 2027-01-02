import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DESKTOP_REDEEM_PATH, DESKTOP_SIGN_IN_PATH, HOST_DESKTOP_AUTH_SCOPE, desktopRedirectUri } from '../src/core/auth/desktop.ts';
import { pkceChallenge } from '../src/core/auth/flow.ts';
import { randomToken, sha256Hex } from '../src/core/crypto.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

const REDIRECT_URI = 'http://127.0.0.1:45678/callback';

describe('Desktop sign-in handoff (/auth/desktop)', () => {
  let app: TestApp;

  before(async () => {
    app = await makeApp();
  });
  after(() => app.close());

  it('desktopRedirectUri accepts only 127.0.0.1:<1024..65535>/callback over plain http', () => {
    assert.deepEqual(desktopRedirectUri(REDIRECT_URI), { href: REDIRECT_URI, origin: 'http://127.0.0.1:45678' });
    for (const bad of [
      '',
      'https://127.0.0.1:45678/callback',
      'http://localhost:45678/callback',
      'http://[::1]:45678/callback',
      'http://example.com:45678/callback',
      'http://127.0.0.1:80/callback',
      'http://127.0.0.1/callback',
      'http://127.0.0.1:45678/other',
      'http://127.0.0.1:45678/callback?x=1',
      'http://127.0.0.1:45678/callback#x',
      'http://user@127.0.0.1:45678/callback',
      'open-artifacts://callback',
    ]) {
      assert.equal(desktopRedirectUri(bad), null, bad);
    }
  });

  it('auth.me advertises desktopSignInUrl', async () => {
    const res = await app.fetch('/api/open-artifacts.auth.me');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { desktopSignInUrl?: string };
    assert.equal(body.desktopSignInUrl, `${app.config.appOrigin}${DESKTOP_SIGN_IN_PATH}`);
  });

  it('GET /auth/desktop rejects missing or invalid parameters with 400 and never redirects', async () => {
    const verifier = randomToken(32);
    const challenge = await pkceChallenge(verifier);
    const state = randomToken(24);
    for (const query of [
      '',
      `redirect_uri=${encodeURIComponent('https://evil.example/callback')}&code_challenge=${challenge}&state=${state}`,
      `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&code_challenge=short&state=${state}`,
      `redirect_uri=${encodeURIComponent(REDIRECT_URI)}&code_challenge=${challenge}&state=short`,
    ]) {
      const res = await app.fetch(`${DESKTOP_SIGN_IN_PATH}${query ? `?${query}` : ''}`);
      assert.equal(res.status, 400, query);
      assert.equal(res.headers.get('location'), null);
    }
  });

  it('GET /auth/desktop redirects signed-out visitors to /auth/sign-in and preserves return_to', async () => {
    const verifier = randomToken(32);
    const challenge = await pkceChallenge(verifier);
    const state = randomToken(24);
    const query = new URLSearchParams({
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      state,
      return_to: '/a/art_1234567890?view=1',
    });
    const res = await app.fetch(`${DESKTOP_SIGN_IN_PATH}?${query.toString()}`);
    assert.equal(res.status, 303);
    const location = res.headers.get('location') ?? '';
    assert.ok(location.startsWith('/auth/sign-in?return_to='), location);
    const back = new URL(location, app.config.appOrigin).searchParams.get('return_to') ?? '';
    assert.ok(back.startsWith(`${DESKTOP_SIGN_IN_PATH}?`), back);
    const backUrl = new URL(back, app.config.appOrigin);
    assert.equal(backUrl.searchParams.get('redirect_uri'), REDIRECT_URI);
    assert.equal(backUrl.searchParams.get('code_challenge'), challenge);
    assert.equal(backUrl.searchParams.get('state'), state);
    assert.equal(backUrl.searchParams.get('return_to'), '/a/art_1234567890?view=1');
  });

  it('signed-in confirmation -> single-use code -> PKCE redeem sets a working session cookie', async () => {
    const ada = await app.person('Ada', 'ada@example.com');
    const verifier = randomToken(32);
    const challenge = await pkceChallenge(verifier);
    const state = randomToken(24);
    const returnTo = '/a/art_1234567890#page=2';

    const query = new URLSearchParams({
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      state,
      return_to: returnTo,
    });
    const confirm = await app.fetch(`${DESKTOP_SIGN_IN_PATH}?${query.toString()}`, { cookie: ada.cookie });
    assert.equal(confirm.status, 200);
    const html = await confirm.text();
    assert.ok(html.includes('Ada (ada@example.com)'), html);
    assert.ok(html.includes('Continue in Desktop'), html);
    const csp = confirm.headers.get('content-security-policy') ?? '';
    assert.ok(csp.includes(`form-action 'self' http://127.0.0.1:45678`), csp);

    // Chinese copy when Accept-Language asks for zh.
    const zh = await app.fetch(`${DESKTOP_SIGN_IN_PATH}?${query.toString()}`, {
      cookie: ada.cookie,
      headers: { 'accept-language': 'zh-CN,zh;q=0.9' },
    });
    assert.ok((await zh.text()).includes('在 Desktop 中继续'));

    // Cross-site POST to /auth/desktop is refused.
    const crossSite = await app.fetch(DESKTOP_SIGN_IN_PATH, {
      method: 'POST',
      cookie: ada.cookie,
      origin: 'https://evil.example',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' },
      body: query.toString(),
    });
    assert.equal(crossSite.status, 403);

    // Same-origin POST approves and redirects to the loopback callback with code + state.
    const approved = await app.fetch(DESKTOP_SIGN_IN_PATH, {
      method: 'POST',
      cookie: ada.cookie,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      body: query.toString(),
    });
    assert.equal(approved.status, 303);
    const callback = new URL(approved.headers.get('location') ?? '');
    assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT_URI);
    assert.equal(callback.searchParams.get('state'), state);
    const code = callback.searchParams.get('code') ?? '';
    assert.ok(code.length >= 24, code);

    // Redeem with Sec-Fetch-Site: none and no Origin even alongside a stale cookie works (redeem ignores cookies).
    const redeemed = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      origin: null,
      cookie: 'oa_session=stale-expired-token',
      headers: { 'sec-fetch-site': 'none' },
      body: { code, code_verifier: verifier, redirect_uri: REDIRECT_URI },
    });
    assert.equal(redeemed.status, 200);
    const redeemedBody = (await redeemed.json()) as { ok?: boolean; returnTo?: string };
    assert.deepEqual(redeemedBody, { ok: true, returnTo });
    const setCookie = redeemed.headers.getSetCookie().find((line) => line.startsWith('oa_session='));
    assert.ok(setCookie, 'no session cookie returned');
    const desktopCookie = setCookie.split(';')[0]!;

    // The redeemed session authenticates subsequent requests as Ada.
    const me = (await (await app.fetch('/api/open-artifacts.auth.me', { cookie: desktopCookie })).json()) as {
      principal: { kind: string; id?: string; name?: string };
    };
    assert.equal(me.principal.kind, 'user');
    assert.equal(me.principal.id, ada.user.id);
    assert.equal(me.principal.name, 'Ada');

    // Replaying the same code fails.
    const replay = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      body: { code, code_verifier: verifier, redirect_uri: REDIRECT_URI },
    });
    assert.equal(replay.status, 401);
  });

  it('redeem rejects wrong verifier (and burns the code), wrong redirect_uri, expired code, disabled user, and cross-site requests', async () => {
    const sam = await app.person('Sam');
    const issue = async () => {
      const verifier = randomToken(32);
      const challenge = await pkceChallenge(verifier);
      const state = randomToken(24);
      const form = new URLSearchParams({ redirect_uri: REDIRECT_URI, code_challenge: challenge, state, return_to: '/' });
      const res = await app.fetch(DESKTOP_SIGN_IN_PATH, {
        method: 'POST',
        cookie: sam.cookie,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
        body: form.toString(),
      });
      assert.equal(res.status, 303);
      const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
      return { code, verifier };
    };

    // Wrong verifier fails and burns the code so a retry with the right verifier also fails.
    const first = await issue();
    const badVerifier = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      body: { code: first.code, code_verifier: randomToken(32), redirect_uri: REDIRECT_URI },
    });
    assert.equal(badVerifier.status, 401);
    const retryGood = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      body: { code: first.code, code_verifier: first.verifier, redirect_uri: REDIRECT_URI },
    });
    assert.equal(retryGood.status, 401);

    // Wrong redirect_uri fails.
    const second = await issue();
    const badRedirect = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      body: { code: second.code, code_verifier: second.verifier, redirect_uri: 'http://127.0.0.1:49999/callback' },
    });
    assert.equal(badRedirect.status, 401);

    // Cross-site request to redeem is refused without burning the code.
    const third = await issue();
    const cross = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      origin: 'https://evil.example',
      headers: { 'sec-fetch-site': 'cross-site' },
      body: { code: third.code, code_verifier: third.verifier, redirect_uri: REDIRECT_URI },
    });
    assert.equal(cross.status, 403);

    // Expired code fails.
    const expiredKey = await sha256Hex(third.code);
    await app.catalog.driver.run('UPDATE plugin_kv SET expires_at = ? WHERE plugin_id = ? AND key = ?', [
      new Date(Date.now() - 1000).toISOString(),
      HOST_DESKTOP_AUTH_SCOPE,
      expiredKey,
    ]);
    const expired = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      origin: null,
      body: { code: third.code, code_verifier: third.verifier, redirect_uri: REDIRECT_URI },
    });
    assert.equal(expired.status, 401);

    // Disabled user cannot redeem.
    const disabled = await app.person('Disabled');
    const v = randomToken(32);
    const c = await pkceChallenge(v);
    const s = randomToken(24);
    const form = new URLSearchParams({ redirect_uri: REDIRECT_URI, code_challenge: c, state: s });
    const approved = await app.fetch(DESKTOP_SIGN_IN_PATH, {
      method: 'POST',
      cookie: disabled.cookie,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      body: form.toString(),
    });
    const disabledCode = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    await app.catalog.disableUser(disabled.user.id);
    const refused = await app.fetch(DESKTOP_REDEEM_PATH, {
      method: 'POST',
      body: { code: disabledCode, code_verifier: v, redirect_uri: REDIRECT_URI },
    });
    assert.equal(refused.status, 403);
  });
});
