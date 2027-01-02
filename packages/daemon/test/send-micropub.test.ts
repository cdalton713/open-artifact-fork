/**
 * Sending to a blog or website that speaks Micropub (`send/providers/micropub.ts`) against a fake one
 * (`e2e/lib/fake-send-services.mjs`) that answers as each known kind of server does: what is posted and what an update
 * changes, a post changed or deleted there since, an answer that was lost, files on another host, a site's own
 * description with wrong parts in it, its refusals in the protocol's codes, the check of an endpoint, and no token in
 * anything said.
 */

import { after as next, articleJob, assertClean, failureOf, picture, rigOf, video, type Rig } from './send-provider-rig.ts';
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import type { SendCheckStep, SendErrorCode } from '@openartifactsai/protocol';
import type { SendExamination, SendJob } from '../src/send/provider.ts';
import { micropub, micropubWith } from '../src/send/providers/micropub.ts';
import { siteConfigOf, siteDescription } from '../src/send/providers/micropub-site.ts';
import { startFakeMicropub, type FakeMicropub, type FakeMicropubMode, type FakeMicropubOptions } from '../../../e2e/lib/fake-send-services.mjs';

const quick = micropubWith({ sourceWaitMs: 5, againMs: 5 });
const closing: (() => unknown)[] = [];
after(async () => {
  for (const close of closing) await close();
});

async function site(options: FakeMicropubOptions = {}): Promise<{ fake: FakeMicropub; rig: () => Rig; settings: Record<string, string>; secrets: Record<string, string> }> {
  const fake = await startFakeMicropub(options);
  closing.push(() => fake.close());
  const settings = { endpoint: fake.endpoint };
  const secrets = { token: fake.token };
  return { fake, settings, secrets, rig: () => rigOf(quick, settings, secrets) };
}

const HTML = (...names: string[]): string => `<p>Words.</p>${names.map((name) => `<figure><img src="oa-picture:${name}" alt="${name}" width="10" height="10"></figure>`).join('')}`;
const MARKDOWN = (...names: string[]): string => `Words.\n${names.map((name) => `\n![${name}](oa-picture:${name})\n`).join('')}`;
const VIDEO = '<video src="oa-video:v1" controls preload="metadata"><a href="oa-video:v1">▶ clip 1</a></video>';
/** The bodies of what changed or made a post. */
const written = (fake: FakeMicropub): any[] => fake.asked('/micropub', 'POST').map((request) => request.json);

test('a new post: a draft with its files, its Markdown and what the form says, each as a property', async () => {
  const { fake, rig } = await site();
  const here = rig();
  const [p1, cover] = [picture('image/png', 300, 'one'), picture('image/jpeg', 300, 'cover')];
  // The second picture is the first one again: it goes up once.
  const job = articleJob([p1, p1], {
    title: '一篇文章 & more',
    html: HTML('p1', 'p2'),
    markdown: MARKDOWN('p1', 'p2'),
    fields: { digest: ' A summary. ', tags: 'one, 二，三、one,', slug: 'my-post', publish: false, series: 'notes', pinned: true, note: '' },
    pictures: { cover },
  });
  const outcome = await quick.deliver(job, here.ctx);

  assert.equal(fake.files.size, 2);
  const [first, second] = [...fake.files].map(([name, file]) => ({ address: `${fake.origin}/files/${name}`, file }));
  assert.deepEqual([first!.file.type, second!.file.type], ['image/png', 'image/jpeg']);
  assert.match(first!.file.name, /^picture-[0-9a-f]{16}\.png$/);
  assert.match(second!.file.name, /^cover-[0-9a-f]{16}\.jpg$/);
  const [body] = written(fake);
  assert.deepEqual(body, {
    type: ['h-entry'],
    properties: {
      name: ['一篇文章 & more'],
      content: [{ html: `<p>Words.</p>${['p1', 'p2'].map((alt) => `<figure><img src="${first!.address}" alt="${alt}" width="10" height="10"></figure>`).join('')}`, value: `Words.\n\n![p1](${first!.address})\n\n![p2](${first!.address})\n` }],
      summary: ['A summary.'],
      category: ['one', '二', '三'],
      'mp-slug': ['my-post'],
      series: ['notes'],
      pinned: [true],
      featured: [second!.address],
      'post-status': ['draft'],
    },
  });
  const [request] = fake.asked('/micropub', 'POST');
  assert.match(request!.headers['idempotency-key']!, /^"[0-9a-f-]{36}"$/);
  assert.equal(request!.headers.authorization, `Bearer ${fake.token}`);

  const address = `${fake.origin}/posts/my-post`;
  assert.equal(outcome.state, 'draft');
  assert.equal(outcome.remote.id, address);
  // The site answers an address that shows the draft, which its own does not.
  assert.match(outcome.url!, /\/posts\/my-post\?preview=[0-9a-f]{16}$/);
  assert.equal(outcome.remote.url, outcome.url);
  assert.ok(outcome.remote.version);
  assert.deepEqual(outcome.remote.keep, { [p1.key]: first!.address, [cover.key]: second!.address, 'field:cover': cover.key });
  assert.deepEqual(outcome.notes, []);
  assert.deepEqual(here.steps, [{ step: 'connect' }, { step: 'pictures', done: 0, total: 2 }, { step: 'pictures', done: 1, total: 2 }, { step: 'pictures', done: 2, total: 2 }, { step: 'create' }, { step: 'wait' }]);
  assertClean(fake, [], here.logs, here.steps, { ...outcome, url: '', remote: { ...outcome.remote, url: '' } });
});

test('publishing is said in so many words, and a site without drafts is told nothing of them', async () => {
  const { fake, rig } = await site();
  const outcome = await quick.deliver(articleJob([], { fields: { publish: true } }), rig().ctx);
  assert.equal(outcome.state, 'created');
  assert.equal(outcome.url, `${fake.origin}/posts/a-title`);
  assert.deepEqual(written(fake)[0].properties['post-status'], ['published']);

  const open = await site({ describe: { properties: ['summary'] } });
  const refused = await failureOf(quick.deliver(articleJob([]), open.rig().ctx));
  assert.equal(refused.code, 'invalid_request');
  assert.equal(refused.message, 'This site keeps no drafts: a post is public as soon as it is sent.');
  assert.deepEqual(refused.data, { field: 'publish' });
  assert.equal(open.fake.posts.size, 0);
  assert.equal((await quick.deliver(articleJob([], { fields: { publish: true } }), open.rig().ctx)).state, 'created');
  assert.equal('post-status' in written(open.fake)[0].properties, false);
});

test('an update sends the text, and only what else differs from the last send', async () => {
  const { fake, rig } = await site();
  const [p1, p2, cover] = [picture('image/png', 300, 'one'), picture('image/png', 300, 'two'), picture('image/png', 300, 'cover')];
  const before = articleJob([p1], { html: HTML('p1'), fields: { digest: 'A summary.', tags: 'one,two', publish: false, series: 'notes', cover: 'blob/1' }, pictures: { cover } });
  const made = await quick.deliver(before, rig().ctx);
  const uploads = (): number => fake.asked('/media', 'POST').length;
  assert.equal(uploads(), 2);

  // The same again: no file goes up twice, and nothing but the text is replaced.
  const same = articleJob([p1], { html: HTML('p1'), fields: { digest: 'A summary.', tags: 'one, two', series: 'notes', cover: 'blob/1' }, pictures: { cover }, ...next(before, made) });
  const again = await quick.deliver(same, rig().ctx);
  assert.equal(again.state, 'updated');
  assert.equal(again.remote.id, made.remote.id);
  assert.equal(again.url, made.url);
  assert.equal(uploads(), 2);
  const [, second] = written(fake);
  assert.deepEqual(Object.keys(second), ['action', 'url', 'replace']);
  assert.deepEqual([second.action, second.url, Object.keys(second.replace)], ['update', made.remote.id, ['content']]);

  // All of it other than before. The address stays, although the title does not.
  const other = picture('image/png', 300, 'other cover');
  const changed = articleJob([p1, p2], { title: 'Another title', html: HTML('p1', 'p2'), fields: { digest: 'Another.', tags: 'two', series: 'guides', cover: 'blob/2' }, pictures: { cover: other }, ...next(same, again) });
  const third = await quick.deliver(changed, rig().ctx);
  assert.equal(uploads(), 4);
  const { replace, delete: gone } = written(fake)[2];
  assert.equal(gone, undefined);
  assert.deepEqual({ ...replace, content: 0, featured: 0 }, { content: 0, name: ['Another title'], featured: 0, summary: ['Another.'], category: ['two'], series: ['guides'], 'mp-slug': ['a-title'] });
  assert.equal(replace.featured[0], third.remote.keep![other.key]);
  assert.equal(third.remote.id, made.remote.id);

  // Emptied, and a new end of the address asked for.
  const bare = articleJob([], { title: 'Another title', fields: { digest: '', tags: '', slug: 'new-name', series: '', cover: '' }, ...next(changed, third) });
  const last = await quick.deliver(bare, rig().ctx);
  const emptied = written(fake)[3];
  assert.deepEqual(emptied.delete.sort(), ['category', 'featured', 'series', 'summary']);
  assert.deepEqual(Object.keys(emptied.replace), ['content', 'mp-slug']);
  assert.equal('field:cover' in last.remote.keep!, false);
  const post = fake.posts.get(12)!;
  assert.deepEqual(Object.keys(post.properties).sort(), ['content', 'name']);
  assert.equal(post.draft, true);
  assert.ok(written(fake).slice(1).every((one) => !('post-status' in one.replace)));
});

test('a post that a person changed there since is replaced only when told to', async () => {
  const { fake, rig } = await site();
  const before = articleJob([], { fields: { digest: 'A summary.' } });
  const made = await quick.deliver(before, rig().ctx);
  const update = (force = false): SendJob => articleJob([], { title: 'New title', fields: { digest: 'A summary.' }, force, ...next(before, made) });

  // Only its time moved: someone published it, or changed a tag.
  fake.publishPost(made.remote.id);
  const touched = await failureOf(quick.deliver(update(), rig().ctx));
  assert.equal(touched.code, 'remote_changed');
  assert.match(touched.message, /It may only have been published, or its tags changed/);

  fake.changePost(made.remote.id, { content: [{ html: '<p>Mine.</p>' }] });
  const changed = await failureOf(quick.deliver(update(), rig().ctx));
  assert.equal(changed.code, 'remote_changed');
  assert.match(changed.message, /^The text of the post was changed at /);
  assert.equal(written(fake).length, 1);

  // Over it all, with everything the person may have changed there.
  const forced = await quick.deliver(update(true), rig().ctx);
  assert.equal(forced.state, 'updated');
  assert.deepEqual(Object.keys(written(fake)[1].replace), ['content', 'name', 'summary', 'mp-slug']);
  assert.equal(fake.posts.get(12)!.draft, false);

  fake.removePost(made.remote.id);
  for (const force of [false, true]) {
    const gone = await failureOf(quick.deliver(update(force), rig().ctx));
    assert.equal(gone.code, 'previous_gone');
    assertClean(fake, [], touched, changed, gone);
  }
  assert.equal(written(fake).length, 2);
});

test('WordPress: no word of drafts, an address with a number that becomes one with a name', async () => {
  const { fake, rig } = await site({ mode: 'wordpress' });
  assert.equal((await quick.describe!(rig().ctx)).drafts, 'unknown');
  const p1 = picture();
  const before = articleJob([p1], { title: 'Old title', html: HTML('p1') });
  const made = await quick.deliver(before, rig().ctx);
  assert.equal(made.state, 'draft');
  assert.equal(made.remote.id, `${fake.origin}/?p=12`);
  assert.deepEqual(written(fake)[0].properties['post-status'], ['draft']);

  // Published there: the next title must not move it from the address readers know.
  const address = fake.publishPost(made.remote.id);
  assert.equal(address, `${fake.origin}/2026/01/old-title/`);
  const renamed = articleJob([p1], { title: 'New title', html: HTML('p1'), force: true, ...next(before, made) });
  const updated = await quick.deliver(renamed, rig().ctx);
  assert.deepEqual(written(fake)[1].replace['mp-slug'], ['old-title']);
  assert.equal(fake.addressOf(fake.posts.get(12)!), address);
  assert.equal(updated.remote.id, made.remote.id);

  // Its answer to q=source is what was sent last, not what was written in its editor since; the time still moves.
  fake.changePost(made.remote.id, { content: [{ html: '<p>Mine.</p>' }] });
  assert.equal((await failureOf(quick.deliver({ ...renamed, force: false, ...next(renamed, updated) }, rig().ctx))).code, 'remote_changed');

  fake.state.scope = false;
  const scope = await failureOf(quick.deliver(articleJob([]), rig().ctx));
  assert.equal(scope.code, 'bad_credentials');
  assert.deepEqual(scope.data!.upstream, { code: 'insufficient_scope', message: 'insufficient to create posts' });
  assert.match(scope.message, / The site says: insufficient to create posts$/);
});

test('a static site: 202 for all, no videos, and an address that a new name moves', async () => {
  const { fake, rig } = await site({ mode: 'static' });
  assert.equal((await quick.describe!(rig().ctx)).drafts, 'yes');
  const before = articleJob([picture()], {
    html: `${HTML('p1')}<figure>${VIDEO}</figure><p>See ${VIDEO} here.</p>`,
    markdown: `${MARKDOWN('p1')}\n[▶ clip 1](oa-video:v1)\n`,
    videos: [video()],
  });
  const here = rig();
  const made = await quick.deliver(before, here.ctx);
  const [{ html, value }] = written(fake)[0].properties.content;
  assert.match(html, /<\/figure><p>▶ clip 1<\/p><p>See ▶ clip 1 here\.<\/p>$/);
  assert.match(value, /\n▶ clip 1\n$/);
  assert.deepEqual(made.notes, [
    { code: 'kept_as_text', what: 'video (the site did not take the file)', count: 1 },
    { code: 'warning', what: 'The site has taken the post and is still building its page: it opens a little later.', count: 1 },
  ]);
  assert.match(here.logs.join('\n'), /a video was refused: .*No configuration provided for video post type/);

  const renamed = articleJob([], { title: 'New title', fields: { slug: 'moved' }, ...next(before, made) });
  const moved = await quick.deliver(renamed, rig().ctx);
  assert.equal(moved.remote.id, `${fake.origin}/posts/moved`);
  assert.equal(moved.url, moved.remote.id);
  // The next one finds it there.
  assert.equal((await quick.deliver(articleJob([], { title: 'New title', fields: { slug: 'moved' }, ...next(renamed, moved) }), rig().ctx)).remote.id, moved.remote.id);
});

test('the least a site can do: no files, no post read back, none changed', async () => {
  const { fake, rig } = await site({ mode: 'plain' });
  fake.state.relative = true;
  const pictures = await failureOf(quick.deliver(articleJob([picture()]), rig().ctx));
  assert.equal(pictures.code, 'unsupported');
  assert.match(pictures.message, / takes no files, so its pictures cannot go along\.$/);
  assert.equal(fake.posts.size, 0);

  const before = articleJob([], { html: `<figure>${VIDEO}<figcaption>A clip</figcaption></figure>`, videos: [video()], fields: { publish: true } });
  const made = await quick.deliver(before, rig().ctx);
  assert.equal(made.remote.id, `${fake.origin}/posts/a-title`);
  assert.equal(made.remote.version, undefined);
  assert.equal(written(fake)[0].properties.content[0].html, '<figure>▶ clip 1<figcaption>A clip</figcaption></figure>');
  assert.equal(fake.asked('/micropub', 'GET').filter((request) => request.query.q === 'source').length, 3);

  const refused = await failureOf(quick.deliver(articleJob([], next(before, made)), rig().ctx));
  assert.equal(refused.code, 'invalid_request');
  assert.equal(refused.fix, 'The post may have been deleted there, or the site takes no changes: send it as a new one.');
});

test('a video goes up like a picture, once, and stands in both texts at its address', async () => {
  const { fake, rig } = await site();
  const clip = video();
  const before = articleJob([], { html: `<figure>${VIDEO}</figure>`, markdown: '[▶ clip 1](oa-video:v1)\n', videos: [clip] });
  const made = await quick.deliver(before, rig().ctx);
  const [name, file] = [...fake.files][0]!;
  const address = `${fake.origin}/files/${name}`;
  assert.deepEqual([file.type, file.bytes.length], ['video/mp4', clip.bytes]);
  assert.deepEqual(written(fake)[0].properties.content, [{ html: `<figure><video src="${address}" controls preload="metadata"><a href="${address}">▶ clip 1</a></video></figure>`, value: `[▶ clip 1](${address})\n` }]);
  assert.equal('video' in written(fake)[0].properties, false);
  await quick.deliver({ ...before, ...next(before, made) }, rig().ctx);
  assert.equal(fake.files.size, 1);

  // Too large for the site is no reason to stop; a token it does not take is.
  fake.state.maxBytes = 100;
  const large = articleJob([], { html: `<figure>${VIDEO}</figure>`, videos: [video('b')] });
  assert.deepEqual((await quick.deliver(large, rig().ctx)).notes, [{ code: 'kept_as_text', what: 'video (the site did not take the file)', count: 1 }]);
  fake.fail('/media', { error: 'forbidden' }, { status: 403 });
  assert.equal((await failureOf(quick.deliver(large, rig().ctx))).code, 'bad_credentials');
});

test('a picture the site refuses stops the send before anything is made', async () => {
  const { fake, rig } = await site();
  fake.state.maxBytes = 250;
  const large = await failureOf(quick.deliver(articleJob([picture('image/png', 200), picture('image/png', 300, 'large')]), rig().ctx));
  assert.equal(large.code, 'too_large');
  assert.equal((large.data as { field?: string }).field, 'pictures');
  assert.match(large.fix!, /Use a smaller or another picture, or raise the largest upload the site takes/);
  const cover = await failureOf(quick.deliver(articleJob([], { pictures: { cover: picture('image/png', 300) } }), rig().ctx));
  assert.equal((cover.data as { field?: string }).field, 'cover');
  fake.state.location = false;
  const nowhere = await failureOf(quick.deliver(articleJob([picture('image/png', 200)]), rig().ctx));
  assert.match(nowhere.message, /took a picture but gave no address for it/);
  assert.equal(fake.posts.size, 0);
  assertClean(fake, [], large, cover, nowhere);
});

test('after a send that failed, the files it put there are used again, and those that are gone go up anew', async () => {
  const { fake, rig } = await site();
  const [one, two, three] = [picture('image/png', 200, 'one'), picture('image/png', 210, 'two'), picture('image/png', 220, 'three')];
  const refuse = (): void => fake.fail('/micropub', { error: 'invalid_request', error_description: 'Not this one.' }, { method: 'POST', status: 400 });
  const here = rig();
  refuse();
  assert.equal((await failureOf(quick.deliver(articleJob([one, two], { videos: [video()], html: `${HTML('p1', 'p2')}${VIDEO}` }), here.ctx))).code, 'invalid_request');
  assert.equal(fake.asked('/media').length, 3);
  assert.deepEqual(new Set(here.left.keys()), new Set([one.key, two.key, video().key]));

  // One was cleared away there; another is new in the text.
  const [gone] = [...fake.files.keys()];
  fake.files.delete(gone!);
  const outcome = await quick.deliver(articleJob([one, two, three], { videos: [video()], html: `${HTML('p1', 'p2', 'p3')}${VIDEO}` }), here.ctx);
  assert.equal(fake.asked('/media').length, 5, 'the picture that is gone and the new one');
  assert.deepEqual(here.steps.filter((step) => step.step === 'pictures' && step.total !== 3), [{ step: 'pictures', done: 0, total: 2 }, { step: 'pictures', done: 1, total: 2 }, { step: 'pictures', done: 2, total: 2 }]);
  const { html } = written(fake).at(-1).properties.content[0];
  for (const [, address] of html.matchAll(/(?:src|href)="(http[^"]+)"/g)) assert.equal((await fetch(address)).status, 200, address);
  assert.equal(Object.keys(outcome.remote.keep!).length, 4, 'the next update has the files of both');
  // Looked for as a reader does: the token is not needed for it and does not go along.
  const looks = fake.requests.filter((request) => request.method === 'HEAD');
  assert.equal(looks.length, 3);
  assert.ok(looks.every((request) => request.headers.authorization === undefined));
  assertClean(fake, [], here.logs, [...here.left]);
});

test('a file left there is not asked for at a place that is not the site’s, and a page in its place is no file', async () => {
  const { fake, rig } = await site();
  const [file, other] = [picture('image/png', 200, 'one'), picture('image/png', 210, 'two')];
  const elsewhere: string[] = [];
  const server = createServer((request, response) => { elsewhere.push(request.url!); response.writeHead(200, { 'content-type': 'image/png' }).end(); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closing.push(() => server.close());
  const here = rig();
  here.left.set(file.key, `http://127.0.0.1:${(server.address() as { port: number }).port}/a.png`);
  here.left.set(other.key, `${fake.origin}/not-a-file`);
  await quick.deliver(articleJob([file, other]), here.ctx);
  assert.deepEqual(elsewhere, []);
  assert.equal(fake.asked('/media').length, 2);
});

test('what the site asks for by now is checked before anything is converted or goes up', async () => {
  const { fake, rig } = await site({ describe: { titleMax: 5, fields: [{ name: 'source-url', label: 'Original', type: 'text', format: 'url' }, { name: 'series', label: 'Series', type: 'text', required: true, newOnly: true }] } });
  const job = (more: Partial<SendJob>): SendJob => articleJob([picture()], { title: 'Short', ...more });
  const wrong = await failureOf(quick.deliver(job({ fields: { series: 'x', 'source-url': 'The title of the original' } }), rig().ctx));
  assert.deepEqual([wrong.code, wrong.data], ['invalid_request', { field: 'source-url', expected: 'url' }]);
  assert.deepEqual((await failureOf(quick.deliver(job({ fields: {} }), rig().ctx))).data, { field: 'series' });
  assert.equal((await failureOf(quick.deliver(job({ title: 'Much longer', fields: { series: 'x' } }), rig().ctx))).code, 'too_large');
  assert.equal(fake.asked('/media').length, 0);
  const first = job({ fields: { series: 'x', 'source-url': 'https://example.com/a' } });
  const outcome = await quick.deliver(first, rig().ctx);
  // An update is not asked for what counts for a new one only.
  await quick.deliver(job({ fields: { 'source-url': '' }, ...next(first, outcome) }), rig().ctx);
});

test('an answer that was lost: asked again only where the same key makes no second post', async () => {
  const { fake, rig } = await site();
  fake.drop('/micropub', { method: 'POST' });
  const outcome = await quick.deliver(articleJob([]), rig().ctx);
  assert.equal(outcome.state, 'draft');
  assert.equal(fake.posts.size, 1);
  const keys = fake.asked('/micropub', 'POST').map((request) => request.headers['idempotency-key']);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  // Refused the second time: what became of the first is still not known.
  fake.drop('/micropub', { method: 'POST' });
  fake.fail('/micropub', { error: 'invalid_request' }, { method: 'POST', status: 400 });
  assert.equal((await failureOf(quick.deliver(articleJob([]), rig().ctx))).code, 'uncertain');

  const other = await site({ mode: 'wordpress' });
  other.fake.drop('/micropub', { method: 'POST' });
  const lost = await failureOf(quick.deliver(articleJob([]), other.rig().ctx));
  assert.equal(lost.code, 'uncertain');
  assert.equal(other.fake.posts.size, 1);
  assert.equal(written(other.fake).length, 1);

  other.fake.state.location = false;
  const nowhere = await failureOf(quick.deliver(articleJob([]), other.rig().ctx));
  assert.equal(nowhere.code, 'uncertain');
  assert.match(nowhere.message, /answered HTTP 201 without the address of the post, so the post may have been made all the same/);
  other.fake.fail('/micropub', { error_description: 'Out of space' }, { method: 'POST', status: 500 });
  const broken = await failureOf(quick.deliver(articleJob([]), other.rig().ctx));
  assert.equal(broken.code, 'uncertain');
  assert.match(broken.message, / The site says: Out of space$/);
  assertClean(other.fake, [], lost, nowhere, broken);
});

test('files at another host wait until a test has shown it', async () => {
  const { fake, rig } = await site({ media: 'other' });
  const host = new URL(fake.media.origin).host;
  const refused = await failureOf(quick.deliver(articleJob([picture()]), rig().ctx));
  assert.equal(refused.code, 'invalid_request');
  assert.match(refused.message, new RegExp(` takes its files at ${host.replaceAll('.', '\\.')}\\. The token would go there too`));
  assert.match(refused.fix!, /^Test the target in /);
  assert.deepEqual(refused.data, { field: 'endpoint' });
  assert.equal(fake.media.requests.length, 0);

  assert.deepEqual(await quick.test!(rig().ctx), { label: 'My blog', drafts: 'yes', mediaHost: host });
  const known = rig();
  known.ctx.mediaHost = host;
  await quick.deliver(articleJob([picture()]), known.ctx);
  assert.equal(fake.media.asked('/media').length, 1);
  // Named now, another one later: the word was for the first.
  fake.state.config = { 'media-endpoint': 'https://files.example.com/media' };
  assert.equal((await failureOf(quick.deliver(articleJob([picture()]), known.ctx))).code, 'invalid_request');
});

test('a redirect is said and not followed, by the endpoint and by the media endpoint', async () => {
  const { fake, rig } = await site();
  const reached: string[] = [];
  const elsewhere = createServer((req, res) => void (reached.push(req.url!), res.end('{}')));
  await new Promise<void>((done) => elsewhere.listen(0, '127.0.0.1', done));
  closing.push(() => elsewhere.close());
  const to = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}`;
  fake.fail('/micropub', {}, { status: 308, headers: { location: `${to}/api/micropub?key=1` } });
  const moved = await failureOf(quick.test!(rig().ctx));
  assert.equal(moved.code, 'upstream_error');
  assert.match(moved.message, new RegExp(` answers with a redirect to ${to}/api/micropub, which is not followed: the token would go along\\.$`));
  assert.deepEqual(moved.data, { field: 'endpoint' });
  fake.fail('/media', {}, { status: 302, headers: { location: `${to}/media` } });
  const files = await failureOf(quick.deliver(articleJob([picture()]), rig().ctx));
  assert.match(files.message, /^The media endpoint of .* answers with a redirect to /);
  assert.deepEqual(files.data, { field: 'endpoint' });
  assert.deepEqual(reached, []);
  assertClean(fake, [], moved, files);
});

test('refusals become the codes of the protocol, with the words of the site marked as its own', async () => {
  const { fake, rig } = await site();
  const cases: [number, unknown, SendErrorCode][] = [
    [401, { error: 'unauthorized' }, 'bad_credentials'],
    [403, { error: 'forbidden' }, 'bad_credentials'],
    [400, { error: 'invalid_request', error_description: `Bad\u0000 \u202evalue ${fake.token} ${'x'.repeat(500)}` }, 'invalid_request'],
    [413, {}, 'too_large'],
    [429, {}, 'rate_limited'],
    [422, { message: 'No category' }, 'invalid_request'],
  ];
  for (const [status, body, code] of cases) {
    fake.fail('/micropub', body, { method: 'POST', status });
    const failure = await failureOf(quick.deliver(articleJob([]), rig().ctx));
    assert.equal(failure.code, code, `HTTP ${status}`);
    assertClean(fake, [], failure);
    const words = / The site says: (.*)$/.exec(failure.message)?.[1];
    if (status === 400) {
      assert.ok(words!.length <= 300, String(words!.length));
      assert.doesNotMatch(words!, /[\u0000-\u001f\u202a-\u202e]/);
    }
    if (status === 422) assert.equal(words, 'No category');
    if (status === 401) assert.equal(words, undefined);
  }
  assert.equal(fake.posts.size, 0);
});

test('the endpoint: its address, its token and an answer that is none', async () => {
  const wrong = async (endpoint: string, token = 'a-token'): Promise<ReturnType<typeof failureOf>> => failureOf(async () => {
    micropub.checkSettings!({ endpoint });
    await quick.test!(rigOf(quick, { endpoint }, { token }).ctx);
  });
  for (const endpoint of ['', 'my blog', 'http://blog.example.com/micropub', 'ftp://example.com/', 'https://me:secret@example.com/micropub']) {
    const failure = await wrong(endpoint);
    assert.equal(failure.code, 'invalid_request', endpoint);
    assert.deepEqual(failure.data, { field: 'endpoint' });
    assert.ok(!JSON.stringify(failure.toError()).includes('secret'));
  }
  micropub.checkSettings!({ endpoint: 'http://localhost:8080/micropub' });
  micropub.checkSettings!({ endpoint: 'https://example.com/index.php?rest_route=/micropub/1.0/endpoint' });

  const { fake, settings } = await site({ mode: 'wordpress' });
  for (const token of ['', 'Bearer abc', 'two\nlines', '中文']) {
    const failure = await wrong(settings.endpoint!, token);
    assert.equal(failure.code, 'bad_credentials');
    if (token) assert.ok(!JSON.stringify([failure.toError(), failure.log]).includes(token.slice(-3)));
  }
  assert.equal(fake.requests.length, 0);
  assert.equal((await wrong(settings.endpoint!, 'not-the-token')).code, 'bad_credentials');

  // A front page, a page that is not there, an app that knows no question.
  const page = await wrong(`${fake.origin}/files`);
  assert.equal(page.code, 'invalid_request');
  assert.equal(page.message, `${fake.origin}/files is not a Micropub endpoint: it answered HTTP 404 where JSON is due.`);
  const answering = async (status: number, times = 1): Promise<unknown> => {
    fake.fail('/micropub', { error: 'invalid_request' }, { status, times });
    return quick.test!(rigOf(quick, settings, { token: fake.token }).ctx);
  };
  for (const status of [400, 404, 405, 501]) assert.deepEqual(await answering(status), { drafts: 'unknown' }, String(status));
  assert.equal((await failureOf(answering(503, 2))).code, 'upstream_error');

  // What is in the address already stays beside the question.
  await quick.test!(rigOf(quick, { endpoint: `${fake.endpoint}?site=2#top` }, { token: fake.token }).ctx);
  assert.deepEqual(fake.requests.at(-1)!.query, { site: '2', q: 'config' });
});

test('what a site says of itself decides what the form asks; its wrong parts are left out', () => {
  const endpoint = new URL('https://blog.example.com/micropub');
  const describe = (answer: Record<string, unknown>): ReturnType<typeof siteDescription> & { wrong: string[] } => {
    const config = siteConfigOf(answer, endpoint);
    return { ...siteDescription(config, 'blog.example.com'), wrong: config.wrong };
  };
  const names = ({ fields }: { fields?: { name: string }[] }): string[] => fields!.map((field) => field.name);
  const silent = describe({});
  assert.deepEqual([silent.label, silent.drafts, names(silent), silent.wrong], ['blog.example.com', 'unknown', ['digest', 'tags', 'cover', 'slug', 'publish'], []]);
  assert.deepEqual(silent.article, { pictures: silent.article!.pictures, links: 'keep', look: 'plain', markdown: true, videos: { types: ['video/mp4', 'video/webm'] } });

  assert.equal(describe({ 'post-types': [{ type: 'note', properties: ['post-status'] }] }).drafts, 'unknown');
  assert.equal(describe({ 'post-types': [{ type: 'article', properties: ['name', 'post-status'] }] }).drafts, 'yes');

  const own = describe({
    'open-artifacts': { v: 1, label: ' My\nblog ', body: 'html', videos: false, titleMax: 60, properties: ['summary', 'photo', 'mp-slug'], update: 'none', fields: [{ name: 'series', label: 'Series', type: 'text', required: true, newOnly: true }], pictures: { types: ['image/webp', 'image/png'], maxWidth: 1200 } },
  });
  assert.deepEqual([own.label, own.drafts, own.titleMax, own.update, own.wrong], ['My blog', 'no', 60, 'none', []]);
  // The switch stays: on, it is the person's word that the post is public.
  assert.deepEqual(names(own), ['digest', 'slug', 'publish', 'series']);
  assert.equal(own.fields!.at(-1)!.newOnly, true);
  assert.equal(own.article!.markdown, false);
  assert.equal('videos' in own.article!, false);
  assert.deepEqual([own.article!.pictures!.types, own.article!.pictures!.maxWidth, own.article!.pictures!.maxBytes], [['image/png', 'image/webp'], 1200, silent.article!.pictures!.maxBytes]);

  const wrong = describe({
    'media-endpoint': 'http://files.example.com/media',
    'open-artifacts': {
      v: 1, label: 7, body: 'xml', pictures: { types: [] }, titleMax: 'many', properties: 'all', update: 1, idempotency: 'yes',
      fields: [{ name: 'content', label: 'Content', type: 'text' }, { name: 'mp-syndicate-to', label: 'To', type: 'text' }, { name: 'publish', label: 'Now', type: 'switch' }, { name: 'Tags', label: 'Tags', type: 'text' }, { name: 'mood', label: 'Mood', type: 'text' }, { name: 'mood', label: 'Mood', type: 'text' }, { name: 'x' }, 'no'],
    },
  });
  assert.deepEqual([wrong.label, wrong.drafts, wrong.titleMax, wrong.update], ['blog.example.com', 'unknown', undefined, undefined]);
  assert.deepEqual(names(wrong).filter((name) => !names(silent).includes(name)), ['Tags', 'mood', 'x']);
  assert.equal(wrong.wrong.length, 12, wrong.wrong.join('\n'));
  assert.match(wrong.wrong.join('\n'), /^media-endpoint: it has to be https/m);
  assert.match(wrong.wrong.join('\n'), /^open-artifacts\.fields\[0\]\.name: content is a property that has a meaning already\.$/m);
  // Of another version nothing is known.
  assert.deepEqual(names(describe({ 'open-artifacts': { v: 2, properties: [] } })), names(silent));

  const blogs = (list: unknown): unknown => describe({ destination: list }).fields!.find((field) => field.name === 'destination');
  assert.equal(blogs([{ uid: 'https://one.example.com/', name: 'One' }]), undefined);
  assert.deepEqual(blogs([{ uid: 'https://one.example.com/', name: 'One' }, { uid: 'https://two.example.com/' }, { name: 'None' }]), {
    name: 'destination', label: 'Destination', type: 'choice', choices: [{ id: 'https://one.example.com/', label: 'One' }, { id: 'https://two.example.com/', label: 'https://two.example.com/' }], newOnly: true,
  });
});

test('one of several blogs is chosen for a new post', async () => {
  const { fake, rig } = await site();
  await quick.deliver(articleJob([], { fields: { destination: 'https://two.example.com/' } }), rig().ctx);
  assert.equal(fake.posts.get(12)!.destination, 'https://two.example.com/');
  assert.equal('destination' in written(fake)[0].properties, false);
});

test('a site that echoes the token gets it into nothing that is kept or shown', async () => {
  const { fake, rig } = await site();
  const here = rig();
  fake.fail('/micropub', {}, { method: 'POST', status: 201, headers: { location: `/posts/a?access_token=${fake.token}` } });
  const failure = await failureOf(quick.deliver(articleJob([]), here.ctx));
  assert.equal(failure.code, 'uncertain');
  assertClean(fake, [], failure);
});

// ---- the check of an endpoint --------------------------------------------------------------------------------------

async function checked(rig: Rig, publish = false): Promise<{ steps: SendCheckStep[]; url?: string; line: string }> {
  const steps: SendCheckStep[] = [];
  let url: string | undefined;
  const examination: SendExamination = { publish, found: (step) => void steps.push(step), left: (address) => void (url = address) };
  await quick.examine!(rig.ctx, examination);
  return { steps, ...(url ? { url } : {}), line: steps.map((step) => `${step.id}:${step.state}`).join(' ') };
}
const GOOD = 'config:pass token:pass picture:pass video:pass create:pass draft:pass source:pass update:pass address:pass missing:pass';

test('a check tries everything a send uses, and leaves one draft that says what it is', async () => {
  const { fake, rig } = await site();
  const here = rig();
  const { line, url, steps } = await checked(here);
  assert.equal(line, GOOD, JSON.stringify(steps, null, 1));
  assert.equal(fake.posts.size, 1);
  const [post] = fake.posts.values();
  assert.equal(url, fake.addressOf(post!));
  assert.match(post!.properties.name![0], /^Open Artifacts test post, changed once/);
  assert.equal(post!.draft, true);
  // A wrong token only ever tries to change a post that is not there.
  const others = fake.requests.filter((request) => request.headers.authorization !== `Bearer ${fake.token}`);
  assert.deepEqual(others.filter((request) => request.headers.authorization).map((request) => [request.method, request.json?.action]), [['POST', 'update']]);
  // What a reader opens carries no token.
  assert.ok(others.some((request) => request.path.startsWith('/files/')) && others.some((request) => request.path.startsWith('/posts/')));
  assertClean(fake, [], steps, here.logs);
});

test('the example of the documentation passes the check', async () => {
  // A file for people to copy, so it brings no types along.
  const example = new URL('../../../examples/blog-endpoint/server.mjs', import.meta.url).href;
  const { startBlog } = (await import(example)) as { startBlog(options: { token: string; folder: string }): Promise<{ endpoint: string; close(): Promise<void> }> };
  const token = 'a-long-token-for-the-example';
  const blog = await startBlog({ token, folder: tempDir('blog-') });
  closing.push(() => blog.close());
  const { line, steps } = await checked(rigOf(quick, { endpoint: blog.endpoint }, { token }));
  assert.equal(line, GOOD, JSON.stringify(steps, null, 1));
  assert.ok(!JSON.stringify(steps).includes(token));
});

test('a check says what each kind of server does without', async () => {
  const without = async (mode: FakeMicropubMode, publish: boolean): Promise<string> => (await checked((await site({ mode })).rig(), publish)).line;
  assert.equal(await without('static', false), GOOD.replace('video:pass', 'video:unsupported'));
  assert.equal(await without('wordpress', true), GOOD);
  assert.equal(await without('plain', true), 'config:pass token:pass picture:unsupported video:unsupported create:pass draft:fail source:unsupported update:unsupported missing:unsupported');

  const silent = await site({ mode: 'wordpress' });
  const refused = await failureOf(checked(silent.rig()));
  assert.equal(refused.code, 'invalid_request');
  assert.match(refused.message, /does not say that it keeps drafts, so the post of this check may be public/);
  assert.equal(silent.fake.posts.size, 0);
});

test('a check finds what a site gets wrong', async () => {
  const { fake, rig, settings, secrets } = await site({ describe: { body: 'xml' } });
  fake.state.location = false;
  assert.equal((await checked(rig())).line, 'config:fail token:pass picture:fail video:fail create:fail missing:pass');

  // Any token will do, and its pictures are for nobody but its owner.
  const careless = createServer((req, res) => void fetch(`${fake.origin}${req.url}`, {
    method: req.method!,
    headers: { ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}), authorization: `Bearer ${fake.token}` },
    ...(req.method === 'POST' ? { body: req as unknown as ReadableStream, duplex: 'half' } : {}),
    redirect: 'manual',
  }).then(async (answer) => {
    res.writeHead(req.url!.startsWith('/files/') ? 403 : answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain', ...(answer.headers.has('location') ? { location: answer.headers.get('location')!.replace(fake.origin, origin) } : {}) });
    res.end(Buffer.from(await answer.arrayBuffer()));
  }));
  await new Promise<void>((done) => careless.listen(0, '127.0.0.1', done));
  closing.push(() => careless.close());
  const origin = `http://127.0.0.1:${(careless.address() as { port: number }).port}`;
  fake.state.location = true;
  fake.state.config = { 'media-endpoint': `${origin}/media`, 'open-artifacts': { v: 1, properties: ['post-status'] } };
  const { steps } = await checked(rigOf(quick, { ...settings, endpoint: `${origin}/micropub` }, secrets));
  const detail = (id: string): string => steps.find((step) => step.id === id && step.state === 'fail')?.detail ?? '';
  assert.match(detail('token'), /HTTP 400 to a wrong token/);
  assert.match(detail('picture'), /It took a picture, but its address answers HTTP 403 to a reader/);
});
