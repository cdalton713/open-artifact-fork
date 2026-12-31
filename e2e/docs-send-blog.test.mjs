// End-to-end test of sending a real doc to a blog over Micropub: a real daemon from source, the built docs type (its own
// type server makes the text, Chrome the pictures) and the example blog of `examples/blog-endpoint`, whose page Chrome
// then opens as a reader does. Everything is on this computer; no real site or token.
//
// One doc: the photo, crop, SVG upload, chart and link of `lib/docs-rig.mjs`, then a video, code, ticks, a table with a
// merged cell, a highlight, a formula and a footnote.
//
//  (a) `send targets test` says the site's name, where its files go and that it keeps drafts. `send targets check` finds
//      nothing wrong with the example and says what it left there.
//  (b) `send <id> --to my-blog` makes a draft: nobody reads it without its preview address. There, every picture shows, the
//      video plays from the blog's own address, the headings stand under the post's title, and nothing carries a style of the doc's.
//      The Markdown names the same files and has no HTML.
//  (c) Sending again after a change updates the same post at the same address, uploads nothing again and leaves it a draft.
//  (d) Changed on the blog since, it is replaced only with `--force`; deleted there, it is sent anew with `--new`.
//  (e) An agent is refused until the person allows it, and cannot run the check.
//  (f) A site that does not say whether it keeps drafts: the send says to look. One that takes no video leaves its name.
//  (g) A blog with fields for the original: its link and title come from the line of the text that names it, its section
//      and tags from what an agent wrote into the doc's properties. A title where a link belongs is refused before a file
//      goes up. When the blog refuses the post, the next send uploads nothing again.
//  (h) The token is in nothing that was said, in no answer and no log; nothing is left in the doc's folder.
//
// Skipped (with the reason) without Chrome or before `npm run build`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startBlog } from '../examples/blog-endpoint/server.mjs';
import { findChrome, launch } from './lib/browser.mjs';
import { makePictureDoc, startDocsDaemon } from './lib/docs-rig.mjs';
import { startFakeMicropub } from './lib/fake-send-services.mjs';
import { browserOff, removeTmp, skipFor, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const TOKEN = 'a-blog-token-of-this-test-0123456789';
const skip = () => (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : skipFor('docs'));

const words = text => ({ type: 'text', text });
const cell = (type, text, attrs) => ({ type, ...(attrs ? { attrs } : {}), content: [{ type: 'paragraph', content: [words(text)] }] });
/** What the doc has beside the pictures of `lib/docs-rig.mjs`. */
const MARKDOWN = ['## What was built', '', 'Some **bold** and ==marked== words, `code` and a note[^1].', '', '```ts', 'const less = 1 < 2;', '```', '', '- [x] done', '- [ ] to do', '', '```latex', 'E = mc^2', '```', '', '[^1]: Said below.'].join('\n');
const TABLE = { type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Both columns', { colspan: 2 })] }, { type: 'tableRow', content: [cell('tableCell', 'one'), cell('tableCell', 'two')] }] };

describe('sending a doc to a blog', { skip: skip() }, () => {
  const ctx = { said: [] };

  const run = async (args, input, how) => {
    const said = await ctx.daemon.command(args, input, how);
    ctx.said.push(said);
    return said;
  };
  const send = (...args) => run(['send', ctx.id, ...args]);
  const call = (name, args, how) => run(['artifact', JSON.stringify({ action: 'call', url: `open-artifacts://artifact/${ctx.id}`, name, args })], undefined, how);
  const insert = payload => call('update', { call: { ref: { object: 'node', id: ctx.tab }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', ...payload }] } } });
  const inline = content => insert({ with: { as: 'blocks', from: { kind: 'inline', content } } });
  const addTarget = (name, endpoint, token) => run(['send', 'targets', 'add', name, '--provider', 'micropub', '--set', `endpoint=${endpoint}`, '--secret-stdin'], token);

  const authorization = { authorization: `Bearer ${TOKEN}` };
  const posts = () => fs.readdirSync(path.join(ctx.blogFolder, 'posts')).filter(name => !/test/i.test(name));
  const kept = (slug, file) => fs.readFileSync(path.join(ctx.blogFolder, 'posts', slug, file), 'utf8');
  const files = () => fs.readdirSync(path.join(ctx.blogFolder, 'media')).sort();
  const source = async url => (await (await fetch(`${ctx.blog.endpoint}?q=source&url=${encodeURIComponent(url)}`, { headers: authorization })).json()).properties;
  const change = (url, replace) => fetch(ctx.blog.endpoint, { method: 'POST', headers: { ...authorization, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'update', url, replace }) });

  before(async () => {
    const root = tmpDir('docs-send-blog');
    ctx.doc = path.join(root, 'work', 'pictures');
    await makePictureDoc(ctx.doc);
    ctx.blogFolder = path.join(root, 'blog');
    ctx.blog = await startBlog({ token: TOKEN, folder: ctx.blogFolder });
    ctx.daemon = await startDocsDaemon({ root: path.join(root, 'daemon'), work: path.dirname(ctx.doc) });
    ctx.id = await ctx.daemon.adopt(ctx.doc);
    [ctx.tab] = Object.keys(JSON.parse(fs.readFileSync(path.join(ctx.doc, 'doc/doc.json'), 'utf8')).tabs);
    const { putDocBlob } = await import('../packages/type-server/src/docs/blobs.ts');
    const video = putDocBlob(ctx.doc, fs.readFileSync(new URL('./fixtures/docs/clip.mp4', import.meta.url)));
    await insert({ source: { markdown: MARKDOWN } });
    await inline([TABLE, { type: 'paragraph', content: [{ type: 'media', attrs: { blob: video, mime: 'video/mp4', name: 'A walk <through> it.mp4' } }] }]);
    ctx.browser = await launch({ width: 1000, height: 900 });
  }, { timeout: 90000 });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.stop();
    await ctx.blog?.close();
    await ctx.fakes?.close();
    await ctx.described?.close();
    removeTmp();
  });

  it('tests the target, then checks the endpoint', T, async () => {
    await addTarget('my-blog', ctx.blog.endpoint, TOKEN);
    const tested = await run(['send', 'targets', 'test', 'my-blog']);
    assert.match(tested, /can be reached/);
    assert.match(tested, /It keeps drafts/);
    assert.equal(fs.existsSync(path.join(ctx.blogFolder, 'posts')) ? posts().length : 0, 0, 'a test left something there');
    // Without a terminal it is not run unasked: a post stays at the site.
    await run(['send', 'targets', 'check', 'my-blog'], undefined, { refused: true });
    const checked = await run(['send', 'targets', 'check', 'my-blog', '--yes']);
    assert.doesNotMatch(checked, /✗/);
    for (const step of ['config', 'token', 'picture', 'video', 'create', 'draft', 'source', 'update', 'address', 'missing']) assert.match(checked, new RegExp(`✓ ${step}\\b`), checked);
    const [left] = /http:\/\/127\.0\.0\.1:\d+\/\S+/.exec(checked);
    assert.equal((await fetch(left)).status, 404, 'the draft of the check is public');
  });

  it('makes a draft that looks right on the blog', T, async () => {
    const had = files().length;
    const before = new Set(fs.readdirSync(path.join(ctx.blogFolder, 'posts')));
    const said = await send('--to', 'my-blog', '--field', 'tags=notes，tools', '--field', 'digest=In short.', '--field', 'slug=the-build');
    assert.match(said, /It is a draft at/);
    assert.deepEqual(fs.readdirSync(path.join(ctx.blogFolder, 'posts')).filter(name => !before.has(name)), ['the-build']);
    ctx.url = `${ctx.blog.url}/posts/the-build`;
    ctx.files = files();
    // The photo, its crop, the SVG, the chart and the formula, and the video.
    assert.equal(ctx.files.length - had, 6);
    const now = await source(ctx.url);
    assert.deepEqual([now.name, now.summary, now.category, now['post-status']], [['Pictures'], ['In short.'], ['notes', 'tools'], ['draft']]);

    assert.equal((await fetch(ctx.url)).status, 404, 'the draft is public');
    [ctx.preview] = /http:\/\/127\.0\.0\.1:\d+\/posts\/the-build\?preview=\S+/.exec(said) ?? [];
    assert.ok(ctx.preview, said);
    const page = await ctx.browser.load(ctx.preview, { ready: "!!document.querySelector('video') && document.querySelector('video').readyState > 0", settle: 200 });
    const seen = await page.evaluate(`(async () => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.trim());
      const root = document.querySelector('video').closest('article, main, body');
      await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
      const video = root.querySelector('video');
      return {
        pictures: [...root.querySelectorAll('img')].map((img) => [img.alt, img.naturalWidth > 0, new URL(img.src).origin === location.origin]),
        video: { width: video.videoWidth, own: new URL(video.src).origin === location.origin, controls: video.controls, name: video.textContent },
        headings: [...root.querySelectorAll('h1, h2, h3')].map((node) => [node.tagName, node.textContent.trim()]),
        code: [...root.querySelectorAll('pre code')].map((node) => [node.className, node.textContent.trim()]),
        ticks: [...root.querySelectorAll('li input[type=checkbox]')].map((node) => [node.checked, node.disabled]),
        table: [...root.querySelectorAll('table tr')].map((row) => [...row.cells].map((one) => [one.tagName, one.colSpan, one.textContent.trim()])),
        marked: text('mark'), bold: text('strong'),
        styles: root.querySelectorAll('[style]').length,
      };
    })()`);
    await page.close();
    assert.equal(seen.pictures.length, 5);
    for (const [alt, shown, own] of seen.pictures) assert.ok(shown && own, `${alt} does not show from the blog`);
    assert.deepEqual(seen.pictures.slice(0, 3).map(([alt]) => alt), ['Photo > "drawing"', 'Part', 'Drawn']);
    assert.ok(seen.video.width > 0 && seen.video.own && seen.video.controls, JSON.stringify(seen.video));
    assert.equal(seen.video.name, '▶ A walk <through> it.mp4');
    assert.ok(seen.headings.some(([tag, title]) => /^H[23]$/.test(tag) && title === 'What was built'), JSON.stringify(seen.headings));
    assert.deepEqual(seen.code, [['language-ts', 'const less = 1 < 2;']]);
    assert.deepEqual(seen.ticks, [[true, true], [false, true]]);
    assert.deepEqual(seen.table, [[['TH', 2, 'Both columns']], [['TD', 1, 'one'], ['TD', 1, 'two']]]);
    assert.deepEqual([seen.marked, seen.bold], [['marked'], ['bold']]);
    assert.equal(seen.styles, 0, 'the text brings styles of its own');

    const markdown = kept('the-build', 'index.md');
    assert.doesNotMatch(markdown.replace(/```[\s\S]*?```/g, ''), /(?<!\\)<[a-z]|oa-picture:|oa-video:|blob\//);
    const named = text => new Set([...text.matchAll(/\/media\/[\w.-]+/g)].map(([address]) => address));
    assert.deepEqual([...named(markdown)].sort(), [...named(kept('the-build', 'index.html'))].sort());
    assert.match(markdown, /\[\^1\][\s\S]*\[\^1\]: Said below\./);
    assert.match(markdown, /\[▶ A walk .*\]\(http:\/\/127\.0\.0\.1:\d+\/media\/[\w-]+\.mp4\)/);
  });

  it('updates the same post at the same address', T, async () => {
    const before = await source(ctx.url);
    await insert({ source: { markdown: 'A last word.' } });
    assert.match(await send('--to', 'my-blog', '--title', 'Pictures again', '--field', 'tags=notes'), /Replaced the last one at/);
    const now = await source(ctx.url);
    assert.deepEqual([now.name, now.category, now['post-status'], now.published], [['Pictures again'], ['notes'], ['draft'], before.published]);
    assert.match(now.content[0].html, /A last word\./);
    assert.deepEqual(files(), ctx.files, 'files went up again');
  });

  it('asks before it replaces what was changed there, and starts anew when the post is gone', T, async () => {
    assert.equal((await change(ctx.url, { content: [{ html: '<p>Corrected on the blog.</p>', value: 'Corrected on the blog.' }] })).ok, true);
    const refused = await run(['send', ctx.id, '--to', 'my-blog'], undefined, { refused: true });
    assert.match(refused, /changed at 127\.0\.0\.1:\d+ since the last send/);
    assert.match((await source(ctx.url)).content[0].html, /Corrected on the blog/);
    await send('--to', 'my-blog', '--force');
    assert.match((await source(ctx.url)).content[0].html, /A last word/);
    fs.rmSync(path.join(ctx.blogFolder, 'posts', 'the-build'), { recursive: true });
    assert.match(await run(['send', ctx.id, '--to', 'my-blog'], undefined, { refused: true }), /not at 127\.0\.0\.1:\d+ any more/);
    assert.match(await send('--to', 'my-blog', '--new', '--field', 'publish=true', '--field', 'slug=anew'), /Published at/);
    const page = await fetch(`${ctx.blog.url}/posts/anew`);
    assert.equal(page.status, 200, 'the published post is not public');
    assert.match(await page.text(), /A last word/);
  });

  it('lets an agent send only once the person allows it', T, async () => {
    const made = () => fs.readdirSync(path.join(ctx.blogFolder, 'posts')).length;
    const had = made();
    const { targets } = JSON.parse(await call('send', {}));
    const target = targets.find(one => one.to === 'my-blog');
    assert.deepEqual([target.ready, target.allowed, target.drafts], [true, false, 'yes']);
    assert.match(await call('send', { to: 'my-blog', mode: 'new' }, { refused: true }), /not_granted/);
    assert.equal(made(), had);
    await run(['send', 'targets', 'set', 'my-blog', '--agent-may-send', 'on']);
    const sent = JSON.parse(await call('send', { to: 'my-blog', mode: 'new', title: 'By the agent', fields: { slug: 'by-the-agent' } }));
    assert.equal(sent.state, 'draft');
    assert.equal((await fetch(`${ctx.blog.url}/posts/by-the-agent`)).status, 404);
  });

  it('says what a site leaves open, and leaves the name of a video it does not take', T, async () => {
    ctx.fakes = await startFakeMicropub({ mode: 'wordpress' });
    ctx.fakes.state.videos = false;
    await addTarget('old-blog', ctx.fakes.endpoint, ctx.fakes.token);
    const said = await send('--to', 'old-blog');
    assert.match(said, /does not say whether it keeps drafts: open it and see/);
    assert.match(said, /video \(the site did not take the file\)/);
    const [post] = ctx.fakes.posts.values();
    assert.equal(post.draft, true);
    const { html, value } = post.properties.content[0];
    assert.match(html, /<p>▶ A walk &lt;through&gt; it\.mp4<\/p>/);
    assert.doesNotMatch(html + value, /<video|oa-video:|oa-picture:/);
    // Its address follows the title unless it is told the name it had.
    const address = ctx.fakes.publishPost(ctx.fakes.addressOf(post));
    await run(['send', ctx.id, '--to', 'old-blog', '--title', 'Another title', '--force']);
    assert.equal(ctx.fakes.addressOf(post), address);
    assert.deepEqual(post.properties.name, ['Another title']);
    assert.equal(post.draft, false);
  });

  it('fills in what the doc says of itself, and uses the files of a send that failed', T, async () => {
    const field = (name, label, more) => ({ name, label, type: 'text', ...more });
    const described = { fields: [field('source-url', 'Original link', { format: 'url' }), field('source-title', 'Original title'), { name: 'section', label: 'Section', type: 'choice', choices: [{ id: 'posts', label: 'Posts' }, { id: 'translations', label: 'Translations' }] }] };
    const fake = (ctx.described = await startFakeMicropub({ describe: described }));
    await addTarget('described', fake.endpoint, fake.token);
    const original = 'https://example.com/the-original';
    const credit = { type: 'paragraph', content: [words('Original: '), { type: 'text', text: 'The original, in full', marks: [{ type: 'link', attrs: { href: original } }] }, words(' · by Ada')] };
    await inline([credit]);
    await call('update', { call: { ref: { object: 'project', id: '' }, payload: { kind: 'patch', patch: [{ path: ['properties', 'tags'], op: 'set', value: ['notes', 'tools'] }, { path: ['properties', 'section'], op: 'set', value: 'Translations' }] } } });

    const { targets } = JSON.parse(await call('send', {}));
    const { filled } = targets.find(one => one.to === 'described');
    assert.deepEqual(filled, { tags: 'notes, tools', 'source-url': original, 'source-title': 'The original, in full', section: 'translations' });

    const uploads = () => fake.asked('/media').length;
    const wrong = await run(['send', ctx.id, '--to', 'described', '--field', 'source-url=The original, in full'], undefined, { refused: true });
    assert.match(wrong, /Original link is not a web address/);
    assert.equal(uploads(), 0, 'files went up before the wrong field was told');

    fake.fail('/micropub', { error: 'invalid_request', error_description: 'Not today.' }, { method: 'POST', status: 400 });
    const refused = await run(['send', ctx.id, '--to', 'described'], undefined, { refused: true });
    assert.match(refused, /Not today/);
    // The photo, its crop, the SVG, the chart and the formula, and the video.
    assert.equal(uploads(), 6);
    assert.match(refused, /Files already there: 6\./);
    assert.match(await send('--to', 'described'), /It is a draft at/);
    assert.equal(uploads(), 6, 'files went up again');

    const [post] = fake.posts.values();
    assert.deepEqual([post.properties.category, post.properties.section, post.properties['source-url'], post.properties['source-title']], [['notes', 'tools'], ['translations'], [original], ['The original, in full']]);
    const addresses = [...post.properties.content[0].html.matchAll(/(?:src|href)="(http:\/\/127[^"]+)"/g)].map(([, address]) => address);
    assert.equal(new Set(addresses).size, 6);
    for (const address of new Set(addresses)) assert.equal((await fetch(address)).status, 200, address);
  });

  it('says no token and leaves nothing in the doc’s folder', T, () => {
    const left = fs.readdirSync(ctx.doc, { recursive: true }).filter(name => /^exports|article|open-artifacts-send/.test(String(name)));
    assert.deepEqual(left, []);
    for (const secret of [TOKEN, ctx.fakes.token, ctx.described.token]) {
      assert.ok(!ctx.said.join('\n').includes(secret), 'a command said the token');
      assert.ok(!ctx.daemon.log().includes(secret), 'the daemon’s log has the token');
    }
  });
});
