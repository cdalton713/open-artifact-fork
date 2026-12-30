/**
 * What the send service keeps: `send.json` (targets, their secrets shown by their last characters only and dropped when
 * they would go somewhere else), `send-tokens.json` (one refresh at a time, on disk before it is used) and the records
 * of what was sent where.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SendRecord, SendTargetConfig } from '@openartifactsai/protocol';
import { applySendSet, readSend, sendBindingOf, sendSecretsOf, sendSecretView, sendTargetView, writeSendTarget } from '../src/send/config.ts';
import { programInfo } from '../src/send/command.ts';
import { SendFailure, type SendTokens } from '../src/send/provider.ts';
import { SendRecords } from '../src/send/records.ts';
import { SendTokenStore } from '../src/send/tokens.ts';

const SECRET = 'app-secret-0123456789-TAIL';
const dir = tempDir('open-artifacts-send-config-');
let n = 0;
const file = (): string => join(dir, `send-${++n}.json`);
const code = (expected: string) => (error: unknown): boolean => (error as { code?: string }).code === expected;
const modeOf = (path: string): number => statSync(path).mode & 0o777;

const wechat = (over: Partial<SendTargetConfig> = {}): SendTargetConfig => ({ provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: SECRET }, ...over });

test('a target is written with mode 0600 and read back; an entry this version cannot use stays in the file', () => {
  const path = file();
  writeFileSync(path, JSON.stringify({ targets: { later: { provider: 'something-new', settings: { a: 'b' } } } }));
  writeSendTarget('mp', wechat(), path);
  assert.deepEqual(readSend(path), { targets: { mp: wechat() } });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8')).targets), ['later', 'mp']);
  if (process.platform !== 'win32') assert.equal(modeOf(path), 0o600);
  writeSendTarget('mp', null, path);
  assert.deepEqual(readSend(path), { targets: {} });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8')).targets), ['later']);
});

test('a file that is not JSON is read as no targets and never written over', () => {
  const path = file();
  writeFileSync(path, '{"targets": {');
  assert.deepEqual(readSend(path), { targets: {} });
  assert.throws(() => writeSendTarget('mp', wechat(), path), code('conflict'));
  assert.equal(readFileSync(path, 'utf8'), '{"targets": {');
});

test('a change keeps the secret it leaves out, and drops it when it would go somewhere else', () => {
  const config = { targets: { mp: wechat(), blog: { command: ['node', 'a.mjs'], secrets: { key: SECRET } } } };
  const relabelled = applySendSet(config, { name: 'mp', target: { provider: 'wechat', label: 'Mine', settings: { appId: 'wx1' } } });
  assert.equal(relabelled.target.secrets?.appSecret, SECRET);
  assert.equal(applySendSet(config, { name: 'mp', target: wechat({ secrets: { appSecret: '  ' } }) }).target.secrets?.appSecret, SECRET, 'an empty box is one left out');
  // The default address said in full is the same place; a proxy is another one.
  assert.equal(applySendSet(config, { name: 'mp', target: { provider: 'wechat', settings: { appId: 'wx1', apiBase: 'https://api.weixin.qq.com' } } }).target.secrets?.appSecret, SECRET);
  for (const settings of [{ appId: 'wx2' }, { appId: 'wx1', apiBase: 'https://proxy.example' }] as Record<string, string>[]) {
    assert.equal(applySendSet(config, { name: 'mp', target: { provider: 'wechat', settings } }).target.secrets, undefined);
  }
  assert.equal(applySendSet(config, { name: 'mp', target: { provider: 'feishu', settings: { appId: 'wx1' } } }).target.secrets, undefined, 'another service');
  assert.equal(applySendSet(config, { name: 'blog', target: { command: ['node', 'a.mjs'], settings: { folder: 'x' } } }).target.secrets?.key, SECRET);
  assert.equal(applySendSet(config, { name: 'blog', target: { command: ['node', 'b.mjs'] } }).target.secrets, undefined, 'another program');
  assert.ok(!relabelled.said.includes(SECRET) && !relabelled.said.includes('TAIL'), relabelled.said);
});

test('letting agents send stays through a change of the same account or program, and goes with another one', () => {
  const google: SendTargetConfig = { provider: 'google', settings: { clientId: 'a' }, secrets: { clientSecret: SECRET } };
  const blog: SendTargetConfig = { command: ['node', 'a.mjs'] };
  const config = { targets: { g: { ...google, agentMaySend: true }, blog: { ...blog, agentMaySend: true }, off: google } };
  const kept = applySendSet(config, { name: 'g', target: { ...google, label: 'Mine' } });
  assert.equal(kept.target.agentMaySend, true);
  assert.doesNotMatch(kept.said, /agents/);
  assert.equal(applySendSet(config, { name: 'blog', target: { ...blog, settings: { folder: 'x' } } }).target.agentMaySend, true);
  for (const [name, target] of [['g', { ...google, settings: { clientId: 'b' } }], ['g', { provider: 'feishu', settings: { appId: 'a' } }], ['blog', { command: ['node', 'b.mjs'] }]] as const) {
    const moved = applySendSet(config, { name, target: target as SendTargetConfig });
    assert.equal('agentMaySend' in moved.target, false, JSON.stringify(target));
    assert.match(moved.said, /agents may no longer send there/);
  }
  // A change of a target says nothing of it: that is a request of its own.
  assert.equal('agentMaySend' in applySendSet(config, { name: 'off', target: { ...google, agentMaySend: true } }).target, false);
  assert.equal('agentMaySend' in applySendSet(config, { name: 'new', target: { ...google, agentMaySend: true } }).target, false);
});

test('the host a test found files to go to stays with the same site and token, and comes from no request', () => {
  const site: SendTargetConfig = { provider: 'micropub', settings: { endpoint: 'https://example.com/micropub' }, secrets: { token: SECRET } };
  const config = { targets: { blog: { ...site, mediaHost: 'files.example.com' }, plain: site } };
  const change = (name: string, target: SendTargetConfig): SendTargetConfig => applySendSet(config, { name, target }).target;
  assert.equal(change('blog', { ...site, label: 'Mine', mediaHost: 'evil.example' }).mediaHost, 'files.example.com');
  assert.equal('mediaHost' in change('blog', { ...site, settings: { endpoint: 'https://example.org/micropub' } }), false);
  assert.equal(change('blog', { ...site, settings: { endpoint: 'https://example.org/micropub' }, secrets: {} }).secrets, undefined, 'nor does the token go to another address');
  for (const name of ['plain', 'new']) assert.equal('mediaHost' in change(name, { ...site, mediaHost: 'evil.example' }), false);
});

test('a target that cannot be is refused, by name or by what it lacks', () => {
  const config = { targets: { mp: wechat() } };
  assert.throws(() => applySendSet(config, { name: 'mp', target: wechat(), add: true }), code('conflict'));
  assert.throws(() => applySendSet(config, { name: '../mp', target: wechat() }), code('invalid_argument'));
  assert.throws(() => applySendSet(config, { name: 'new', target: { provider: 'wechat', secrets: { appSecret: SECRET } } }), code('invalid_argument'), 'no AppID');
  assert.throws(() => applySendSet(config, { name: 'new', target: { provider: 'wechat', command: ['x'] } }), code('invalid_argument'));
  assert.throws(() => applySendSet(config, { name: 'new', target: { command: ['x'], secrets: { key: 'a\nb' } } }), code('invalid_argument'));
  // The names every object has are not targets.
  assert.equal(applySendSet({ targets: {} }, { name: 'constructor', target: wechat(), add: true }).before, undefined);
});

test('secrets are read from the environment where they name a variable; views carry four characters or the name', () => {
  assert.deepEqual(sendSecretsOf(wechat({ secrets: { appSecret: '${MP_SECRET}' } }), { MP_SECRET: SECRET }), { secrets: { appSecret: SECRET } });
  assert.match(sendSecretsOf(wechat({ secrets: { appSecret: '${MP_SECRET}' } }), {}).missing!, /MP_SECRET is not set/);
  assert.match(sendSecretsOf(wechat({ secrets: {} }), {}).missing!, /AppSecret is missing/);
  assert.equal(sendSecretsOf({ command: ['x'] }, {}).missing, undefined, 'a program needs no key');
  assert.deepEqual(sendSecretView(SECRET), { hint: 'TAIL' });
  assert.deepEqual(sendSecretView('elevenchars'), {}, 'too short to show any of it');
  assert.deepEqual(sendSecretView('${MP_SECRET}', {}), { env: { name: 'MP_SECRET', set: false } });
  const view = sendTargetView('blog', { command: ['node', 'a.mjs'], secrets: { key: SECRET } }, programInfo('blog', { command: ['node', 'a.mjs'] }, null), {});
  assert.ok(!JSON.stringify(view).includes(SECRET));
  assert.deepEqual([view.format, view.update, view.leaves, view.ready, view.secrets], ['markdown', 'none', 'document', true, { key: { hint: 'TAIL' } }]);
});

test('what a sign-in was made with: the settings that bind it and its secrets, not its label or folder', () => {
  const google = (over: Partial<SendTargetConfig> = {}): SendTargetConfig => ({ provider: 'feishu', settings: { appId: 'c' }, secrets: { appSecret: SECRET }, ...over });
  assert.equal(sendBindingOf(google()), sendBindingOf(google({ label: 'Other', settings: { appId: 'c', region: 'feishu', folder: 'f' } })));
  assert.notEqual(sendBindingOf(google()), sendBindingOf(google({ settings: { appId: 'c', region: 'lark' } })));
  assert.notEqual(sendBindingOf(google()), sendBindingOf(google({ secrets: { appSecret: 'another' } })));
});

// ---- tokens ---------------------------------------------------------------------------------------------------------

const tokens = (over: Partial<SendTokens> = {}): SendTokens => ({ accessToken: 'access-1', expiresAt: Date.now() + 3_600_000, refreshToken: 'refresh-1', account: 'someone@example.com', ...over });

test('a refresh is one call at a time, and its tokens are on disk before anyone gets one', async () => {
  const path = file();
  const learned: string[] = [];
  const store = new SendTokenStore({ file: path, secret: (token) => learned.push(token) });
  store.set('fs', tokens({ expiresAt: Date.now() - 1 }));
  if (process.platform !== 'win32') assert.equal(modeOf(path), 0o600);
  let calls = 0;
  const refresh = async (old: SendTokens): Promise<SendTokens> => {
    calls++;
    assert.equal(old.refreshToken, 'refresh-1');
    await new Promise((done) => setTimeout(done, 20));
    return { accessToken: 'access-2', expiresAt: Date.now() + 3_600_000, refreshToken: 'refresh-2' };
  };
  const got = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const token = await store.token('fs', { label: 'Feishu', refresh });
      assert.equal(JSON.parse(readFileSync(path, 'utf8')).targets.fs.refreshToken, 'refresh-2', 'written first');
      return token;
    }),
  );
  assert.deepEqual([calls, new Set(got)], [1, new Set(['access-2'])]);
  assert.equal(store.get('fs')?.account, 'someone@example.com', 'whose it is stays known');
  assert.deepEqual(new Set(learned), new Set(['access-1', 'refresh-1', 'access-2', 'refresh-2']));
  // A refused token asks for another one; the call after it, with the token before, gets the one there is now.
  assert.equal(await store.token('fs', { label: 'Feishu', refused: 'access-1', refresh }), 'access-2');
  assert.equal(calls, 1);
});

test('a refresh that is refused ends the sign-in and says so; one that fails changes nothing', async () => {
  const store = new SendTokenStore({ file: file() });
  await assert.rejects(store.token('gd', { label: 'Google Docs', refresh: async () => tokens() }), code('needs_sign_in'));
  assert.deepEqual(store.state('gd'), { state: 'out' });
  store.set('gd', tokens({ expiresAt: 0 }));
  await assert.rejects(store.token('gd', { label: 'Google Docs', refresh: async () => { throw new SendFailure('upstream_error', 'No answer.'); } }), code('upstream_error'));
  assert.equal(store.state('gd').state, 'in', 'a token that can be renewed is a sign-in');
  await assert.rejects(store.token('gd', { label: 'Google Docs', refresh: async () => { throw new SendFailure('needs_sign_in', 'Revoked.'); } }), code('needs_sign_in'));
  assert.deepEqual(store.state('gd'), { state: 'expired', account: 'someone@example.com' });
  assert.equal(store.get('gd')?.refreshToken, undefined, 'a refresh token that is refused is not tried again');
});

test('a sign-out while a refresh runs wins: its answer is not kept', async () => {
  const path = file();
  const store = new SendTokenStore({ file: path });
  store.set('fs', tokens({ expiresAt: 0 }));
  let answer!: (value: SendTokens) => void;
  const asked = store.token('fs', { label: 'Feishu', refresh: () => new Promise((resolve) => { answer = resolve; }) });
  await new Promise((done) => setTimeout(done, 5));
  store.drop('fs');
  answer(tokens({ accessToken: 'late' }));
  await assert.rejects(asked, code('needs_sign_in'));
  assert.equal(store.get('fs'), undefined);
  assert.ok(!readFileSync(path, 'utf8').includes('late'));
});

test('tokens that could not be written are kept in memory and written before they are used', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs a folder that cannot be written to' : false }, async () => {
  const home = join(dir, 'full');
  mkdirSync(home);
  const path = join(home, 'send-tokens.json');
  const store = new SendTokenStore({ file: path });
  store.set('fs', tokens({ expiresAt: 0 }));
  let calls = 0;
  const refresh = async (): Promise<SendTokens> => {
    calls++;
    chmodSync(home, 0o500);
    return tokens({ accessToken: 'access-2', refreshToken: 'refresh-2' });
  };
  await assert.rejects(store.token('fs', { label: 'Feishu', refresh }));
  chmodSync(home, 0o700);
  assert.equal(await store.token('fs', { label: 'Feishu', refresh }), 'access-2');
  assert.equal(calls, 1, 'the refresh token that works once was not used twice');
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).targets.fs.refreshToken, 'refresh-2');
});

// ---- records --------------------------------------------------------------------------------------------------------

test('records: one per target and part, gone with their target or their artifact', () => {
  const at = join(dir, 'records');
  const records = new SendRecords(at);
  const [a, b] = ['art_0123456789ab', 'art_ba9876543210'];
  const record = (to: string, id: string, tab?: string): SendRecord => ({ to, ...(tab ? { tab } : {}), remote: { id }, title: 'T', fields: {}, at: new Date().toISOString() });
  assert.deepEqual(records.list(a), []);
  records.put(a, record('mp', '1', 'tab1'));
  records.put(a, record('mp', '2', 'tab2'));
  records.put(a, record('mp', '3', 'tab1'));
  records.put(a, record('gd', '4'));
  records.put(b, record('mp', '5'));
  assert.equal(records.get(a, 'mp', 'tab1')?.remote.id, '3');
  assert.equal(records.get(a, 'mp', 'tab2')?.remote.id, '2');
  assert.equal(records.get(a, 'mp'), undefined, 'the whole was not sent there');
  if (process.platform !== 'win32') assert.equal(modeOf(join(at, `${a}.json`)), 0o600);
  records.forgetTarget('mp');
  assert.deepEqual(records.list(a).map((r) => r.to), ['gd']);
  assert.ok(!existsSync(join(at, `${b}.json`)), 'an empty file goes');
  records.put(b, record('gd', '6'));
  records.prune((id) => id === b);
  assert.deepEqual([records.list(a).length, records.list(b).length], [0, 1]);
  assert.throws(() => records.list('../send'));
});
