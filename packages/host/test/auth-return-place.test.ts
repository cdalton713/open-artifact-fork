/**
 * The place an address names (`#preview-…`, `#page=…`) through a sign-in: what the pages on the way do with the address
 * bar's fragment. The script runs as the page sends it, on the links and fields the page marks, in a stand-in for the
 * browser; what it writes then goes back to the site, which must still take it. In Chrome: `e2e/host-sign-in-place`.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import { safeReturnTo } from '../src/core/auth/flow.ts';
import { scriptHash } from '../src/core/auth/pages.ts';
import { KEEP_PLACE_SCRIPT } from '../src/core/auth/return-place.ts';
import { makeApp, type TestApp } from './app-fixture.ts';
import { setCookies } from './auth-fixture.ts';

const KEY = 'owner-key-0123456789-abcdef';
const GITHUB = { kind: 'github', clientId: 'gh-client-id', clientSecret: 'gh-client-secret-value' };
const EN = { 'accept-language': 'en' };
let app: TestApp;

/** A plugin's sign-in button. */
const acme = { id: 'acme', apiVersion: 1, auth: { signIn: { label: 'Acme SSO', start: () => Response.redirect('https://sso.acme.test/', 302), finish: () => ({ identity: { subject: 'u' } }) } } };

before(async () => {
  app = await makeApp({ env: { OA_OWNER_KEY: KEY, OA_SIGNUP: 'open', OA_AUTH: JSON.stringify([{ kind: 'owner-key' }, GITHUB]) }, plugins: [{ plugin: acme }] });
});
after(() => app.close());

const unescape = (text: string) => text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The addresses `response`'s page marks, after its scripts ran with `hash` in the address bar; none ran: as sent. */
async function shown(response: Response, hash: string): Promise<string[]> {
  const html = await response.text();
  const marked = [...html.matchAll(/<(a|input)(?: [^>]*)? data-keep-place [^>]*?(href|value)="([^"]*)"/g)].map(([, tag, name, value]) => {
    const attributes: Record<string, string> = { [name!]: unescape(value!) };
    return { tagName: tag!.toUpperCase(), name: name!, attributes, getAttribute: (key: string) => attributes[key], setAttribute: (key: string, to: string) => void (attributes[key] = to) };
  });
  const csp = response.headers.get('content-security-policy') ?? '';
  for (const [, script] of html.matchAll(/<script>(.*?)<\/script>/gs)) {
    assert.ok(csp.includes(await scriptHash(script!)), 'the page may run its script');
    if (script !== KEEP_PLACE_SCRIPT) continue;
    vm.runInNewContext(script, { URL, location: { hash, origin: app.config.appOrigin }, document: { querySelectorAll: (selector: string) => (assert.equal(selector, '[data-keep-place]'), marked) } });
  }
  return marked.map((element) => element.attributes[element.name]!);
}

/** One of the site's own forms, posted. */
const post = (path: string, fields: Record<string, string>) =>
  app.fetch(path, { body: new URLSearchParams(fields).toString(), headers: { ...EN, 'content-type': 'application/x-www-form-urlencoded' } });

const signInPage = (returnTo: string) => app.fetch(`/auth/sign-in?return_to=${encodeURIComponent(returnTo)}`, { headers: EN });

test('the sign-in page adds the place to every way in', async () => {
  const start = (id: string) => `/auth/${encodeURIComponent(id)}/start?return_to=%2Fs%2Ftok%3Fx%3D1%23preview-Checkout`;
  assert.deepEqual(await shown(await signInPage('/s/tok?x=1'), '#preview-Checkout'), [start('github'), start('plugin:acme'), '/s/tok?x=1#preview-Checkout']);
  assert.deepEqual(await shown(await signInPage('/s/tok'), ''), ['/auth/github/start?return_to=%2Fs%2Ftok', '/auth/plugin%3Aacme/start?return_to=%2Fs%2Ftok', '/s/tok'], 'no place: as sent');
});

test('the place comes back with the person: the owner key, a wrong one first, and a redirect sign-in', async () => {
  const [github, , field] = await shown(await signInPage('/a/art_1'), '#page=2');
  const wrong = await post('/auth/owner-key', { key: 'not-the-key', return_to: field! });
  // The refused form answers at its own address, which has no fragment: the page already has the place.
  assert.deepEqual((await shown(wrong, '')).at(-1), '/a/art_1#page=2');
  const right = await post('/auth/owner-key', { key: KEY, return_to: field! });
  assert.equal(right.headers.get('location'), '/a/art_1#page=2');
  // A redirect sign-in seals it in its cookie until the provider sends the person back.
  const started = await app.fetch(github!, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
  const flow = setCookies(started).oa_flow!;
  assert.equal((JSON.parse(Buffer.from(flow.slice(0, flow.indexOf('.')), 'base64url').toString('utf8')) as { r: string }).r, '/a/art_1#page=2');
});

test('someone already signed in continues to the place', async () => {
  const ada = await app.person('Ada');
  const page = await app.fetch('/auth/sign-in?return_to=%2Fa%2Fart_1', { cookie: ada.cookie, headers: EN });
  assert.equal((await shown(page, '#page=2'))[0], '/a/art_1#page=2');
});

test('left out: the owner key, a place the address has already, and one that would lose the whole address', async () => {
  const long = `#${'a'.repeat(3000)}`;
  for (const hash of [`#key=${KEY}`, `#page=2&key=${KEY}`, '#a\\b', long]) {
    const marked = await shown(await signInPage('/a/art_1'), hash);
    assert.deepEqual(marked, ['/auth/github/start?return_to=%2Fa%2Fart_1', '/auth/plugin%3Aacme/start?return_to=%2Fa%2Fart_1', '/a/art_1'], hash.slice(0, 20));
  }
  assert.equal((await shown(await signInPage('/a/art_1#top'), '#page=2')).at(-1), '/a/art_1#top');
});

test('whatever the place holds, the site takes the address the page writes', async () => {
  // As `location.hash` gives them: the browser's own encoding of what was typed.
  for (const typed of ['#播放-首页', '#a b"c<d>`e', "#it's&x=1?y=/..//evil.example", '#//evil.example/', '#%5Cevil', '#\u0001\t\u007f']) {
    const { hash } = new URL(`http://x/${typed}`);
    const to = (await shown(await signInPage('/a/art_1'), hash)).at(-1)!;
    assert.equal(to, `/a/art_1${hash}`, typed);
    assert.equal(safeReturnTo(to, app.config), to, typed);
  }
  // At the longest the site takes, and one more.
  const room = 2048 - '/a/art_1'.length;
  for (const [length, kept] of [[room, true], [room + 1, false]] as const) {
    const to = (await shown(await signInPage('/a/art_1'), `#${'a'.repeat(length - 1)}`)).at(-1)!;
    assert.equal(to.includes('#'), kept, String(length));
    assert.match(safeReturnTo(to, app.config), /^\/a\/art_1/);
  }
});

test('a page whose fragment is not of the address to come back to leaves it alone', async () => {
  // A provider that refused: the browser is at its callback, with whatever fragment the provider left there.
  const navigation = { ...EN, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const callback = await app.fetch('/auth/github/callback?error=access_denied', { headers: navigation });
  assert.ok(callback.status >= 400);
  assert.equal((await shown(callback, '#_=_')).at(-1), '/');
});

test('an invitation’s “Sign in instead”, and “Switch account” where it is not shared with you, keep the place', async () => {
  const bea = await app.person('Bea');
  const eve = await app.person('Eve');
  const board = await app.artifact(bea.user, { title: 'Retro', generalAccess: 'link' });
  const { token } = await app.catalog.createLink(board.id, 'viewer', { enabled: true });
  assert.deepEqual(await shown(await app.fetch(`/s/${token}`, { headers: EN }), '#page=2'), [`/auth/sign-in?return_to=%2Fs%2F${token}%23page%3D2`]);

  // Signed in as someone who may not open it: signing out goes on to the sign-in page, which comes back to the place.
  const refused = await app.fetch(`/a/${board.id}`, { cookie: eve.cookie, headers: EN });
  assert.equal(refused.status, 403);
  const [switchTo] = await shown(refused, '#page=2');
  assert.equal(switchTo, `/auth/sign-in?return_to=%2Fa%2F${board.id}%23page%3D2`);
  const signedOut = await post('/auth/sign-out', { return_to: switchTo! });
  assert.equal(signedOut.headers.get('location'), switchTo);
});
