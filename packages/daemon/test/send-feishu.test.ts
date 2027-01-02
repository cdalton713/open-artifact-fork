/**
 * Sending to Feishu and Lark (`send/providers/feishu.ts`) against a fake one (`e2e/lib/fake-send-services.mjs`): the
 * sign-in with PKCE, an import from the upload to the doc, a token renewed with a refresh token that works once, what
 * did not come along, its refusals in the protocol's codes, no second doc after a broken connection, a stop in the
 * middle, and no secret or token in anything said.
 */

import { assertClean, docxJob, failureOf, REDIRECT, rigOf, signInAt, type Rig } from './send-provider-rig.ts';
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import type { SendErrorCode } from '@openartifactsai/protocol';
import { feishu, feishuProvider } from '../src/send/providers/feishu.ts';
import { startFakeFeishu, type FakeFeishu, type FakeFeishuOptions } from '../../../e2e/lib/fake-send-services.mjs';

/** The provider, asking after an import more often than the real one. */
const quick = feishuProvider({ pollMs: 5, waitMs: 1500 });
const fakes: FakeFeishu[] = [];
after(async () => {
  for (const fake of fakes) await fake.close();
});
afterEach(() => void delete process.env.OPEN_ARTIFACTS_SEND_FEISHU_URL);

async function app(options: FakeFeishuOptions = {}): Promise<{ fake: FakeFeishu; settings: Record<string, string>; secrets: Record<string, string>; signedIn: (more?: Record<string, string>) => Promise<Rig> }> {
  const fake = await startFakeFeishu(options);
  fakes.push(fake);
  process.env.OPEN_ARTIFACTS_SEND_FEISHU_URL = fake.origin;
  const settings = { region: 'feishu', appId: fake.appId };
  const secrets = { appSecret: fake.appSecret };
  return { fake, settings, secrets, signedIn: async (more = {}) => rigOf(quick, { ...settings, ...more }, secrets, (await signInAt(quick, settings, secrets)).tokens) };
}

test('the sign-in: what the browser opens, and the tokens it ends in', async () => {
  const { fake, settings, secrets } = await app({ redirects: [REDIRECT(feishu)] });
  const { tokens, code, verifier, url } = await signInAt(feishu, settings, secrets);
  assert.equal(url.pathname, '/open-apis/authen/v1/authorize');
  assert.equal(url.searchParams.get('scope'), 'docs:document:import docs:document.media:upload offline_access');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:4800/api/open-artifacts.send.callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(tokens.account, 'Zhang San');
  assert.ok(tokens.refreshToken);
  assert.ok(tokens.expiresAt > Date.now() + 7000_000 && tokens.expiresAt <= Date.now() + 7200_000);
  assert.ok(tokens.refreshExpiresAt! > Date.now() + 600_000_000);
  assert.ok(!url.href.includes(fake.appSecret));

  // A code works once, and only with its verifier and its address.
  const again = (more: Partial<{ code: string; verifier: string; redirectUri: string }>) =>
    failureOf(feishu.signIn!.exchange({ settings, secrets, redirectUri: REDIRECT(feishu), code, verifier, signal: new AbortController().signal, ...more }));
  const used = await again({});
  assert.equal(used.code, 'needs_sign_in');
  assert.equal(used.data?.upstream?.code, 20065);
  assertClean(fake, [fake.appSecret, code, verifier], used);
  assert.equal((await again({ code: 'nonsense' })).code, 'needs_sign_in');
  const wrongKey = await failureOf(feishu.signIn!.exchange({ settings, secrets: { appSecret: 'not-the-secret' }, redirectUri: REDIRECT(feishu), code, verifier, signal: new AbortController().signal }));
  assert.equal(wrongKey.code, 'bad_credentials');
  assertClean(fake, ['not-the-secret'], wrongKey);
});

test('the real addresses: Feishu and Lark, and a variable that names another computer is not heard', () => {
  for (const value of [undefined, 'https://evil.example.com', 'http://192.168.1.4:80', 'nonsense']) {
    if (value === undefined) delete process.env.OPEN_ARTIFACTS_SEND_FEISHU_URL;
    else process.env.OPEN_ARTIFACTS_SEND_FEISHU_URL = value;
    const at = (region: string): string => new URL(feishu.signIn!.authorizeUrl({ settings: { region, appId: 'cli' }, redirectUri: REDIRECT(feishu), state: 's', challenge: 'c' })).origin;
    assert.equal(at('feishu'), 'https://accounts.feishu.cn');
    assert.equal(at('lark'), 'https://accounts.larksuite.com');
  }
});

test('a doc: the file goes up, the import is asked after until it is done', async () => {
  const { fake, signedIn } = await app({ polls: 3 });
  const r = await signedIn();
  const outcome = await quick.deliver(docxJob({ title: '季度回顾' }), r.ctx);
  const [id, doc] = [...fake.docs][0]!;
  assert.deepEqual(outcome, { state: 'created', remote: { id, url: `https://example.feishu.cn/docx/${id}` } });
  assert.equal(doc.name, '季度回顾');
  assert.equal(doc.folder, '');
  assert.equal(doc.bytes.length, 5000);
  assert.deepEqual(r.steps.map((step) => step.step), ['connect', 'upload', 'create', 'wait']);
  const upload = fake.asked('upload_all')[0]!;
  assert.deepEqual(upload.form!.map((part) => part.name), ['file_name', 'parent_type', 'size', 'extra', 'file']);
  assert.equal(fake.asked(/import_tasks\/./, 'GET').length, 4);
  assertClean(fake, [fake.appSecret], outcome, r.logs, r.steps);
});

test('into a folder, by its token or its address; one that is not there says so', async () => {
  const { fake, signedIn } = await app({ folders: ['fldcnABC123'] });
  for (const folder of ['fldcnABC123', 'https://example.feishu.cn/drive/folder/fldcnABC123?from=space']) await quick.deliver(docxJob(), (await signedIn({ folder })).ctx);
  assert.deepEqual([...fake.docs.values()].map((doc) => doc.folder), ['fldcnABC123', 'fldcnABC123']);
  const failure = await failureOf(quick.deliver(docxJob(), (await signedIn({ folder: 'fldcnNONE' })).ctx));
  assert.equal(failure.code, 'invalid_request');
  assert.equal(failure.data?.field, 'folder');
  assert.equal(failure.data?.upstream?.code, 1069908);
  assert.equal((await failureOf(() => feishu.checkSettings!({ folder: 'a folder!' }))).data?.field, 'folder');
  feishu.checkSettings!({ folder: '' });
});

test('a token that is over is renewed once, and the refresh token is a new one each time', async () => {
  const { fake, signedIn } = await app();
  const r = await signedIn();
  const first = r.tokens!;
  fake.expireTokens();
  await quick.deliver(docxJob(), r.ctx);
  assert.equal(r.renewed, 1);
  assert.notEqual(r.tokens!.refreshToken, first.refreshToken);
  assert.equal(r.tokens!.account, 'Zhang San');
  // Refused at the import itself: nothing was made, so it is asked again with the new one.
  fake.fail('import_tasks', { code: 99991677, msg: 'token expire' }, { status: 400, method: 'POST' });
  await quick.deliver(docxJob(), r.ctx);
  assert.equal(r.renewed, 2);
  assert.equal(fake.docs.size, 2);

  const used = await failureOf(feishu.signIn!.refresh({ settings: r.ctx.settings, secrets: r.ctx.secrets, tokens: first, signal: r.ctx.signal }));
  assert.equal(used.code, 'needs_sign_in');
  assert.equal(used.data?.upstream?.code, 20073);
  assertClean(fake, [fake.appSecret], used);
  // A stumble at the service does not end the sign-in.
  fake.expireTokens();
  fake.fail('oauth/token', { code: 20050, error: 'server_error', error_description: 'unexpected' }, { status: 500 });
  assert.equal((await failureOf(quick.deliver(docxJob(), r.ctx))).code, 'upstream_error');
  await quick.deliver(docxJob(), r.ctx);
  assert.equal(r.renewed, 3);
  fake.revokeAll();
  const revoked = await failureOf(quick.deliver(docxJob(), r.ctx));
  assert.equal(revoked.code, 'needs_sign_in');
  const none = await failureOf(feishu.signIn!.refresh({ settings: r.ctx.settings, secrets: r.ctx.secrets, tokens: { accessToken: 'x', expiresAt: 0 }, signal: r.ctx.signal }));
  assert.equal(none.code, 'needs_sign_in');
  const requests = fake.requests.length;
  fake.fail('user_info', { code: 99991668, msg: 'Invalid access token' }, { status: 400, times: 2 });
  const fresh = await signedIn();
  assert.ok(fake.requests.length > requests);
  fake.fail('user_info', { code: 99991668, msg: 'Invalid access token' }, { status: 400, times: 9 });
  assert.equal((await failureOf(quick.test(fresh.ctx))).code, 'needs_sign_in');
});

test('the test needs a sign-in, reads who it is and leaves nothing', async () => {
  const { fake, settings, secrets, signedIn } = await app();
  assert.equal((await failureOf(feishu.test(rigOf(feishu, settings, secrets).ctx))).code, 'needs_sign_in');
  assert.equal(fake.requests.length, 0);
  const r = await signedIn();
  fake.requests.length = 0;
  await quick.test(r.ctx);
  assert.deepEqual(fake.requests.map((request) => [request.method, request.path]), [['GET', '/open-apis/authen/v1/user_info']]);
  assert.equal(fake.files.size + fake.docs.size, 0);
});

test('what did not come along is said', async () => {
  const { fake, signedIn } = await app();
  fake.state.extra = ['1005', '1001', '1005', '9999'];
  const { notes } = await quick.deliver(docxJob(), (await signedIn()).ctx);
  assert.deepEqual(notes!.map((note) => note.code), ['warning', 'warning', 'warning']);
  assert.match(notes![0]!.what, /pictures/i);
  assert.match(notes![2]!.what, /9999/);
});

test('a file that is too large is refused before anything goes out', async () => {
  const { fake } = await app();
  const job = docxJob();
  job.file.bytes = 20 * 1024 * 1024 + 1;
  const failure = await failureOf(() => feishu.check!(job));
  assert.equal(failure.code, 'too_large');
  assert.deepEqual([failure.data?.limit, failure.data?.actual], [20 * 1024 * 1024, 20 * 1024 * 1024 + 1]);
  assert.equal(fake.requests.length, 0);
});

test('its refusals in our codes', async () => {
  const { fake, signedIn } = await app();
  const cases: [string, number, SendErrorCode, string?][] = [
    ['upload_all', 1061043, 'too_large', 'text'],
    ['upload_all', 1061101, 'upstream_error'],
    ['upload_all', 99991400, 'rate_limited'],
    ['upload_all', 99991672, 'bad_credentials'],
    ['upload_all', 99991679, 'needs_sign_in'],
    ['upload_all', 99991662, 'bad_credentials'],
    ['upload_all', 1061002, 'upstream_error'],
    ['import_tasks', 1069909, 'too_large', 'text'],
    ['import_tasks', 1069912, 'invalid_request', 'folder'],
    ['import_tasks', 1069923, 'rate_limited'],
  ];
  const r = await signedIn();
  for (const [path, upstreamCode, code, field] of cases) {
    const name = `${path} ${upstreamCode}`;
    fake.fail(path, { code: upstreamCode, msg: `refused, see https://open.feishu.cn/app/x/auth?q=docs&token=${r.tokens!.accessToken}` }, { status: 400 });
    const failure = await failureOf(quick.deliver(docxJob(), r.ctx));
    assert.equal(failure.code, code, name);
    assert.equal(failure.data?.field, field, name);
    assert.equal(failure.data?.upstream?.code, upstreamCode, name);
    assertClean(fake, [fake.appSecret], failure, r.logs);
  }
  assert.equal(fake.docs.size, 0);
  fake.fail('upload_all', { code: 99991401, msg: 'ip 198.51.100.4 is denied by app setting' }, { status: 400 });
  const denied = await failureOf(quick.deliver(docxJob(), r.ctx));
  assert.deepEqual([denied.code, denied.data?.ip], ['ip_not_allowed', '198.51.100.4']);

  for (const [status, code] of [[3, 'upstream_error'], [104, 'upstream_error'], [115, 'too_large'], [116, 'invalid_request'], [7000, 'too_large']] as const) {
    fake.state.jobStatus = status;
    fake.state.jobError = 'it went wrong';
    const failure = await failureOf(quick.deliver(docxJob(), r.ctx));
    assert.equal(failure.code, code, String(status));
    assert.equal(failure.data?.upstream?.code, status);
  }
});

test('a broken connection makes no second doc, and a missed answer while waiting is asked for again', async () => {
  const { fake, signedIn } = await app();
  const r = await signedIn();
  fake.drop('import_tasks', { method: 'POST' });
  const failure = await failureOf(quick.deliver(docxJob(), r.ctx));
  assert.equal(failure.code, 'uncertain');
  assert.equal(fake.asked('import_tasks', 'POST').length, 1);
  assertClean(fake, [fake.appSecret], failure);

  fake.drop('upload_all');
  fake.fail(/import_tasks\/./, 'busy', { status: 503, method: 'GET', times: 2 });
  assert.equal((await quick.deliver(docxJob(), r.ctx)).state, 'created');
  // It never ends: the doc may still turn up.
  fake.state.polls = 10_000;
  assert.equal((await failureOf(quick.deliver(docxJob(), r.ctx))).code, 'uncertain');
});

test('a stop in the middle of the upload ends the send, and one while waiting says the doc may turn up', async () => {
  const { fake, signedIn } = await app();
  const r = await signedIn();
  const held = fake.hold('upload_all');
  const sending = failureOf(quick.deliver(docxJob({ size: 3_000_000 }), r.ctx));
  await held.arrived;
  r.stop.abort();
  assert.equal((await sending).code, 'cancelled');
  held.release();
  assert.equal(fake.asked('import_tasks').length, 0);

  const late = await signedIn();
  fake.state.polls = 10_000;
  const atPoll = fake.hold(/import_tasks\/./, { method: 'GET' });
  const waiting = failureOf(quick.deliver(docxJob(), late.ctx));
  await atPoll.arrived;
  late.stop.abort();
  const stopped = await waiting;
  atPoll.release();
  assert.equal(stopped.code, 'cancelled');
  assert.match(stopped.fix!, /Look in Feishu/);
});
