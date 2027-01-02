/**
 * `return_to` cannot leave the app origin: the function itself, over a table of hostile values and over generated
 * ones, and every route that redirects to it or prints it in a link (the owner-key sign-in, the redirect sign-in's
 * start and callback, the sign-in page's Continue link, sign-out).
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { safeReturnTo } from '../src/core/auth/flow.ts';
import { form, makeHost, setCookies, type TestHost } from './auth-fixture.ts';

const KEY = 'owner-key-0123456789-abcdef';
const EVIL = 'evil.example';
let host: TestHost;

before(async () => {
  host = await makeHost({ OA_OWNER_KEY: KEY, OA_SIGNUP: 'open', OA_AUTH: JSON.stringify([{ kind: 'owner-key' }, { kind: 'github', clientId: 'gh-client-id', clientSecret: 'gh-client-secret-value' }]) });
});
after(() => host.close());

/**
 * Fails unless a browser on the app origin that is sent to `location` stays there. Told two ways: by the text (one
 * leading `/`, no backslash, no control character, which is what a browser reads as a path of the page's own host),
 * and by resolving it as a browser resolves a `Location` or an `href`.
 */
function assertStays(location: string, from: string): void {
  const label = `${JSON.stringify(from)} -> ${JSON.stringify(location)}`;
  assert.ok(location.startsWith('/'), `not a path: ${label}`);
  assert.ok(!/^\/[/\\]/.test(location), `names another host: ${label}`);
  assert.ok(!location.includes('\\'), `holds a backslash: ${label}`);
  assert.ok(!/[\u0000-\u001f\u007f]/.test(location), `holds a control character: ${label}`);
  assert.ok(location.length <= 2048, `too long: ${label}`);
  const resolved = new URL(location, host.config.appOrigin);
  assert.equal(resolved.origin, host.config.appOrigin, label);
  assert.ok(!resolved.host.includes(EVIL), label);
}

/** Values that try to leave: each must come out on the app origin, and the same when checked again. */
const HOSTILE: string[] = [
  // Dot segments that resolve to a path starting with two slashes.
  `/.//${EVIL}/x`,
  `/..//${EVIL}`,
  `/a/..//${EVIL}/x`,
  `/%2e//${EVIL}`,
  `/%2E//${EVIL}/x`,
  `/%2e%2e//${EVIL}/x`,
  `/.%2e//${EVIL}/x`,
  `/%2e.//${EVIL}/x`,
  `/a/b/../..//${EVIL}/x`,
  `/a/%2e%2e//${EVIL}/x`,
  `/././/${EVIL}/x`,
  `/.//${EVIL}/x?next=1#frag`,
  `/a/..//${EVIL}?x=1`,
  `/..//${EVIL}#x`,
  `/.///${EVIL}/x`,
  `/./..//./${EVIL}`,
  // Two slashes, a backslash, a scheme, no leading slash.
  `//${EVIL}/x`,
  `///${EVIL}/x`,
  `/\\${EVIL}`,
  `/\\/${EVIL}`,
  `\\\\${EVIL}`,
  `/.\\/${EVIL}`,
  `/./\\${EVIL}`,
  `/a/..\\/${EVIL}`,
  `/x?y=\\`,
  `/x#\\${EVIL}`,
  `https://${EVIL}/`,
  `HTTPS://${EVIL}/`,
  `http://localhost:4900.${EVIL}/`,
  `http://localhost:4900@${EVIL}/`,
  'javascript:alert(1)',
  'data:text/html,x',
  EVIL,
  `.//${EVIL}`,
  `?x=//${EVIL}`,
  ` //${EVIL}`,
  // Tabs and newlines, which a browser drops, and other control characters.
  `/\t/${EVIL}`,
  `/\n/${EVIL}`,
  `/\r/${EVIL}`,
  `/.\t//${EVIL}`,
  `/.\n//${EVIL}/x`,
  `/\r\nSet-Cookie:x=1`,
  '/\nx',
  `/\u0000/${EVIL}`,
  `/\u007f/${EVIL}`,
  // Encoded: these stay encoded and so stay a path, but must not turn into anything else.
  '/%0d%0aSet-Cookie:x',
  `/%2f%2f${EVIL}`,
  `/%2F/${EVIL}`,
  `/%5c${EVIL}`,
  `/%5C%5C${EVIL}`,
  `/%09/${EVIL}`,
  `/.%00//${EVIL}`,
  `/%252e//${EVIL}`,
  // Long values: over the limit as given, and over it only once resolved (each `é` becomes six characters).
  `/${'a'.repeat(4000)}`,
  `/.//${EVIL}/${'a'.repeat(4000)}`,
  `/${'é'.repeat(400)}`,
  `/x?${'é'.repeat(2000)}`,
  `/x#${'é'.repeat(2040)}`,
];

test('return_to: a hostile value never leaves the app origin, and checking twice is checking once', () => {
  for (const value of HOSTILE) {
    const once = safeReturnTo(value, host.config);
    assertStays(once, value);
    assert.equal(safeReturnTo(once, host.config), once, `not the same when checked again: ${JSON.stringify(value)} -> ${JSON.stringify(once)}`);
  }
});

test('return_to: a value that resolves to another host is refused whole', () => {
  for (const value of [`/.//${EVIL}/x`, `/..//${EVIL}`, `/a/..//${EVIL}/x`, `/%2e//${EVIL}`, `/%2e%2e//${EVIL}/x?y=1#z`, `//${EVIL}/x`, `/\\${EVIL}`, `https://${EVIL}/`, `/\t/${EVIL}`, `/x?y=\\`]) {
    assert.equal(safeReturnTo(value, host.config), '/', value);
  }
  assert.equal(safeReturnTo(`/${'a'.repeat(4000)}`, host.config), '/');
  assert.equal(safeReturnTo(`/${'é'.repeat(400)}`, host.config), '/', 'over the limit once resolved');
  assert.equal(safeReturnTo(null, host.config), '/');
  assert.equal(safeReturnTo(undefined, host.config), '/');
  assert.equal(safeReturnTo('', host.config), '/');
});

test('return_to: an ordinary path passes through unchanged', () => {
  const ordinary = [
    '/',
    '/a/art_1',
    '/a/art_1?x=1#y',
    '/a/art_1?tab=share&next=%2Fa%2Fart_2',
    '/s/abc-DEF_123',
    '/t/poll-kit',
    '/link/device?user_code=ABCD-EFGH',
    '/oauth/authorize?client_id=x&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&state=s',
    '/auth/sign-in?return_to=%2Fa%2Fart_1',
    '/a//b',
    '/a/b/',
    '/x?next=//elsewhere.example/y',
    '/x#//elsewhere.example',
    '/x?u=https://elsewhere.example/',
    '/%E4%BD%A0%E5%A5%BD?q=%E5%A5%BD',
    '/a%20b?c=d%20e',
    '/a.b/c..d/.e',
    `/${'a'.repeat(2047)}`,
  ];
  for (const path of ordinary) {
    assert.equal(safeReturnTo(path, host.config), path, path);
    assertStays(path, path);
  }
  // Resolved, not copied: dot segments go, and what a URL cannot hold is encoded. The result is still a path here.
  assert.equal(safeReturnTo('/a/./b/../c', host.config), '/a/c');
  assert.equal(safeReturnTo('/a b?c d#e f', host.config), '/a%20b?c%20d#e%20f');
  assert.equal(safeReturnTo('/你好', host.config), '/%E4%BD%A0%E5%A5%BD');
});

test('return_to: generated values of hostile pieces stay on the app origin', () => {
  const pieces = ['/', '/', '//', '.', '..', '%2e', '%2E', '%2f', '%5c', '\\', '\t', '\n', ' ', '?', '#', '@', ':', ';', 'a', EVIL, 'https:', '%', '%25', 'é', '\u0000'];
  // A small fixed generator, so a failure names a value that fails again.
  let seed = 0x2f6e2b1;
  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < 20000; i++) {
    let value = i % 4 === 0 ? '' : '/';
    for (let n = 1 + (next() % 8); n > 0; n--) value += pieces[next() % pieces.length]!;
    const once = safeReturnTo(value, host.config);
    assertStays(once, value);
    assert.equal(safeReturnTo(once, host.config), once, `not the same when checked again: ${JSON.stringify(value)} -> ${JSON.stringify(once)}`);
  }
});

/** Hostile values for the routes: the ones a single check let through, and the plain ones. */
const ROUTE_HOSTILE = [`/.//${EVIL}/x`, `/..//${EVIL}`, `/a/..//${EVIL}/x`, `/%2e//${EVIL}`, `/%2e%2e//${EVIL}/x?y=1#z`, `//${EVIL}/x`, `/\\${EVIL}`, `https://${EVIL}/`, `/\t/${EVIL}`];

test('the owner-key sign-in redirects to the site itself for a hostile return_to', async () => {
  for (const bad of ROUTE_HOSTILE) {
    const response = await host.fetch('/auth/owner-key', form({ key: KEY, return_to: bad }, host.config.appOrigin));
    assert.equal(response.status, 303, bad);
    assert.ok(setCookies(response).oa_session, `signed in: ${bad}`);
    assert.equal(response.headers.get('location'), '/', bad);
  }
  const ok = await host.fetch('/auth/owner-key', form({ key: KEY, return_to: '/a/art_1?x=1#y' }, host.config.appOrigin));
  assert.equal(ok.headers.get('location'), '/a/art_1?x=1#y');
});

test('a wrong key shows the sign-in page again, with no hostile return_to in it', async () => {
  const other = await makeHost({ OA_OWNER_KEY: KEY });
  try {
    const response = await other.fetch('/auth/owner-key', form({ key: 'wrong-key-0123456789-abcdef', return_to: `/.//${EVIL}/x` }, other.config.appOrigin));
    assert.equal(response.status, 401);
    const html = await response.text();
    assert.ok(!html.includes(EVIL), html);
    assert.match(html, /name="return_to" value="\/"/);
  } finally {
    await other.close();
  }
});

test('the sign-in page links only to the site itself for a hostile return_to', async () => {
  const signedIn = await host.fetch('/auth/owner-key', form({ key: KEY }, host.config.appOrigin));
  const cookies = { oa_session: encodeURIComponent(setCookies(signedIn).oa_session!) };
  for (const bad of ROUTE_HOSTILE) {
    // Signed in, the page offers "Continue" to return_to; signed out, the form and the provider links carry it.
    for (const jar of [cookies, {}]) {
      const response = await host.fetch(`/auth/sign-in?return_to=${encodeURIComponent(bad)}`, { cookies: jar, headers: { 'accept-language': 'en' } });
      assert.equal(response.status, 200, bad);
      const html = await response.text();
      assert.ok(!html.includes(EVIL), `${bad}: ${html}`);
      assert.match(html, /name="return_to" value="\/"/, bad);
      assert.match(html, /href="\/auth\/github\/start\?return_to=%2F"/, bad);
      for (const [, href] of html.matchAll(/href="([^"]*)"/g)) assertStays(href!, bad);
    }
    const page = await (await host.fetch(`/auth/sign-in?return_to=${encodeURIComponent(bad)}`, { cookies, headers: { 'accept-language': 'en' } })).text();
    assert.match(page, /<a class="button secondary"[^>]* href="\/">Continue<\/a>/, bad);
  }
});

test('a redirect sign-in starts and remembers only the site itself for a hostile return_to', async () => {
  const navigation = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  for (const bad of ROUTE_HOSTILE) {
    const ownerKey = await host.fetch(`/auth/owner-key/start?return_to=${encodeURIComponent(bad)}`, { headers: navigation });
    assert.equal(ownerKey.status, 303, bad);
    assert.equal(ownerKey.headers.get('location'), '/auth/sign-in?return_to=%2F', bad);
    const github = await host.fetch(`/auth/github/start?return_to=${encodeURIComponent(bad)}`, { headers: navigation });
    assert.equal(github.status, 303, bad);
    // The flow cookie carries where to go afterwards: its payload is base64url JSON before the signature.
    const flow = setCookies(github).oa_flow!;
    const state = JSON.parse(Buffer.from(flow.slice(0, flow.indexOf('.')), 'base64url').toString('utf8')) as { r: string };
    assert.equal(state.r, '/', bad);
  }
});

test('sign-out redirects to the site itself for a hostile return_to', async () => {
  for (const bad of ROUTE_HOSTILE) {
    const response = await host.fetch('/auth/sign-out', form({ return_to: bad }, host.config.appOrigin));
    assert.equal(response.status, 303, bad);
    assert.equal(response.headers.get('location'), '/', bad);
  }
  const ok = await host.fetch('/auth/sign-out', form({ return_to: '/auth/sign-in?return_to=%2Fa%2Fart_1' }, host.config.appOrigin));
  assert.equal(ok.headers.get('location'), '/auth/sign-in?return_to=%2Fa%2Fart_1');
  const none = await host.fetch('/auth/sign-out', form({}, host.config.appOrigin));
  assert.equal(none.headers.get('location'), '/auth/sign-in');
});
