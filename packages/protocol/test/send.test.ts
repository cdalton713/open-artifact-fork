import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, SEND_LIBRARY_ROUTES, SEND_PROVIDERS, sendFieldsProblem, sendLength, sendProviderOf, sendsDraftOnly, sendTargetProblem } from '../src/index.ts';

test('a target is a known service or a program, with its secrets apart from its settings', () => {
  assert.equal(sendTargetProblem({ provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: 's' } }), null);
  assert.equal(sendTargetProblem({ command: ['node', '~/bin/to-blog.mjs'], format: 'markdown', secrets: { key: '${BLOG_KEY}' } }), null);
  assert.match(sendTargetProblem({})!, /provider or command/);
  assert.match(sendTargetProblem({ provider: 'wechat', command: ['x'] })!, /provider or command/);
  assert.match(sendTargetProblem({ provider: 'nowhere' })!, /wechat, feishu, google, micropub/);
  assert.match(sendTargetProblem({ provider: 'wechat', settings: { appSecret: 's' } })!, /it is a secret/);
  assert.match(sendTargetProblem({ provider: 'wechat', secrets: { appId: 'wx1' } })!, /not a secret/);
  assert.match(sendTargetProblem({ provider: 'wechat', settings: { nope: 'x' } })!, /no such setting/);
  assert.match(sendTargetProblem({ provider: 'wechat', settings: { appId: 'wx1\r\nX: y' } })!, /one line/);
  assert.match(sendTargetProblem({ provider: 'feishu', settings: { region: 'mars' } })!, /feishu, lark/);
  assert.equal(sendTargetProblem({ provider: 'micropub', settings: { endpoint: 'https://example.com/micropub' }, secrets: { token: 't' } }), null);
  assert.match(sendTargetProblem({ provider: 'micropub', settings: { endpoint: 'https://example.com/micropub', token: 't' } })!, /it is a secret/);
  assert.match(sendTargetProblem({ command: ['x'], format: 'pptx' })!, /article, docx/);
  assert.match(sendTargetProblem({ command: ['x'], secrets: { other: 'y' } })!, /one secret/);
});

test('every service says its settings and fields once', () => {
  for (const info of SEND_PROVIDERS) {
    for (const list of [info.settings, info.fields]) assert.equal(new Set(list.map((entry) => entry.name)).size, list.length, info.id);
    assert.ok(info.settings.some((setting) => setting.secret && setting.required), info.id);
    assert.equal(!!info.article, info.format === 'article', info.id);
  }
});

test('a title and fields are counted in characters and checked before anything is sent', () => {
  const wechat = sendProviderOf('wechat')!;
  assert.equal(sendLength('👍好'), 2);
  assert.equal(sendFieldsProblem(wechat, '好'.repeat(64), { author: '宝玉', comments: true }), null);
  assert.deepEqual(sendFieldsProblem(wechat, '好'.repeat(65), {})?.data, { field: 'title', limit: 64, actual: 65 });
  assert.equal(sendFieldsProblem(wechat, ' ', {})?.code, 'missing_field');
  assert.deepEqual(sendFieldsProblem(wechat, 'x', { digest: '字'.repeat(121) })?.data, { field: 'digest', limit: 120, actual: 121 });
  assert.equal(sendFieldsProblem(wechat, 'x', { comments: 'yes' })?.code, 'invalid_request');
  assert.equal(sendFieldsProblem(wechat, 'x', { nope: 'yes' })?.code, 'invalid_request');
  assert.equal(sendFieldsProblem({ fields: [{ name: 'to', label: 'To', type: 'text', required: true }] }, 'x', {})?.code, 'missing_field');
});

test('only a draft at a service the daemon knows counts as one: not a doc, nor what a program says of itself', () => {
  assert.deepEqual(['wechat', 'feishu', 'google', 'micropub', 'nowhere'].map((provider) => sendsDraftOnly({ provider })), [true, false, false, false, false]);
  assert.equal(sendsDraftOnly({}), false);
});

test('the routes are the library’s too', () => {
  for (const [name, route] of Object.entries(SEND_LIBRARY_ROUTES)) assert.equal((LIBRARY_ROUTES as Record<string, string>)[name], route);
});
