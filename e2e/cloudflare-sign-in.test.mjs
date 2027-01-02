// End-to-end test of signing in through a provider on the product Worker (`packages/host-cloudflare`,
// `deploy/cloudflare/wrangler.jsonc`) under `wrangler dev`: the providers' requests go out through workerd's own
// `fetch`, which refuses options Node's accepts (issue #137: `redirect: 'error'` made every provider sign-in fail on
// Cloudflare, while the host's unit tests, on Node, all passed).
//
// OIDC, against an issuer on 127.0.0.1 (a local issuer may be http): the start goes to its authorization address, the
// callback trades the code at its token endpoint, checks the ID token with its keys, and signs the person in.
// Cloudflare Access, with a team domain that does not resolve (`.invalid`, so nothing goes to Cloudflare): the
// assertion signs nobody in, and the Worker's log says why, once for two requests.
//
// No browser. Skipped (with the reason) when deploy/cloudflare has no node_modules.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { buildWorkers, freePort, startWrangler, wranglerMissing } from './lib/cloudflare.mjs';
import { authOf, signJwt, startIssuer } from './lib/fake-issuer.mjs';
import { until } from './lib/http.mjs';
import { removeTmp, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const OWNER_KEY = `owner-${randomBytes(12).toString('hex')}`;
const OWNER = 'owner@corp.example';
const SIGNING_KEY = randomBytes(32).toString('hex');
const TEAM = 'https://oa-e2e.invalid';
const AUD = 'oa-e2e-aud';
const ACCESS_LINE = 'cloudflare access: assertion refused (keys: ';

/** A top-level visit, as a browser makes it (Node's fetch sends `Sec-Fetch-Mode: cors` itself; sign-in refuses that). */
function visit(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', ...headers } }, response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode, location: response.headers.location ?? '', cookies: response.headers['set-cookie'] ?? [], text }));
      })
      .on('error', reject);
  });
}
const cookieOf = (answer, name) =>
  answer.cookies
    .map(line => line.split(';')[0])
    .find(pair => pair.startsWith(`${name}=`))
    ?.slice(name.length + 1);

describe('cloudflare: signing in through OIDC and Cloudflare Access on workerd', { skip: wranglerMissing() }, () => {
  const ctx = {};

  before(async () => {
    buildWorkers();
    ctx.issuer = await startIssuer();
    ctx.state = tmpDir('cloudflare-sign-in');
    ctx.port = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;
    ctx.server = await startWrangler({
      port: ctx.port,
      state: ctx.state,
      vars: {
        OA_APP_ORIGIN: ctx.app,
        OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${ctx.port}`,
        OA_SIGNING_KEYS: SIGNING_KEY,
        OA_OWNER_KEY: OWNER_KEY,
        OA_OWNERS: OWNER,
        OA_SIGNUP: 'open',
        OA_ACCOUNT_LINKING: 'email',
        OA_AUTH: JSON.stringify([
          authOf(ctx.issuer),
          { kind: 'cloudflare-access', teamDomain: TEAM, aud: AUD },
          { kind: 'owner-key' },
        ]),
      },
      ready: async origin => (await fetch(`${origin}/__open-artifacts/health`)).status === 200,
    });
  });

  after(async () => {
    await ctx.server?.stop();
    ctx.issuer?.close();
    removeTmp();
  });

  async function signIn(identity) {
    const { app, issuer } = ctx;
    const start = await visit(`${app}/auth/oidc:corp/start`);
    assert.equal(start.status, 303, `the start goes to the issuer (the Worker's log: ${ctx.server.log().split('\n').filter(l => /sign-in refused/.test(l)).join(' | ')})`);
    const authorize = new URL(start.location);
    assert.equal(`${authorize.origin}${authorize.pathname}`, `${issuer.origin}/authorize`);
    Object.assign(issuer, { person: identity, nonce: authorize.searchParams.get('nonce') });
    const flow = cookieOf(start, 'oa_flow');
    assert.ok(flow, 'the flow cookie is set');

    const callback = await visit(`${app}/auth/oidc:corp/callback?code=the-code&state=${encodeURIComponent(authorize.searchParams.get('state'))}`, { cookie: `oa_flow=${flow}` });
    const session = cookieOf(callback, 'oa_session');
    assert.equal(callback.status, 303, callback.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));
    assert.ok(session, 'a session cookie is set');
    return session;
  }

  async function principal(session) {
    const me = await (await fetch(`${ctx.app}/api/open-artifacts.auth.me`, { headers: { cookie: `oa_session=${session}` } })).json();
    assert.equal(me.principal.kind, 'user');
    return me.principal;
  }

  it('OIDC: the start reaches the issuer, the callback trades the code and signs the person in', T, async () => {
    const session = await signIn({ sub: 'oidc-sub-ada', email: 'ada@corp.example', email_verified: true, name: 'Ada' });
    assert.deepEqual(ctx.issuer.seen, ['GET /.well-known/openid-configuration', 'POST /token', 'GET /keys']);
    assert.equal((await principal(session)).email, 'ada@corp.example');
  });

  it("OIDC: a member's unverified address never links their session or identity to the verified owner", T, async () => {
    const member = { sub: 'oidc-sub-member', email: OWNER, email_verified: false, name: 'Member' };
    const session = await signIn(member);
    const before = await principal(session);
    assert.equal(before.siteRole, 'member');

    const owner = await principal(await signIn({ sub: 'oidc-sub-owner', email: OWNER, email_verified: true, name: 'Owner' }));
    assert.notEqual(owner.id, before.id);
    assert.equal(owner.email, OWNER);
    assert.equal(owner.siteRole, 'admin');

    const after = await principal(session);
    assert.equal(after.id, before.id);
    assert.equal(after.siteRole, 'member');
    assert.equal(after.email, undefined);
    assert.deepEqual(await principal(await signIn(member)), after);
  });

  it("Access: a refused assertion signs nobody in and the Worker's log says why, once for two requests", T, async () => {
    const { app, server } = ctx;
    const now = Math.floor(Date.now() / 1000);
    const assertion = signJwt({ iss: TEAM, aud: [AUD], sub: 'access-sub-bob', email: 'bob@corp.example', iat: now, exp: now + 300 });
    const ask = async () => (await (await fetch(`${app}/api/open-artifacts.auth.me`, { headers: { 'cf-access-jwt-assertion': assertion } })).json()).principal.kind;
    const lines = () => server.log().split('\n').filter(line => line.includes(ACCESS_LINE));

    assert.equal(await ask(), 'anonymous', 'the team keys cannot be fetched: nobody is signed in');
    assert.ok(await until(() => lines().length > 0, 15000), `the refusal is in the Worker's log:\n${server.log().slice(-2000)}`);
    assert.equal(await ask(), 'anonymous');
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(lines().length, 1, `one line for two requests:\n${lines().join('\n')}`);
  });
});
