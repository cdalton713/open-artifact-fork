// Tests for hosted-login.mjs with the plugin test kit. Run: node --test examples/host-plugins/hosted-login.test.mjs
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createPluginHarness, PluginRefusedError } from '@openartifactsai/host-plugin/testing';
import plugin from './hosted-login.mjs';

const KEY = 'login-signing-key-0123456789abcdef';
const NOW = new Date('2026-01-01T00:00:00Z');
const CALLBACK = 'https://artifacts.example.test/auth/plugin:hosted-login/callback';
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** A token as the login page would make it (HS256). */
function mint(claims, key = KEY) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: 'https://login.example', exp: NOW.getTime() / 1000 + 120, ...claims })}`;
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
}
const callback = (state, token) => new Request(`${CALLBACK}?${new URLSearchParams({ state, token })}`);
const setup = () =>
  createPluginHarness(plugin, {
    config: { loginUrl: 'https://login.example/start', key: { env: 'LOGIN_KEY' }, issuer: 'https://login.example' },
    env: { LOGIN_KEY: KEY },
    now: NOW,
  });

test('start sends the browser to the login page with the callback and the site\'s state', async () => {
  const h = setup();
  assert.equal(h.plugin.signInState, true);
  const response = await h.signInStart();
  assert.equal(response.status, 303);
  const to = new URL(response.headers.get('location'));
  assert.equal(`${to.origin}${to.pathname}`, 'https://login.example/start');
  assert.equal(to.searchParams.get('return'), CALLBACK);
  assert.equal(to.searchParams.get('state'), h.signInState);
  assert.ok(h.signInState.length >= 16);
});

test('finish signs the person in when the state and the token are this sign-in\'s', async () => {
  const h = setup();
  await h.signInStart();
  const state = h.signInState;
  const answer = await h.signInFinish(callback(state, mint({ sub: 'u-1', email: 'ann@example.com', name: 'Ann', status: 'active', state })));
  assert.deepEqual(answer, { identity: { subject: 'u-1', email: 'ann@example.com', emailVerified: true, name: 'Ann' } });
});

test('a closed account is refused with the plugin\'s own sentence', async () => {
  const h = setup();
  await h.signInStart();
  const state = h.signInState;
  assert.deepEqual(await h.signInFinish(callback(state, mint({ sub: 'u-2', status: 'closed', state }))), {
    reject: 'Your company account is closed. Ask your administrator if you need it back.',
  });
});

test('the refusal and the login page follow the sign-in page\'s language', async () => {
  const h = setup();
  const started = await h.signInStart({ request: new Request('https://artifacts.example.test/auth/plugin:hosted-login/start', { headers: { 'accept-language': 'zh-CN,zh;q=0.9' } }) });
  assert.equal(new URL(started.headers.get('location')).searchParams.get('lang'), 'zh-CN');
  const state = h.signInState;
  const request = new Request(`${CALLBACK}?${new URLSearchParams({ state, token: mint({ sub: 'u-2', status: 'closed', state }) })}`, { headers: { 'accept-language': 'zh-CN' } });
  assert.deepEqual(await h.signInFinish(request), { reject: '你的公司账号已关闭。如需恢复，请联系管理员。' });
  // A host without the language (an older one) gets the English sentence.
  const old = createPluginHarness(plugin, { config: { loginUrl: 'https://login.example/start', key: KEY, issuer: 'https://login.example' }, now: NOW, features: [] });
  await old.signInStart();
  const oldState = old.signInState;
  assert.deepEqual(await old.signInFinish(callback(oldState, mint({ sub: 'u-2', status: 'closed', state: oldState }))), {
    reject: 'Your company account is closed. Ask your administrator if you need it back.',
  });
});

test('the same callback a second time never reaches finish', async () => {
  const h = setup();
  await h.signInStart();
  const state = h.signInState;
  const token = mint({ sub: 'u-1', status: 'active', state });
  assert.ok('identity' in (await h.signInFinish(callback(state, token))));
  await assert.rejects(h.signInFinish(callback(state, token)), /state does not match/);
});

test('a callback with another state never reaches finish; a token of another sign-in, a forged or expired one fails', async () => {
  const h = setup();
  await h.signInStart();
  const state = h.signInState;
  // The host refuses the callback itself (the kit throws as the host shows "start again").
  await assert.rejects(h.signInFinish(callback('someone-elses-state', mint({ sub: 'u-1', state: 'someone-elses-state' }))), /state does not match/);
  for (const token of [mint({ sub: 'u-1', state: 'another-sign-in' }), mint({ sub: 'u-1', state }, 'a-guessed-key-0123456789abcdef'), mint({ sub: 'u-1', state, exp: NOW.getTime() / 1000 - 3600 })]) {
    await h.signInStart({ state });
    await assert.rejects(h.signInFinish(callback(state, token)), /auth\.signIn\.finish failed \(threw\)/);
  }
  assert.equal(h.failures.length, 3);
  // The key never reaches the log.
  assert.ok(!JSON.stringify(h.failures).includes(KEY));
});

test('the login page must be https', () => {
  assert.throws(
    () => createPluginHarness(plugin, { config: { loginUrl: 'http://login.example/', key: KEY, issuer: 'https://login.example' } }),
    (error) => error instanceof PluginRefusedError && /https/.test(error.message),
  );
});
