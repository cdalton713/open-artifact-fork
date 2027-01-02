/**
 * Sending to Google Docs (`send/providers/google.ts`) against a fake one (`e2e/lib/fake-send-services.mjs`): the
 * sign-in with PKCE, a new doc and an update, a doc that was changed, trashed or deleted since, an upload that breaks
 * off and goes on, no second doc, a token renewed, Google's refusals in the protocol's codes, a stop in the middle,
 * and no secret, token or upload address in anything said.
 */

import { assertClean, docxJob, failureOf, REDIRECT, rigOf, signInAt, type Rig } from './send-provider-rig.ts';
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import type { SendErrorCode } from '@openartifactsai/protocol';
import { google, googleProvider } from '../src/send/providers/google.ts';
import { startFakeGoogle, type FakeGoogle, type FakeGoogleOptions } from '../../../e2e/lib/fake-send-services.mjs';

const quick = googleProvider({ settleMs: 5 });
const fakes: FakeGoogle[] = [];
after(async () => {
  for (const fake of fakes) await fake.close();
});
afterEach(() => void delete process.env.OPEN_ARTIFACTS_SEND_GOOGLE_URL);

async function client(options: FakeGoogleOptions = {}): Promise<{ fake: FakeGoogle; settings: Record<string, string>; secrets: Record<string, string>; signedIn: () => Promise<Rig> }> {
  const fake = await startFakeGoogle(options);
  fakes.push(fake);
  process.env.OPEN_ARTIFACTS_SEND_GOOGLE_URL = fake.origin;
  const settings = { clientId: fake.clientId };
  const secrets = { clientSecret: fake.clientSecret };
  return { fake, settings, secrets, signedIn: async () => rigOf(quick, settings, secrets, (await signInAt(quick, settings, secrets)).tokens) };
}

test('the sign-in: what the browser opens, the tokens it ends in, and its end', async () => {
  const { fake, settings, secrets } = await client();
  const { tokens, code, verifier, url } = await signInAt(google, settings, secrets);
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:4800/api/open-artifacts.send.callback');
  assert.equal(tokens.account, 'someone@example.com');
  assert.ok(tokens.refreshToken && tokens.expiresAt > Date.now() + 3500_000);

  const once = await failureOf(google.signIn!.exchange({ settings, secrets, redirectUri: REDIRECT(google), code, verifier, signal: new AbortController().signal }));
  assert.equal(once.code, 'needs_sign_in');
  assertClean(fake, [fake.clientSecret, code, verifier], once);
  const wrongKey = await failureOf(google.signIn!.exchange({ settings, secrets: { clientSecret: 'not-the-secret' }, redirectUri: REDIRECT(google), code, verifier, signal: new AbortController().signal }));
  assert.equal(wrongKey.code, 'bad_credentials');
  assertClean(fake, ['not-the-secret'], wrongKey);

  // They unticked the permission.
  fake.state.scope = 'openid';
  assert.equal((await failureOf(signInAt(google, settings, secrets))).code, 'needs_sign_in');

  await google.signIn!.revoke!({ settings, secrets, tokens, signal: new AbortController().signal });
  assert.deepEqual(fake.asked('/revoke')[0]!.query, {});
  const ended = await failureOf(google.signIn!.refresh({ settings, secrets, tokens, signal: new AbortController().signal }));
  assert.equal(ended.code, 'needs_sign_in');
  assertClean(fake, [fake.clientSecret, tokens.refreshToken!], ended);
});

test('the real address, unless a variable names one on this computer', () => {
  process.env.OPEN_ARTIFACTS_SEND_GOOGLE_URL = 'https://evil.example.com';
  const url = google.signIn!.authorizeUrl({ settings: { clientId: 'c' }, redirectUri: REDIRECT(google), state: 's', challenge: 'c' });
  assert.equal(new URL(url).origin, 'https://accounts.google.com');
});

test('a new doc, then an update of the same one', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const first = await quick.deliver(docxJob({ title: '回顾' }), r.ctx);
  const [id, file] = [...fake.files][0]!;
  assert.equal(first.state, 'created');
  assert.deepEqual(first.remote, { id, url: `https://docs.google.com/document/d/${id}/edit?usp=drivesdk`, version: file.modifiedTime });
  assert.equal(file.name, '回顾');
  assert.equal(file.bytes.length, 5000);
  assert.deepEqual(r.steps.map((step) => step.step), ['connect', 'upload', 'create']);
  // Nobody changed it, whatever else moved.
  fake.touchDoc(id);
  const second = await quick.deliver(docxJob({ title: 'Again', size: 6000, previous: first.remote }), r.ctx);
  assert.equal(second.state, 'updated');
  assert.equal(second.remote.id, id);
  assert.notEqual(second.remote.version, first.remote.version);
  assert.equal(fake.files.size, 1);
  assert.equal(fake.files.get(id)!.name, 'Again');
  assert.equal(fake.files.get(id)!.bytes.length, 6000);
  assertClean(fake, [fake.clientSecret], r.logs, r.steps);
});

test('the version kept is the one after Google is done with the doc', async () => {
  const { fake, signedIn } = await client({ settle: 2 });
  const r = await signedIn();
  const first = await quick.deliver(docxJob(), r.ctx);
  assert.equal(first.remote.version, fake.files.get(first.remote.id)!.modifiedTime);
  assert.equal((await quick.deliver(docxJob({ previous: first.remote }), r.ctx)).state, 'updated');
  // It cannot be read again: the time of the upload's own answer has to do.
  fake.state.settle = 0;
  fake.fail(/\/files\/./, { error: { code: 500 } }, { status: 500, method: 'GET' });
  assert.ok((await quick.deliver(docxJob(), r.ctx)).remote.version);
});

test('a doc someone changed is replaced only when asked to; a trashed or deleted one is previous_gone', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const first = await quick.deliver(docxJob(), r.ctx);
  fake.changeDoc(first.remote.id);
  const changed = await failureOf(quick.deliver(docxJob({ previous: first.remote }), r.ctx));
  assert.equal(changed.code, 'remote_changed');
  assert.equal(fake.sessions.size, 1);
  const forced = await quick.deliver(docxJob({ previous: first.remote, force: true }), r.ctx);
  assert.equal(forced.state, 'updated');

  fake.trash(first.remote.id);
  assert.equal((await failureOf(quick.deliver(docxJob({ previous: forced.remote, force: true }), r.ctx))).code, 'previous_gone');
  fake.remove(first.remote.id);
  assert.equal((await failureOf(quick.deliver(docxJob({ previous: forced.remote }), r.ctx))).code, 'previous_gone');
  fake.fail(/\/files\/./, { error: { code: 403, errors: [{ reason: 'appNotAuthorizedToFile' }] } }, { status: 403, method: 'GET' });
  assert.equal((await failureOf(quick.deliver(docxJob({ previous: forced.remote }), r.ctx))).code, 'previous_gone');
  assert.equal(fake.files.size, 0);
});

test('an upload that breaks off goes on where it stopped, and makes one doc', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const job = docxJob({ size: 100_000 });
  fake.cutUpload(40_000);
  const outcome = await quick.deliver(job, r.ctx);
  assert.equal(outcome.state, 'created');
  const puts = fake.asked(/^\/upload\//, 'PUT');
  assert.deepEqual(puts.map((put) => put.headers['content-range']), [undefined, 'bytes */100000', 'bytes 40000-99999/100000']);
  assert.equal(fake.files.size, 1);
  assert.equal(fake.files.get(outcome.remote.id)!.bytes.length, 100_000);
  // The answer was lost, the doc is there: asking says so.
  fake.drop(/^\/upload\//, { method: 'PUT' });
  assert.equal((await quick.deliver(job, r.ctx)).state, 'created');
  assert.equal(fake.files.size, 2);
  // Nothing arrived at all.
  fake.cutUpload(0);
  await quick.deliver(job, r.ctx);
  assert.equal(fake.files.size, 3);
  // Google stumbles instead of answering.
  fake.fail(/^\/upload\//, { error: { code: 503, message: 'Backend Error', errors: [{ reason: 'backendError' }] } }, { status: 503, method: 'PUT' });
  await quick.deliver(job, r.ctx);
  assert.equal(fake.files.size, 4);
  // It cannot be asked either.
  fake.drop(/^\/upload\//, { method: 'PUT', times: 3 });
  const failure = await failureOf(quick.deliver(job, r.ctx));
  assert.equal(failure.code, 'uncertain');
  assert.equal(fake.files.size, 5);
  assertClean(fake, [fake.clientSecret], failure, r.logs);
  fake.cutUpload(10);
  fake.fail(/^\/upload\//, { error: { code: 404, message: 'gone' } }, { status: 404, method: 'PUT' });
  assert.equal((await failureOf(quick.deliver(job, r.ctx))).code, 'uncertain');
  assert.equal(fake.files.size, 5);
});

test('an upload address that is not Google’s gets nothing', async () => {
  const { fake, signedIn } = await client();
  fake.state.wrongSession = true;
  const failure = await failureOf(quick.deliver(docxJob(), (await signedIn()).ctx));
  assert.equal(failure.code, 'upstream_error');
  assert.equal(fake.asked(/./, 'PUT').length, 0);
  assertClean(fake, [fake.clientSecret], failure);
});

test('a token that is over is renewed once', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const refresh = r.tokens!.refreshToken;
  fake.expireTokens();
  await quick.deliver(docxJob(), r.ctx);
  assert.equal(r.renewed, 1);
  assert.deepEqual([r.tokens!.refreshToken, r.tokens!.account], [refresh, 'someone@example.com']);
  fake.fail('/drive/v3/files', { error: { code: 401 } }, { status: 401, times: 2 });
  assert.equal((await failureOf(quick.deliver(docxJob(), r.ctx))).code, 'needs_sign_in');
  fake.revokeAll();
  const ended = await failureOf(quick.deliver(docxJob(), r.ctx));
  assert.equal(ended.code, 'needs_sign_in');
  assert.match(ended.fix!, /7 days/);
});

test('the test needs a sign-in, reads who it is, and finds a project whose Drive API is off', async () => {
  const { fake, settings, secrets, signedIn } = await client();
  assert.equal((await failureOf(google.test(rigOf(google, settings, secrets).ctx))).code, 'needs_sign_in');
  assert.equal(fake.requests.length, 0);
  const r = await signedIn();
  fake.requests.length = 0;
  await quick.test(r.ctx);
  assert.deepEqual(fake.requests.map((request) => [request.method, request.path]), [['GET', '/drive/v3/about']]);
  fake.state.apiOn = false;
  const failure = await failureOf(quick.test(r.ctx));
  assert.equal(failure.code, 'bad_credentials');
  assert.match(failure.fix!, /Turn on the Google Drive API/);
  assertClean(fake, [fake.clientSecret], failure);
});

test('Google’s refusals in our codes', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const cases: [number, string, SendErrorCode][] = [
    [403, 'userRateLimitExceeded', 'rate_limited'],
    [403, 'dailyLimitExceeded', 'rate_limited'],
    [429, 'anything', 'rate_limited'],
    [403, 'storageQuotaExceeded', 'upstream_error'],
    [403, 'insufficientPermissions', 'needs_sign_in'],
    [403, 'domainPolicy', 'bad_credentials'],
    [413, 'uploadTooLarge', 'too_large'],
    [400, 'badRequest', 'upstream_error'],
  ];
  for (const [status, reason, code] of cases) {
    for (const method of ['POST', 'PUT']) {
      fake.fail(/^\/upload\//, { error: { code: status, message: `no: https://example.com/x?key=${fake.clientSecret} ${r.tokens!.accessToken}`, errors: [{ reason }] } }, { status, method });
      const failure = await failureOf(quick.deliver(docxJob(), r.ctx));
      assert.equal(failure.code, code, `${method} ${reason}`);
      assert.equal(failure.data?.upstream?.code, reason);
      assertClean(fake, [fake.clientSecret], failure, r.logs);
    }
  }
  assert.equal(fake.files.size, 0);
  const large = docxJob();
  large.file.bytes = 51 * 1024 * 1024;
  assert.equal((await failureOf(() => google.check!(large))).code, 'too_large');
});

test('a stop in the middle of the upload', async () => {
  const { fake, signedIn } = await client();
  const r = await signedIn();
  const held = fake.hold(/^\/upload\//, { method: 'PUT' });
  const sending = failureOf(quick.deliver(docxJob({ size: 3_000_000 }), r.ctx));
  await held.arrived;
  r.stop.abort();
  const failure = await sending;
  held.release();
  assert.equal(failure.code, 'cancelled');
  assert.match(failure.fix!, /Look in Google/);
  assert.equal(fake.asked(/^\/upload\//, 'PUT').length, 1);
  const early = await signedIn();
  early.stop.abort();
  assert.equal((await failureOf(quick.deliver(docxJob(), early.ctx))).code, 'cancelled');
});
