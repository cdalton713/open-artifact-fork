import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConfigError, parseConfig, signInMethodsProblem } from '../src/core/config.ts';
import { dataDirOf } from '../src/node/env.ts';

const KEY = 'k'.repeat(32);

function fails(env: Record<string, string>, variable: string, pattern?: RegExp): void {
  assert.throws(
    () => parseConfig({ OA_SIGNING_KEYS: KEY, ...env }),
    (error: unknown) => error instanceof ConfigError && error.variable === variable && error.message.startsWith(`${variable}:`) && (!pattern || pattern.test(error.message)),
  );
}

test('defaults', () => {
  assert.deepEqual(parseConfig({ OA_SIGNING_KEYS: KEY }), {
    appOrigin: 'http://localhost:4900',
    contentOrigin: 'http://{id}.content.localhost:4900',
    signingKeys: [KEY],
    auth: [{ kind: 'owner-key' }],
    accountLinking: 'email',
    owners: [],
    signup: 'invite',
    linkMaxRole: 'editor',
    publicAccess: true,
    guests: true,
    sharePeople: ['email', 'domain', 'group'],
    typesPublish: 'admins',
    sample: { mode: 'viewer-key' },
    media: { mode: 'viewer-key' },
  });
});

test('every variable is read and normalised', () => {
  const config = parseConfig({
    OA_APP_ORIGIN: 'https://Artifacts.Example.com/',
    OA_CONTENT_ORIGIN: 'https://{id}.oa-content.example.net',
    OA_SIGNING_KEYS: ` ${KEY}, ${'b'.repeat(40)} `,
    OA_AUTH: JSON.stringify([{ kind: 'oidc', id: 'google', name: 'Google', issuer: 'https://accounts.google.com', clientId: 'c', scopes: ['openid'] }, { kind: 'github', clientId: 'g', clientSecret: 's' }]),
    OA_OWNERS: 'Ada@Example.com, bo@example.com',
    OA_SIGNUP: 'domain:Example.com',
    OA_LINK_MAX_ROLE: 'commenter',
    OA_PUBLIC_ACCESS: 'false',
    OA_GUESTS: 'off',
  });
  assert.equal(config.appOrigin, 'https://artifacts.example.com');
  assert.equal(config.contentOrigin, 'https://{id}.oa-content.example.net');
  assert.deepEqual(config.signingKeys, [KEY, 'b'.repeat(40)]);
  assert.equal(config.auth.length, 2);
  assert.deepEqual(config.owners, ['ada@example.com', 'bo@example.com']);
  assert.equal(config.signup, 'domain:example.com');
  assert.equal(config.linkMaxRole, 'commenter');
  assert.equal(config.publicAccess, false);
  assert.equal(config.guests, false);
});

test('OA_GUESTS: true or false, named when it is neither', () => {
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_GUESTS: 'true' }).guests, true);
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_GUESTS: '0' }).guests, false);
  fails({ OA_GUESTS: 'maybe' }, 'OA_GUESTS', /true or false/);
});

test('OA_SHARE_PEOPLE: a comma list of email, domain and group; empty or none is nobody; anything else names it', () => {
  const people = (text?: string) => parseConfig({ OA_SIGNING_KEYS: KEY, ...(text !== undefined ? { OA_SHARE_PEOPLE: text } : {}) }).sharePeople;
  assert.deepEqual(people(), ['email', 'domain', 'group']);
  assert.deepEqual(people('email'), ['email']);
  assert.deepEqual(people(' Group , email,email '), ['email', 'group'], 'listed once, in the usual order, case ignored');
  assert.deepEqual(people('domain,group,email'), ['email', 'domain', 'group']);
  assert.deepEqual(people(''), []);
  assert.deepEqual(people('  '), []);
  assert.deepEqual(people('none'), []);
  assert.deepEqual(people('NONE'), []);
  fails({ OA_SHARE_PEOPLE: 'emails' }, 'OA_SHARE_PEOPLE', /"emails"/);
  fails({ OA_SHARE_PEOPLE: 'email,user' }, 'OA_SHARE_PEOPLE', /"user"/);
  fails({ OA_SHARE_PEOPLE: 'none,email' }, 'OA_SHARE_PEOPLE', /"none"/);
});

test('OA_TEST_PAGE_TTL_SECONDS only shortens the life of a page address', () => {
  const ttl = (text: string) => parseConfig({ OA_SIGNING_KEYS: KEY, OA_TEST_PAGE_TTL_SECONDS: text }).pageTtlSeconds;
  assert.deepEqual([ttl(''), ttl('5'), ttl('43200')], [undefined, 5, 43200]);
  for (const bad of ['0', '-1', '1.5', 'soon', '43201']) fails({ OA_TEST_PAGE_TTL_SECONDS: bad }, 'OA_TEST_PAGE_TTL_SECONDS');
});

test('OA_FRAME_ANCESTORS accepts only explicit portal origins and never a content or page host', () => {
  const base = { OA_SIGNING_KEYS: KEY, OA_CONTENT_ORIGIN: 'https://{id}-oa.content.example.net' };
  const parsed = (text: string) => parseConfig({ ...base, OA_FRAME_ANCESTORS: text }).frameAncestors;
  assert.equal(parsed('  '), undefined);
  assert.deepEqual(parsed(' https://Portal.Example.com:443/, https://portal.example.com, https://ops.example.com:9443 '), [
    'https://portal.example.com', 'https://ops.example.com:9443',
  ]);
  assert.deepEqual(parsed('http://portal.oa.localhost:9001,http://127.0.0.1:4000'), ['http://portal.oa.localhost:9001', 'http://127.0.0.1:4000']);
  for (const invalid of [
    '*', "'self'", 'https:', 'https://*.example.com', 'https://example.com:*', 'https://portal.example.com:',
    'http://portal.example.com', 'http://192.168.1.2', 'https://user:pw@example.com', 'https://@example.com',
    'https://example.com/portal', 'https://example.com/foo/..', 'https://example.com?', 'https://example.com#',
    'https://example.com;script-src', 'https://example.com https://other.example.com', 'https://example.com\\',
    'https://exa\nmple.com', 'https://example.com\r\n', 'https://%2a.example.com', 'https://127.0.0.1:65536', '',
    'https://art-abc-oa.content.example.net', 'https://art-abc--aaaaaaaaaaaaaaaaaaaaaaaa-oa.content.example.net:8443',
  ]) {
    fails({ ...base, OA_ALLOW_HTTP: 'true', OA_FRAME_ANCESTORS: `https://good.example.com,${invalid}` }, 'OA_FRAME_ANCESTORS');
  }
  fails({ OA_FRAME_ANCESTORS: 'http://art-abc.content.localhost:4900' }, 'OA_FRAME_ANCESTORS');
});

test('OA_PAGE_CDN_ORIGINS: https origins, by commas or spaces, lower case and once; anything else names it', () => {
  const base = { OA_SIGNING_KEYS: KEY };
  assert.equal(parseConfig(base).pageCdnOrigins, undefined);
  assert.equal(parseConfig({ ...base, OA_PAGE_CDN_ORIGINS: ' ' }).pageCdnOrigins, undefined);
  assert.deepEqual(parseConfig({ ...base, OA_PAGE_CDN_ORIGINS: 'https://cdn.jsdelivr.net, https://CDNJS.cloudflare.com/ https://cdn.jsdelivr.net' }).pageCdnOrigins, [
    'https://cdn.jsdelivr.net',
    'https://cdnjs.cloudflare.com',
  ]);
  for (const bad of ['http://cdn.example.com', 'https://cdn.jsdelivr.net/npm/', 'https://*.example.com', 'cdn.jsdelivr.net', 'https:']) {
    assert.throws(() => parseConfig({ ...base, OA_PAGE_CDN_ORIGINS: bad }), /OA_PAGE_CDN_ORIGINS/, bad);
  }
});

test('signing keys are required and long enough', () => {
  assert.throws(() => parseConfig({}), (e: unknown) => e instanceof ConfigError && e.variable === 'OA_SIGNING_KEYS');
  fails({ OA_SIGNING_KEYS: ' , ' }, 'OA_SIGNING_KEYS');
  fails({ OA_SIGNING_KEYS: 'short' }, 'OA_SIGNING_KEYS', /32/);
});

test('origins: https unless local, origin only, a URL', () => {
  fails({ OA_APP_ORIGIN: 'http://artifacts.example.com' }, 'OA_APP_ORIGIN', /https/);
  fails({ OA_APP_ORIGIN: 'https://artifacts.example.com/app' }, 'OA_APP_ORIGIN', /origin only/);
  fails({ OA_APP_ORIGIN: 'not a url' }, 'OA_APP_ORIGIN');
  fails({ OA_APP_ORIGIN: 'ftp://example.com' }, 'OA_APP_ORIGIN');
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_APP_ORIGIN: 'http://127.0.0.1:4900', OA_CONTENT_ORIGIN: 'http://{id}.content.localhost:4900' }).appOrigin, 'http://127.0.0.1:4900');
  fails({ OA_CONTENT_ORIGIN: 'http://{id}.content.example.net', OA_APP_ORIGIN: 'https://a.example.com' }, 'OA_CONTENT_ORIGIN', /https/);
});

test('the content origin needs {id} once, as the first label', () => {
  fails({ OA_CONTENT_ORIGIN: 'https://content.example.net' }, 'OA_CONTENT_ORIGIN', /\{id\}/);
  fails({ OA_CONTENT_ORIGIN: 'https://{id}.{id}.example.net' }, 'OA_CONTENT_ORIGIN', /once/);
  fails({ OA_CONTENT_ORIGIN: 'https://x-{id}.example.net' }, 'OA_CONTENT_ORIGIN', /first label/);
  fails({ OA_CONTENT_ORIGIN: 'https://{id}.example.net/path' }, 'OA_CONTENT_ORIGIN');
});

test('the content origin may give {id} a fixed suffix in its label: a dash, letters and digits, up to 8 characters', () => {
  const content = (origin: string) => parseConfig({ OA_SIGNING_KEYS: KEY, OA_APP_ORIGIN: 'https://oa.example.net', OA_CONTENT_ORIGIN: origin }).contentOrigin;
  assert.equal(content('https://{id}-oa.example.com'), 'https://{id}-oa.example.com');
  assert.equal(content('https://{id}-OA.Example.com/'), 'https://{id}-oa.example.com');
  assert.equal(content('https://{id}-art-2.example.com'), 'https://{id}-art-2.example.com');
  assert.equal(content('https://{id}-1234567.example.com'), 'https://{id}-1234567.example.com', '8 characters');
  fails({ OA_CONTENT_ORIGIN: 'https://{id}-12345678.example.com' }, 'OA_CONTENT_ORIGIN', /at most 8 characters/);
  for (const origin of ['https://{id}oa.example.com', 'https://{id}--oa.example.com', 'https://{id}-oa-.example.com', 'https://{id}-.example.com', 'https://{id}_oa.example.com']) {
    fails({ OA_CONTENT_ORIGIN: origin }, 'OA_CONTENT_ORIGIN', /first label/);
  }
});

test('app and content origins must be different sites', () => {
  fails({ OA_APP_ORIGIN: 'https://artifacts.example.com', OA_CONTENT_ORIGIN: 'https://{id}.content.example.com' }, 'OA_CONTENT_ORIGIN', /different site/);
  fails({ OA_APP_ORIGIN: 'https://a.example.co.uk', OA_CONTENT_ORIGIN: 'https://{id}.b.example.co.uk' }, 'OA_CONTENT_ORIGIN', /different site/);
  assert.ok(parseConfig({ OA_SIGNING_KEYS: KEY, OA_APP_ORIGIN: 'https://a.example.co.uk', OA_CONTENT_ORIGIN: 'https://{id}.other.co.uk' }));
});

test('OA_AUTH, OA_OWNERS, OA_SIGNUP, OA_LINK_MAX_ROLE and OA_PUBLIC_ACCESS are validated', () => {
  fails({ OA_AUTH: 'nope' }, 'OA_AUTH', /JSON/);
  fails({ OA_AUTH: '{}' }, 'OA_AUTH', /array/);
  fails({ OA_AUTH: '[{"kind":"saml"}]' }, 'OA_AUTH', /unknown kind/);
  fails({ OA_AUTH: '[{"kind":"github","clientId":"x"}]' }, 'OA_AUTH', /clientSecret/);
  fails({ OA_AUTH: '[{"kind":"oidc","id":"g","name":"G","issuer":"http://idp.example.com","clientId":"c"}]' }, 'OA_AUTH', /issuer/);
  fails({ OA_AUTH: '[{"kind":"owner-key"},{"kind":"owner-key"}]' }, 'OA_AUTH', /repeats/);
  fails({ OA_OWNERS: 'not-an-email' }, 'OA_OWNERS');
  fails({ OA_SIGNUP: 'everyone' }, 'OA_SIGNUP');
  fails({ OA_SIGNUP: 'domain:' }, 'OA_SIGNUP');
  fails({ OA_LINK_MAX_ROLE: 'owner' }, 'OA_LINK_MAX_ROLE');
  fails({ OA_PUBLIC_ACCESS: 'maybe' }, 'OA_PUBLIC_ACCESS');
});

test('OA_AUTH=[]: no built-in sign-in, so no owner key needed; a site needs a plugin that signs people in', () => {
  const config = parseConfig({ OA_SIGNING_KEYS: KEY, OA_AUTH: ' [] ' });
  assert.deepEqual(config.auth, []);
  assert.equal(config.ownerKey, undefined);
  assert.match(signInMethodsProblem(config, undefined) ?? '', /no plugin that runs offers auth\.signIn or auth\.authenticate/);
  assert.match(signInMethodsProblem(config, { hasSignIn: false, hasAuthenticate: false }) ?? '', /nobody could sign in/);
  assert.equal(signInMethodsProblem(config, { hasSignIn: true, hasAuthenticate: false }), null);
  assert.equal(signInMethodsProblem(config, { hasSignIn: false, hasAuthenticate: true }), null);
  // With any built-in method the plugins are not asked.
  assert.equal(signInMethodsProblem(parseConfig({ OA_SIGNING_KEYS: KEY }), undefined), null);
});

test('OA_ACCOUNT_LINKING: email (the default) or off', () => {
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY }).accountLinking, 'email');
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_ACCOUNT_LINKING: 'OFF' }).accountLinking, 'off');
  assert.equal(parseConfig({ OA_SIGNING_KEYS: KEY, OA_ACCOUNT_LINKING: 'email' }).accountLinking, 'email');
  fails({ OA_ACCOUNT_LINKING: 'subject' }, 'OA_ACCOUNT_LINKING', /email or off/);
});

test('OA_DATA_DIR: as given, else ~/.open-artifacts-host, else a host from before the rename keeps ~/.open-artifact-host', () => {
  const home = mkdtempSync(join(tmpdir(), 'open-artifacts-host-home-'));
  try {
    assert.equal(dataDirOf({ OA_DATA_DIR: ' /srv/oa ' }, home), resolve('/srv/oa'));
    assert.equal(dataDirOf({}, home), join(home, '.open-artifacts-host'), 'neither exists: the new name');
    mkdirSync(join(home, '.open-artifact-host'));
    assert.equal(dataDirOf({}, home), join(home, '.open-artifact-host'), 'only the older one exists');
    mkdirSync(join(home, '.open-artifacts-host'));
    assert.equal(dataDirOf({}, home), join(home, '.open-artifacts-host'), 'the new one wins once it exists');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('OA_GROUP_FOLDERS maps complete group subjects to folder ids', () => {
  const map = { 'plugin:teams:/design': 'fld_1234567890', 'oidc:corp:role:设计': 'fld_0987654321' };
  assert.deepEqual(parseConfig({ OA_SIGNING_KEYS: KEY, OA_GROUP_FOLDERS: JSON.stringify(map) }).groupFolders, map);
  for (const invalid of ['oops', 'null', '[]', 'false', '{"plugin:teams":"fld_0123456789"}', '{"github:design":42}', '{"oidc:corp:design":"top"}']) {
    fails({ OA_GROUP_FOLDERS: invalid }, 'OA_GROUP_FOLDERS');
  }
});
