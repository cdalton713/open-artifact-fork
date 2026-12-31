import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, SEND_LIBRARY_ROUTES, SEND_PROVIDERS, sendFieldFrom, sendFieldsProblem, sendFilled, sendLength, sendProviderOf, sendsDraftOnly, sendTargetProblem } from '../src/index.ts';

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

test('a field for a web address takes nothing else, and says so by its own data', () => {
  const wechat = sendProviderOf('wechat')!;
  const problem = (sourceUrl: string) => sendFieldsProblem(wechat, 'x', { sourceUrl });
  for (const good of ['', '  ', 'https://example.com', ' https://example.com/a?b=c#d ', 'http://例え.jp/道', 'HTTPS://EXAMPLE.COM/']) assert.equal(problem(good), null, good);
  for (const bad of ['The title of the original', 'example.com/a', 'https://', 'https:///a', 'https://exa mple.com', 'ftp://example.com', 'javascript:alert(1)', 'see https://example.com']) {
    assert.deepEqual([problem(bad)?.code, problem(bad)?.data], ['invalid_request', { field: 'sourceUrl', expected: 'url' }], bad);
  }
  assert.match(problem('x')!.fix!, /leave it empty/);
  assert.doesNotMatch(sendFieldsProblem({ fields: [{ name: 'to', label: 'To', type: 'text', format: 'url', required: true }] }, 'x', { to: 'x' })!.fix!, /empty/);
});

test('a doc’s own properties fill the fields called as they are, but never a switch and nothing a field would refuse', () => {
  const fields = [
    { name: 'digest', label: 'Summary', type: 'textarea' as const, maxLength: 20 },
    { name: 'tags', label: 'Tags', type: 'text' as const },
    { name: 'cover', label: 'Cover', type: 'picture' as const },
    { name: 'publish', label: 'Publish at once', type: 'switch' as const },
    { name: 'section', label: '栏目', type: 'choice' as const, choices: [{ id: 'translations', label: '翻译' }] },
    { name: 'source-url', label: 'Original', type: 'text' as const, format: 'url' as const },
  ];
  const pictures = [{ ref: 'blob/1', alt: '', w: 1, h: 1 }];
  const filled = (properties: Record<string, string>, last?: Record<string, unknown>) => sendFilled(fields, { pictures, properties }, last);
  assert.deepEqual(filled({ Summary: 'Short.', keywords: 'a, b', cover: 'blob/1', publish: 'true', section: '翻译', source_url: ' https://example.com/a ' }), { digest: 'Short.', tags: 'a, b', cover: 'blob/1', section: 'translations', 'source-url': 'https://example.com/a' });
  assert.deepEqual(filled({ 栏目: 'Translations' }), { section: 'translations' }, 'by the label, and whatever its case');
  assert.deepEqual(filled({ digest: 'much too long for the field', cover: '/etc/passwd', section: 'news', 'source-url': 'a title' }), {});
  assert.deepEqual(filled({ tags: 'a', 'source-url': 'https://example.com' }, { tags: '' }), { 'source-url': 'https://example.com' }, 'what was sent before stands, also when it was emptied');
  assert.equal(sendFieldFrom(fields[1]!, { pictures }), undefined);
  assert.equal(sendFieldFrom(sendProviderOf('wechat')!.fields.find((field) => field.name === 'sourceUrl')!, { pictures, properties: { 'source-url': 'https://example.com' } }), 'https://example.com');
});

test('only a draft at a service the daemon knows counts as one: not a doc, nor what a program says of itself', () => {
  assert.deepEqual(['wechat', 'feishu', 'google', 'micropub', 'nowhere'].map((provider) => sendsDraftOnly({ provider })), [true, false, false, false, false]);
  assert.equal(sendsDraftOnly({}), false);
});

test('the routes are the library’s too', () => {
  for (const [name, route] of Object.entries(SEND_LIBRARY_ROUTES)) assert.equal((LIBRARY_ROUTES as Record<string, string>)[name], route);
});
