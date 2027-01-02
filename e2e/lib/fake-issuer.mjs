// An OIDC sign-in service on 127.0.0.1 for the suites with more than one account on a site: whoever `issuer.person` is
// signs in, at once and without a question. `authOf(issuer)` is its entry of the site's `OA_AUTH`.
import { createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';

const CLIENT = 'oa-e2e-client';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e-1', alg: 'RS256', use: 'sig' };

export function signJwt(claims) {
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: JWK.kid })}.${b64(claims)}`;
  return `${input}.${createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url')}`;
}

/**
 * Discovery, keys, an authorization address that goes straight back with a code, and a token endpoint for `person`
 * (`{ sub, email, email_verified, name }`). `nonce` is the one of the sign-in under way: set by a visit to the
 * authorization address, or by a test that makes the callback itself. `seen`: the requests, oldest first.
 */
export async function startIssuer() {
  const issuer = { seen: [], person: {}, nonce: undefined, origin: '', close: () => server.close() };
  const server = http.createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', issuer.origin);
    issuer.seen.push(`${request.method} ${pathname}`);
    const json = value => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const { origin } = issuer;
    if (pathname === '/.well-known/openid-configuration') return json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, jwks_uri: `${origin}/keys` });
    if (pathname === '/keys') return json({ keys: [JWK] });
    if (pathname === '/authorize') {
      issuer.nonce = searchParams.get('nonce');
      const back = new URL(searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'the-code');
      back.searchParams.set('state', searchParams.get('state'));
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (pathname === '/token') {
      const now = Math.floor(Date.now() / 1000);
      return json({ token_type: 'Bearer', access_token: 'at', id_token: signJwt({ iss: origin, aud: CLIENT, iat: now, exp: now + 300, ...issuer.person, nonce: issuer.nonce }) });
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  issuer.origin = `http://127.0.0.1:${server.address().port}`;
  return issuer;
}

export const authOf = issuer => ({ kind: 'oidc', id: 'corp', name: 'Corp SSO', issuer: issuer.origin, clientId: CLIENT, clientSecret: 'shh' });
