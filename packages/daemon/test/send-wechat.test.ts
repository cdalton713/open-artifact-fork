/**
 * Sending to a WeChat Official Account (`send/providers/wechat.ts`) against a fake one
 * (`e2e/lib/fake-send-services.mjs`): a new draft and an update, each picture uploaded once, the cover reused, what is
 * refused before anything goes out, WeChat's refusals in the protocol's codes, a token taken again once, no second
 * draft after a broken connection, a stop in the middle, an animated SVG that arrives whole or is said not to have, and
 * no secret or token in anything said.
 */

import { articleJob, assertClean, failureOf, picture, rigOf, type Rig } from './send-provider-rig.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { SendErrorCode } from '@openartifactsai/protocol';
import { sendProviders } from '../src/send/providers/index.ts';
import { wechat } from '../src/send/providers/wechat.ts';
import type { SendJob } from '../src/send/provider.ts';
import { startFakeWechat, type FakeWechat, type FakeWechatOptions } from '../../../e2e/lib/fake-send-services.mjs';

const fakes: FakeWechat[] = [];
after(async () => {
  for (const fake of fakes) await fake.close();
});

async function account(options: FakeWechatOptions = {}): Promise<{ fake: FakeWechat; rig: () => Rig }> {
  const fake = await startFakeWechat(options);
  fakes.push(fake);
  return { fake, rig: () => rigOf(wechat, { appId: fake.appId, apiBase: fake.origin }, { appSecret: fake.appSecret }) };
}

const paths = (fake: FakeWechat): string[] => fake.requests.map((request) => request.path.replace('/cgi-bin/', ''));

test('a new draft: pictures and cover go up, their addresses take their places, and nothing is published', async () => {
  const { fake, rig } = await account();
  const [a, b] = [picture('image/png', 300, 'a'), picture('image/jpeg', 400, 'b')];
  const r = rig();
  const outcome = await wechat.deliver(articleJob([a, b, a], { fields: { author: '宝玉', digest: 'In short.', sourceUrl: 'https://example.com/a?b=1', comments: true } }), r.ctx);
  assert.equal(outcome.state, 'draft');
  assert.equal(outcome.url, 'https://mp.weixin.qq.com/');
  assert.equal(outcome.notes, undefined);
  const draft = fake.drafts.get(outcome.remote.id)!;
  assert.deepEqual(
    { title: draft.title, author: draft.author, digest: draft.digest, source: draft.content_source_url, comments: draft.need_open_comment, fans: draft.only_fans_can_comment, type: draft.article_type },
    { title: 'A title', author: '宝玉', digest: 'In short.', source: 'https://example.com/a?b=1', comments: 1, fans: 0, type: 'news' },
  );
  // Every picture survived WeChat's filter, so each address is one it gave; the same picture went up once.
  assert.equal(draft.content.match(/<img /g).length, 3);
  assert.ok(!draft.content.includes('oa-picture:'));
  assert.match(draft.content, /wx_fmt=png&amp;from=appmsg/);
  assert.equal(fake.asked('media/uploadimg').length, 2);
  // No cover was chosen: the first picture is it.
  const material = fake.materials.get(draft.thumb_media_id)!;
  assert.equal(material.type, 'image');
  assert.equal(material.bytes.length, 300);
  assert.deepEqual(outcome.remote.keep, { [a.key]: draft.thumb_media_id });
  assert.deepEqual(new Set(paths(fake)), new Set(['stable_token', 'media/uploadimg', 'material/add_material', 'draft/add']));
  assert.deepEqual(r.steps.map((step) => step.step).filter((step, i, all) => step !== all[i - 1]), ['connect', 'pictures', 'upload', 'create']);
  assert.deepEqual(r.steps.filter((step) => step.step === 'pictures').at(-1), { step: 'pictures', done: 2, total: 2 });
  assertClean(fake, [fake.appSecret], outcome, r.logs, r.steps);
});

test('a formula is no cover: the first other picture is, and a text with none but formulas wants one chosen', async () => {
  const { fake, rig } = await account();
  const [formula, photo] = [{ ...picture('image/png', 300, 'f'), formula: true }, picture('image/png', 400, 'p')];
  const { remote } = await wechat.deliver(articleJob([formula, photo]), rig().ctx);
  assert.deepEqual(Object.keys(remote.keep!), [photo.key]);
  assert.equal(fake.asked('media/uploadimg').length, 2, 'it is in the text all the same');
  assert.equal((await failureOf(wechat.deliver(articleJob([formula]), rig().ctx))).data?.field, 'cover');
});

test('the summary is the start of the text unless one is given, and an empty one stays empty', async () => {
  const { fake, rig } = await account();
  const long = await wechat.deliver(articleJob([picture()], { digest: '字'.repeat(130) }), rig().ctx);
  assert.equal(fake.drafts.get(long.remote.id)!.digest, '字'.repeat(120));
  const empty = await wechat.deliver(articleJob([picture()], { fields: { digest: '' } }), rig().ctx);
  assert.equal(fake.drafts.get(empty.remote.id)!.digest, '');
});

test('an update replaces the draft and reuses its cover while that stays the same', async () => {
  const { fake, rig } = await account();
  const cover = picture('image/gif', 500, 'cover');
  const first = await wechat.deliver(articleJob([picture()], { pictures: { cover } }), rig().ctx);
  const again = await wechat.deliver(articleJob([picture()], { title: 'Changed', pictures: { cover }, previous: first.remote }), rig().ctx);
  assert.equal(again.state, 'draft');
  assert.equal(again.remote.id, first.remote.id);
  assert.equal(fake.drafts.size, 1);
  assert.equal(fake.drafts.get(first.remote.id)!.title, 'Changed');
  assert.equal(fake.materials.size, 1);
  assert.ok(!Array.isArray(fake.asked('draft/update')[0]!.json.articles));
  const other = picture('image/png', 600, 'other');
  const third = await wechat.deliver(articleJob([picture()], { pictures: { cover: other }, previous: again.remote }), rig().ctx);
  assert.equal(fake.materials.size, 2);
  assert.deepEqual(Object.keys(third.remote.keep!), [other.key]);
});

test('a draft that was published or deleted is previous_gone, before any picture goes up', async () => {
  const { fake, rig } = await account();
  const first = await wechat.deliver(articleJob([picture()]), rig().ctx);
  fake.removeDraft(first.remote.id);
  const uploads = fake.asked('media/uploadimg').length;
  const failure = await failureOf(wechat.deliver(articleJob([picture()], { previous: first.remote }), rig().ctx));
  assert.equal(failure.code, 'previous_gone');
  assert.equal(fake.asked('media/uploadimg').length, uploads);
  assert.equal(fake.drafts.size, 0);
  // Gone between the look and the write: the same answer.
  const second = await wechat.deliver(articleJob([picture()]), rig().ctx);
  fake.fail('draft/update', { errcode: 40007, errmsg: 'invalid media_id' }, { times: 9 });
  assert.equal((await failureOf(wechat.deliver(articleJob([picture()], { previous: second.remote }), rig().ctx))).code, 'previous_gone');
  assert.equal(fake.drafts.size, 1);
});

test('a kept cover the account has deleted is uploaded again', async () => {
  const { fake, rig } = await account();
  const cover = picture('image/png', 500, 'cover');
  const first = await wechat.deliver(articleJob([], { pictures: { cover } }), rig().ctx);
  fake.removeMaterial(first.remote.keep![cover.key]!);
  const again = await wechat.deliver(articleJob([], { pictures: { cover }, previous: first.remote }), rig().ctx);
  assert.equal(again.remote.id, first.remote.id);
  assert.notEqual(again.remote.keep![cover.key], first.remote.keep![cover.key]);
});

test('after a send that failed, its pictures and its cover are used again; a cover the account has deleted goes up anew', async () => {
  const { fake, rig } = await account();
  const [one, two] = [picture('image/png', 300, 'one'), picture('image/png', 310, 'two')];
  const here = rig();
  fake.fail('draft/add', { errcode: 45003, errmsg: 'title size out of limit' });
  const job = (): SendJob => articleJob([one, two], { pictures: { cover: one } });
  await failureOf(wechat.deliver(job(), here.ctx));
  const went = (): number[] => [fake.asked('media/uploadimg').length, fake.asked('material/add_material').length];
  assert.deepEqual(went(), [2, 1]);
  // The same picture in the text and as the cover: an address for the one, an id for the other.
  assert.equal(here.left.size, 3);
  fake.fail('draft/add', { errcode: 45003, errmsg: 'title size out of limit' });
  await failureOf(wechat.deliver(job(), here.ctx));
  assert.deepEqual(went(), [2, 1], 'nothing goes up twice');
  fake.removeMaterial(here.left.get(`cover:${one.key}`)!);
  const outcome = await wechat.deliver(job(), here.ctx);
  assert.equal(outcome.state, 'draft');
  assert.deepEqual(went(), [2, 2], 'only the cover that is gone');
  assert.ok([...here.left.values()].filter((is) => is.startsWith('http')).every((address) => String(fake.drafts.get(outcome.remote.id)!.content).replaceAll('&amp;', '&').includes(address)));
  assertClean(fake, [fake.appSecret], here.logs);
});

test('an account that wants a thumb gets one when the cover fits', async () => {
  const { fake, rig } = await account({ thumbOnly: true });
  const small = await wechat.deliver(articleJob([], { pictures: { cover: picture('image/jpeg', 2000) } }), rig().ctx);
  assert.equal(fake.materials.get(fake.drafts.get(small.remote.id)!.thumb_media_id)!.type, 'thumb');
  for (const cover of [picture('image/png', 2000), picture('image/jpeg', 70_000)]) {
    const failure = await failureOf(wechat.deliver(articleJob([], { pictures: { cover } }), rig().ctx));
    assert.equal(failure.code, 'upstream_error');
    assert.equal(failure.data?.field, 'cover');
    assert.equal(failure.data?.upstream?.code, 40007);
  }
});

test('what WeChat would refuse is said first, with nothing sent', async () => {
  const { fake } = await account();
  const p = picture();
  const refused: [string, SendJob, SendErrorCode, string][] = [
    ['no picture at all', articleJob([]), 'missing_field', 'cover'],
    ['a long title', articleJob([p], { title: '题'.repeat(65) }), 'too_large', 'title'],
    ['no title', articleJob([p], { title: ' ' }), 'missing_field', 'title'],
    ['a long author', articleJob([p], { fields: { author: 'a'.repeat(17) } }), 'too_large', 'author'],
    ['a long summary', articleJob([p], { fields: { digest: 'd'.repeat(121) } }), 'too_large', 'digest'],
    ['many characters', articleJob([p], { characters: 50_001 }), 'too_large', 'text'],
    ['much formatting', articleJob([p], { html: `<p>${'<b></b>'.repeat(150_000)}</p>` }), 'too_large', 'text'],
    ['a source that is no address', articleJob([p], { fields: { sourceUrl: 'javascript:alert(1)' } }), 'invalid_request', 'sourceUrl'],
    ['a long source', articleJob([p], { fields: { sourceUrl: `https://example.com/${'a'.repeat(1100)}` } }), 'too_large', 'sourceUrl'],
    ['a cover of another type', articleJob([p], { pictures: { cover: { ...p, mime: 'image/webp' } } }), 'invalid_request', 'cover'],
    ['a large cover', articleJob([p], { pictures: { cover: { ...p, bytes: 11_000_000 } } }), 'too_large', 'cover'],
    ['a large picture', articleJob([{ ...p, bytes: 1_100_000 }]), 'too_large', 'pictures'],
  ];
  for (const [name, job, code, field] of refused) {
    const failure = await failureOf(() => wechat.check!(job));
    assert.equal(failure.code, code, name);
    assert.equal(failure.data?.field, field, name);
  }
  wechat.check!(articleJob([p], { title: '题'.repeat(64), characters: 50_000, fields: { author: '😀'.repeat(16) } }));
  assert.equal(fake.requests.length, 0);
});

test('the API address is https, or this computer', async () => {
  for (const apiBase of ['http://proxy.example.com', 'ftp://proxy.example.com', 'proxy', 'https://user:pass@proxy.example.com', 'https://proxy.example.com/?key=1']) {
    const failure = await failureOf(() => wechat.checkSettings!({ appId: 'wx', apiBase }));
    assert.equal(failure.code, 'invalid_request', apiBase);
    assert.equal(failure.data?.field, 'apiBase');
    assert.ok(!JSON.stringify(failure.toError()).includes('pass@'));
  }
  for (const apiBase of ['', 'https://api.weixin.qq.com', 'https://proxy.example.com/wechat/', 'http://127.0.0.1:8080']) wechat.checkSettings!({ appId: 'wx', apiBase });
  // A path of a proxy is kept.
  const { fake, rig } = await account();
  const r = rig();
  r.ctx.settings.apiBase = `${fake.origin}/wechat/`;
  await wechat.test(r.ctx);
  assert.equal(fake.requests[0]!.path, '/wechat/cgi-bin/stable_token');
});

test('the test takes a token and nothing else, every time', async () => {
  const { fake, rig } = await account();
  await wechat.test(rig().ctx);
  await wechat.test(rig().ctx);
  assert.deepEqual(paths(fake), ['stable_token', 'stable_token']);
  assert.deepEqual(fake.requests[0]!.json, { grant_type: 'client_credential', appid: fake.appId, secret: fake.appSecret });
  assert.deepEqual(fake.requests[0]!.query, {});
});

test('a token is kept between sends, and taken again once when WeChat refuses it', async () => {
  const { fake, rig } = await account();
  await wechat.deliver(articleJob([picture()]), rig().ctx);
  await wechat.deliver(articleJob([picture()]), rig().ctx);
  assert.equal(fake.asked('stable_token').length, 1);
  fake.expireTokens();
  await wechat.deliver(articleJob([picture('image/png', 300, 'x'), picture('image/png', 300, 'y'), picture('image/png', 300, 'z')]), rig().ctx);
  assert.equal(fake.asked('stable_token').length, 2);
  // Refused at the draft itself: nothing was made, so it is asked again.
  fake.fail('draft/add', { errcode: 40001, errmsg: 'invalid credential' });
  await wechat.deliver(articleJob([picture()]), rig().ctx);
  assert.equal(fake.drafts.size, 4);
  fake.fail('draft/add', { errcode: 42001, errmsg: 'access_token expired' }, { times: 2 });
  const failure = await failureOf(wechat.deliver(articleJob([picture()]), rig().ctx));
  assert.equal(failure.code, 'bad_credentials');
  assert.equal(fake.drafts.size, 4);
});

test('an address that is not on the whitelist is named', async () => {
  const { fake, rig } = await account({ allowed: false, ip: '198.51.100.23' });
  const failure = await failureOf(wechat.test(rig().ctx));
  assert.equal(failure.code, 'ip_not_allowed');
  assert.equal(failure.data?.ip, '198.51.100.23');
  assert.match(failure.message, /198\.51\.100\.23/);
  assert.match(failure.fix!, /whitelist/);
  fake.fail('stable_token', { errcode: 40164, errmsg: 'invalid ip 2001:db8::7, not in whitelist' });
  assert.equal((await failureOf(wechat.test(rig().ctx))).data?.ip, '2001:db8::7');
  fake.fail('stable_token', { errcode: 40164, errmsg: 'invalid ip' });
  const unnamed = await failureOf(wechat.test(rig().ctx));
  assert.equal(unnamed.code, 'ip_not_allowed');
  assert.equal(unnamed.data?.ip, undefined);
  for (const errcode of [61004, 89503, 89506, 89507]) {
    fake.fail('stable_token', { errcode, errmsg: 'x' });
    assert.equal((await failureOf(wechat.test(rig().ctx))).code, 'ip_not_allowed', String(errcode));
  }
});

test('WeChat’s refusals in our codes', async () => {
  const { fake, rig } = await account();
  const cases: [string, number, SendErrorCode, string?][] = [
    ['stable_token', 40013, 'bad_credentials'],
    ['stable_token', 40125, 'bad_credentials'],
    ['stable_token', 40243, 'bad_credentials'],
    ['stable_token', 45009, 'rate_limited'],
    ['stable_token', 45011, 'rate_limited'],
    ['uploadimg', 40005, 'invalid_request', 'pictures'],
    ['uploadimg', 40009, 'too_large', 'pictures'],
    ['add_material', 40005, 'invalid_request', 'cover'],
    ['add_material', 40009, 'too_large', 'cover'],
    ['add_material', 48001, 'bad_credentials'],
    ['draft/add', 45002, 'too_large', 'text'],
    ['draft/add', 45003, 'too_large', 'title'],
    ['draft/add', 45004, 'too_large', 'digest'],
    ['draft/add', 45166, 'invalid_request', 'text'],
    ['draft/add', 41039, 'invalid_request', 'sourceUrl'],
    ['draft/add', 48001, 'bad_credentials'],
    ['draft/add', 53404, 'upstream_error'],
    ['draft/add', -1, 'upstream_error'],
  ];
  for (const [path, errcode, code, field] of cases) {
    const name = `${path} ${errcode}`;
    // A token kept from the case before would skip the first call.
    fake.expireTokens();
    const r = rig();
    if (path === 'stable_token') r.ctx.settings.apiBase = `${fake.origin}/${errcode}`;
    fake.fail(path, { errcode, errmsg: `no good secret=${fake.appSecret} rid: 1` });
    const failure = await failureOf(wechat.deliver(articleJob([picture()]), r.ctx));
    assert.equal(failure.code, code, name);
    assert.equal(failure.data?.field, field, name);
    assert.equal(failure.data?.upstream?.code, errcode, name);
    assert.equal(fake.drafts.size, 0, name);
    assertClean(fake, [fake.appSecret], failure, r.logs);
  }
});

test('a link WeChat refuses the text for is written out, the text goes once more, and the person is told', async () => {
  const { fake, rig } = await account();
  const good = 'https://mp.weixin.qq.com/s/there';
  const gone = 'https://mp.weixin.qq.com/s?__biz=a&amp;mid=gone';
  const html = (...links: string[]) => `<section><p>${links.map((href) => `<a href="${href}" style="color:#2171ca">see</a>`).join(' ')}</p></section>`;
  const kept = await wechat.deliver(articleJob([picture()], { html: html(good) }), rig().ctx);
  assert.ok(fake.drafts.get(kept.remote.id)!.content.includes(html(good)));
  assert.equal(kept.notes, undefined);

  fake.requests.length = 0;
  const sent = await wechat.deliver(articleJob([picture()], { html: html(good, gone) }), rig().ctx);
  assert.equal(fake.drafts.size, 2);
  assert.ok(fake.drafts.get(sent.remote.id)!.content.includes(`<p>see <span style="word-break:break-all">(${good})</span> see <span style="word-break:break-all">(${gone})</span></p>`));
  assert.deepEqual(sent.notes, [{ code: 'kept_as_text', what: 'link (its address)', count: 2 }]);
  assert.deepEqual([fake.asked('draft/add').length, fake.asked('media/uploadimg').length, fake.asked('material/add_material').length], [2, 1, 1], 'only the text goes again');

  // Not the links: what it said first is what the person reads, and there is no third try.
  fake.requests.length = 0;
  fake.fail('draft/add', { errcode: 45166, errmsg: 'invalid content' }, { times: 3 });
  const failure = await failureOf(wechat.deliver(articleJob([picture()], { html: html(good) }), rig().ctx));
  assert.deepEqual([failure.code, failure.data?.field, fake.asked('draft/add').length], ['invalid_request', 'text', 2]);
});

test('an account that cannot have comments gets the draft without them, new or replaced, and the person is told', async () => {
  const { fake, rig } = await account({ comments: false });
  const off = [{ code: 'warning', what: 'Comments are off: this account cannot open them.', count: 1 }];
  const job = { fields: { comments: true } };
  const made = await wechat.deliver(articleJob([picture()], job), rig().ctx);
  assert.deepEqual(made.notes, off);
  assert.deepEqual([fake.drafts.size, fake.drafts.get(made.remote.id)!.need_open_comment], [1, 0]);
  assert.deepEqual([fake.asked('draft/add').length, fake.asked('media/uploadimg').length, fake.asked('material/add_material').length], [2, 1, 1], 'only the text goes again');

  const again = await wechat.deliver(articleJob([picture()], { ...job, previous: made.remote }), rig().ctx);
  assert.deepEqual([again.remote.id, again.notes, fake.drafts.size], [made.remote.id, off, 1]);

  // Not asked for: nothing to tell. Refused for it all the same: said, not tried for ever.
  assert.equal((await wechat.deliver(articleJob([picture()]), rig().ctx)).notes, undefined);
  fake.requests.length = 0;
  fake.fail('draft/add', { errcode: 88000, errmsg: 'without comment privilege' }, { times: 3 });
  const failure = await failureOf(wechat.deliver(articleJob([picture()], job), rig().ctx));
  assert.deepEqual([failure.code, failure.data?.field, fake.asked('draft/add').length], ['invalid_request', 'comments', 2]);
});

test('only followers can comment when that is chosen, and only while comments are open', async () => {
  const { fake, rig } = await account();
  const sent = async (fields: Record<string, boolean>): Promise<unknown[]> => {
    const draft = fake.drafts.get((await wechat.deliver(articleJob([picture()], { fields }), rig().ctx)).remote.id)!;
    return [draft.need_open_comment, draft.only_fans_can_comment];
  };
  assert.deepEqual(await sent({ comments: true, fansOnly: true }), [1, 1]);
  assert.deepEqual(await sent({ comments: true, fansOnly: false }), [1, 0]);
  assert.deepEqual(await sent({ comments: false, fansOnly: true }), [0, 0]);
  // An account without comments: the second try leaves both out.
  fake.state.comments = false;
  assert.deepEqual(await sent({ comments: true, fansOnly: true }), [0, 0]);
});

test('a broken connection makes no second draft; a read, a token and a picture are tried again', async () => {
  const { fake, rig } = await account();
  const r = rig();
  fake.drop('draft/add');
  const failure = await failureOf(wechat.deliver(articleJob([picture()]), r.ctx));
  assert.equal(failure.code, 'uncertain');
  assert.equal(fake.asked('draft/add').length, 1);
  assert.equal(fake.drafts.size, 1);
  assertClean(fake, [fake.appSecret], failure, r.logs);
  // An answer in someone else's words (a gateway between) says just as little.
  fake.fail('draft/add', 'bad gateway', { status: 502 });
  assert.equal((await failureOf(wechat.deliver(articleJob([picture()]), rig().ctx))).code, 'uncertain');
  assert.equal(fake.asked('draft/add').length, 2);

  fake.expireTokens();
  fake.drop('stable_token');
  fake.drop('uploadimg', { made: false });
  fake.fail('add_material', 'busy', { status: 503 });
  const outcome = await wechat.deliver(articleJob([picture()]), rig().ctx);
  assert.equal(outcome.state, 'draft');
  // The same text in the same draft twice is the same draft.
  fake.drop('draft/update');
  await wechat.deliver(articleJob([picture()], { previous: outcome.remote }), rig().ctx);
  assert.equal(fake.asked('draft/update').length, 2);
  assert.equal(fake.drafts.size, 2);
});

test('a service that cannot be reached, or that redirects, is upstream_error without its address', async () => {
  const { fake, rig } = await account();
  const r = rig();
  const token = await wechat.deliver(articleJob([picture()]), r.ctx).then(() => fake.tokens()[0]!);
  fake.fail('draft/add', {}, { status: 302, headers: { location: 'http://127.0.0.1:9/elsewhere' } });
  const moved = await failureOf(wechat.deliver(articleJob([picture()]), rig().ctx));
  assert.equal(moved.code, 'upstream_error');
  assert.equal(fake.drafts.size, 1);
  assertClean(fake, [fake.appSecret, token], moved);
  const closed = await startFakeWechat();
  await closed.close();
  const down = rigOf(wechat, { appId: 'wx', apiBase: closed.origin }, { appSecret: 'not-a-real-secret' });
  const failure = await failureOf(wechat.test(down.ctx));
  assert.equal(failure.code, 'upstream_error');
  assertClean(fake, ['not-a-real-secret'], failure, down.logs);
});

test('a stop in the middle of an upload ends the send, and one at the draft says it may be there', async () => {
  const { fake, rig } = await account();
  const pictures = ['a', 'b', 'c', 'd', 'e'].map((seed) => picture('image/png', 300, seed));
  const r = rig();
  const held = fake.hold('uploadimg');
  const sending = failureOf(wechat.deliver(articleJob(pictures), r.ctx));
  await held.arrived;
  r.stop.abort();
  const failure = await sending;
  held.release();
  assert.equal(failure.code, 'cancelled');
  assert.equal(fake.asked('draft/add').length, 0);
  assert.ok(fake.asked('uploadimg').length <= 5);

  const late = rig();
  const atDraft = fake.hold('draft/add');
  const second = failureOf(wechat.deliver(articleJob([picture()]), late.ctx));
  await atDraft.arrived;
  late.stop.abort();
  const stopped = await second;
  atDraft.release();
  assert.equal(stopped.code, 'cancelled');
  assert.match(stopped.fix!, /Look in WeChat/);

  const slow = rig();
  const timed = fake.hold('draft/add');
  const third = failureOf(wechat.deliver(articleJob([picture()]), slow.ctx));
  await timed.arrived;
  slow.stop.abort(new DOMException('too long', 'TimeoutError'));
  assert.equal((await third).code, 'uncertain');
  timed.release();
});

test('a picture the text names and nothing holds leaves the text, and is counted', async () => {
  const { fake, rig } = await account();
  const outcome = await wechat.deliver(articleJob([picture()], { html: '<p>One<img src="oa-picture:p1">two<img alt="x" src="oa-picture:p9"></p>' }), rig().ctx);
  assert.deepEqual(outcome.notes, [{ code: 'dropped', what: 'image', count: 1 }]);
  assert.equal(fake.asked('draft/add')[0]!.json.articles[0].content.match(/<img /g).length, 1);
});

/** An article with an animated SVG: a picture in an `<img>`, one in the SVG and a background, and five animations. */
const ANIMATED =
  '<section style="background-image:url(oa-picture:p2)"><img src="oa-picture:p1"><svg viewBox="0 0 10 10"><image href="oa-picture:p2" width="10" height="10"></image>' +
  '<rect width="5" height="5"><animate attributeName="opacity" values="0;1" dur="1s" begin="click"></animate><animate attributeName="x" values="0;1" dur="1s"></animate>' +
  '<animateTransform attributeName="transform" type="rotate" values="0;9" keySplines="0 0 1 1" calcMode="spline" dur="1s"></animateTransform><set attributeName="visibility" to="hidden" begin="2s"></set></rect></svg></section>';
const animated = (more: Partial<SendJob> = {}): SendJob => articleJob([picture('image/png', 300, 'a'), picture('image/jpeg', 400, 'b')], { html: ANIMATED, ...more });

test('an animated SVG arrives as it is, its pictures and a background at WeChat’s addresses, and is read back', async () => {
  const { fake, rig } = await account();
  const outcome = await wechat.deliver(animated(), rig().ctx);
  const [png, jpg] = [...fake.pictures.keys()].sort((a, b) => b.indexOf('mmbiz_png') - a.indexOf('mmbiz_png')).map((address) => address.replace(/&/g, '&amp;'));
  // An <img> has the address as it was given; what WeChat does not read itself is loaded over https.
  const secure = jpg!.replace('http:', 'https:');
  const content = ANIMATED.replace('oa-picture:p1', png!).replaceAll('oa-picture:p2', secure);
  assert.equal(fake.drafts.get(outcome.remote.id)!.content, content);
  assert.equal(outcome.notes, undefined);
  assert.equal(fake.asked('draft/get').length, 1);
  // In other letters nothing is lost. An update is looked at too.
  fake.state.lowers = true;
  const again = await wechat.deliver(animated({ previous: outcome.remote }), rig().ctx);
  assert.match(fake.drafts.get(again.remote.id)!.content, /<animatetransform attributename=/);
  assert.equal(again.notes, undefined);
});

test('what WeChat took out of an animated SVG is said, by its kind and how many', async () => {
  const { fake, rig } = await account({ removes: ['animate', 'set'] });
  const outcome = await wechat.deliver(animated(), rig().ctx);
  assert.deepEqual(outcome.notes, [
    { code: 'dropped', what: 'SVG animate element', count: 2 },
    { code: 'dropped', what: 'SVG set element', count: 1 },
  ]);
  // A text without an SVG is not read back.
  const before = fake.asked('draft/get').length;
  await wechat.deliver(articleJob([picture()]), rig().ctx);
  assert.equal(fake.asked('draft/get').length, before);
});

test('a draft that cannot be read back is made all the same, once, and the person is told', async () => {
  const unseen = [{ code: 'warning', what: 'The draft could not be read back, so whether WeChat kept its animations is not known.', count: 1 }];
  const { fake, rig } = await account();
  // 40007 from the look is not the answer to the draft: nothing is written again.
  fake.fail('draft/get', { errcode: 40007, errmsg: 'invalid media_id' });
  assert.deepEqual((await wechat.deliver(animated(), rig().ctx)).notes, unseen);
  fake.fail('draft/get', { news_item: [] });
  assert.deepEqual((await wechat.deliver(animated(), rig().ctx)).notes, unseen);
  // Stopped while it looks: the draft is there, so it is said.
  const held = fake.hold('draft/get');
  const r = rig();
  const sending = wechat.deliver(animated(), r.ctx);
  await held.arrived;
  r.stop.abort(new DOMException('The send was stopped.', 'AbortError'));
  const outcome = await sending;
  held.release();
  assert.ok(fake.drafts.has(outcome.remote.id));
  assert.deepEqual(outcome.notes, unseen);
  assert.equal(fake.asked('draft/add').length, 3);
});

test('an SVG picture the text names and nothing holds leaves it, with what animates it', async () => {
  const { fake, rig } = await account();
  const outcome = await wechat.deliver(articleJob([picture()], { html: '<p>x</p><svg><image href="oa-picture:p9"><animate attributeName="x"></animate></image><rect></rect></svg>' }), rig().ctx);
  assert.equal(fake.drafts.get(outcome.remote.id)!.content, '<p>x</p><svg><rect></rect></svg>');
  assert.deepEqual(outcome.notes, [{ code: 'dropped', what: 'image', count: 1 }]);
});

test('there is a provider for every service of the protocol', async () => {
  const { SEND_PROVIDERS } = await import('@openartifactsai/protocol');
  assert.deepEqual(sendProviders.map((provider) => provider.info), [...SEND_PROVIDERS]);
  for (const provider of sendProviders) assert.equal(!!provider.signIn, !!provider.info.signIn, provider.info.id);
});
