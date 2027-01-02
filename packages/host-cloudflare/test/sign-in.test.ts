/**
 * Provider sign-in on the product Worker (`Site`): OIDC discovery, code exchange, unverified email non-linking, and
 * Cloudflare Access assertion refusal logging (once per repeated failure), exercised in-process against the Worker's
 * router and D1 catalog.
 */
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { cookiesSet, makeApp, type SiteTestApp } from './site-app-fixture.ts';

const OWNER = 'owner@corp.example';
const CLIENT = 'oa-worker-client';
const TEAM = 'https://oa-worker-test.invalid';
const AUD = 'oa-worker-aud';
const ACCESS_LINE = 'cloudflare access: assertion refused (keys: ';

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'worker-1', alg: 'RS256', use: 'sig' };

function signJwt(claims: Record<string, unknown>): string {
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: JWK.kid })}.${b64(claims)}`;
  return `${input}.${createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url')}`;
}

interface FakeIssuer {
  server: http.Server;
  origin: string;
  seen: string[];
  claims: Record<string, unknown>;
}

async function startFakeIssuer(): Promise<FakeIssuer> {
  const issuer: FakeIssuer = {
    server: null as unknown as http.Server,
    origin: '',
    seen: [],
    claims: {},
  };
  issuer.server = http.createServer((request, response) => {
    const route = (request.url ?? '').split('?')[0];
    issuer.seen.push(`${request.method} ${route}`);
    const json = (value: unknown) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const { origin } = issuer;
    if (route === '/.well-known/openid-configuration') {
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        jwks_uri: `${origin}/keys`,
      });
    }
    if (route === '/keys') return json({ keys: [JWK] });
    if (route === '/token') {
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: origin, aud: CLIENT, iat: now, exp: now + 300, ...issuer.claims };
      return json({ token_type: 'Bearer', access_token: 'at', id_token: signJwt(claims) });
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => issuer.server.listen(0, '127.0.0.1', resolve));
  const address = issuer.server.address();
  assert.ok(address && typeof address === 'object');
  issuer.origin = `http://127.0.0.1:${address.port}`;
  return issuer;
}

describe('product Worker: OIDC and Cloudflare Access sign-in', () => {
  let issuer: FakeIssuer;
  let app: SiteTestApp;

  before(async () => {
    issuer = await startFakeIssuer();
    app = await makeApp({
      env: {
        OA_OWNERS: OWNER,
        OA_SIGNUP: 'open',
        OA_ACCOUNT_LINKING: 'email',
        OA_AUTH: JSON.stringify([
          { kind: 'oidc', id: 'corp', name: 'Corp SSO', issuer: issuer.origin, clientId: CLIENT, clientSecret: 'shh' },
          { kind: 'cloudflare-access', teamDomain: TEAM, aud: AUD },
          { kind: 'owner-key' },
        ]),
      },
    });
  });

  after(async () => {
    await app?.close();
    issuer?.server.close();
  });

  const navigate = (path: string, headers: Record<string, string> = {}) =>
    app.fetch(path, {
      headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', ...headers },
    });

  async function signIn(identity: Record<string, unknown>): Promise<string> {
    const start = await navigate('/auth/oidc:corp/start');
    assert.equal(start.status, 303);
    const authorize = new URL(start.headers.get('location') ?? '');
    assert.equal(`${authorize.origin}${authorize.pathname}`, `${issuer.origin}/authorize`);
    issuer.claims = { ...identity, nonce: authorize.searchParams.get('nonce') };
    const flow = cookiesSet(start).oa_flow;
    assert.ok(flow, 'flow cookie set');

    const callback = await navigate(
      `/auth/oidc:corp/callback?code=the-code&state=${encodeURIComponent(authorize.searchParams.get('state') ?? '')}`,
      { cookie: `oa_flow=${flow}` },
    );
    assert.equal(callback.status, 303);
    const session = cookiesSet(callback).oa_session;
    assert.ok(session, 'session cookie set');
    return session;
  }

  async function principal(session: string) {
    const res = await app.fetch('/api/open-artifacts.auth.me', { headers: { cookie: `oa_session=${session}` } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { principal: { kind: string; id?: string; email?: string; siteRole?: string } };
    assert.equal(body.principal.kind, 'user');
    return body.principal;
  }

  it('OIDC: discovers the issuer, exchanges the code, verifies the ID token and signs the person in', async () => {
    const session = await signIn({ sub: 'oidc-sub-ada', email: 'ada@corp.example', email_verified: true, name: 'Ada' });
    assert.deepEqual(issuer.seen, ['GET /.well-known/openid-configuration', 'POST /token', 'GET /keys']);
    assert.equal((await principal(session)).email, 'ada@corp.example');
  });

  it("OIDC: a member's unverified email never links their session or identity to the verified owner", async () => {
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

  it('Access: a refused assertion signs nobody in and logs why once across repeated requests', async () => {
    const now = Math.floor(Date.now() / 1000);
    const assertion = signJwt({ iss: TEAM, aud: [AUD], sub: 'access-sub-bob', email: 'bob@corp.example', iat: now, exp: now + 300 });
    const ask = async () => {
      const res = await app.fetch('/api/open-artifacts.auth.me', { headers: { 'cf-access-jwt-assertion': assertion } });
      return ((await res.json()) as { principal: { kind: string } }).principal.kind;
    };
    const lines = () => app.logs.filter((line) => line.includes(ACCESS_LINE));

    assert.equal(await ask(), 'anonymous');
    assert.equal(lines().length, 1, `expected one log line: ${JSON.stringify(app.logs)}`);
    assert.equal(await ask(), 'anonymous');
    assert.equal(lines().length, 1, `still one log line across two requests: ${JSON.stringify(lines())}`);
  });
});
