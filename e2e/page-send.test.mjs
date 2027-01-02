// End-to-end test of sending a page to a WeChat Official Account: a real daemon from source, the built frame-host (it
// reads the page's article part in Chrome) and the fake account of `lib/fake-send-services.mjs`. Everything is on this
// computer; no real service, account or key.
//
// One page whose script writes its article part (`data-oa-article`) a while after the load: words, a picture of the
// folder, a background, and an animated SVG with a picture of its own. Another page has no such part. From an ordinary
// daemon, and from one confined to its workspace:
//
//  (a) The first read names the account for the page with a part, and not for the other one.
//  (b) `article` finds nothing wrong, and counts the animations.
//  (c) `send --to official` makes a draft with the page's own title, summary and cover. The SVG arrives as the page wrote
//      it, with each picture at the address the account gave it, and nothing is said of it.
//  (d) An account that takes `animate` out of the text: the send says which elements are gone and how many. An agent
//      hears the same. With no answer to the look at the draft, the send is done and says it could not look.
//  (e) The page without a part is refused, and nothing goes out. So are an empty part and a picture of another type, each
//      with the reason.
//  (f) A page type of the person's own is found by its first read, and its page is sent in the same way.
//
// And in Chrome, on the pages themselves:
//
//  (g) The Export page of the page with a part has "Send to"; the form has its title, summary and cover, and Send makes
//      the draft. An empty part is refused there in words. The Export page
//      of the other page has none, and no error.
//
// Skipped (with the reason) without Chrome or before `npm run build`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { startDocsDaemon } from './lib/docs-rig.mjs';
import { openExport } from './lib/export-panel.mjs';
import { startFakeSendServices } from './lib/fake-send-services.mjs';
import { png } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const J = JSON.stringify;
const skip = () => {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'frame-host')) ? false : 'frame-host is not built (npm run build)';
};

const PHOTO = png([194, 86, 43], { width: 60, height: 40 });
const LAYER = png([20, 120, 200], { width: 60, height: 40 });
const COVER = png([10, 20, 30], { width: 90, height: 40 });

/** The article as the page's script writes it; the pictures are `photo` and `layer`. */
const article = (photo, layer) =>
  `<section style="margin:0"><p style="font-size:16px">First words &amp; more.</p><img src="${photo}" alt="A &gt; B" style="width:100%"></section>` +
  `<section style="line-height:0;background-image:url(${layer})"><svg viewBox="0 0 60 40" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%">` +
  `<image href="${layer}" x="0" y="0" width="60" height="40"></image>` +
  '<g transform="matrix(1 0 0 1 4 5)"><rect width="9" height="9" fill="#c33"><animate attributeName="opacity" values="0;1;0" keyTimes="0;0.5;1" dur="2s" begin="0s" repeatCount="indefinite"></animate></rect>' +
  '<animateTransform attributeName="transform" type="translate" values="0 0;8 0" dur="1s" begin="click" calcMode="spline" keySplines="0.4 0 0.2 1" fill="freeze" additive="sum"></animateTransform></g>' +
  '<circle r="3"><set attributeName="visibility" to="hidden" begin="1.5s"></set><animate attributeName="r" values="3;6" dur="1s" begin="touchstart"></animate></circle></svg></section>';

const page = body => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>my-app news</title></head><body>${body}</body></html>`;
const ARTICLE_PAGE = page(
  '<button>Play again</button><main data-oa-article aria-busy="true" data-title="What is new in my-app" data-digest="In one line." data-cover="img/cover.png"></main>' +
    `<script type="module">addEventListener('load', () => setTimeout(() => { const part = document.querySelector('[data-oa-article]'); part.innerHTML = ${J(article('img/photo.png', 'img/layer.png')).replaceAll('</', '<\\/')}; part.removeAttribute('aria-busy'); }, 400));</script>`,
);

/** Writes the two pages under `work`, starts a daemon there with the account as a target, and adopts them. */
async function setUp(label, env) {
  const ctx = { root: tmpDir(label) };
  const work = path.join(ctx.root, 'work');
  ctx.folder = path.join(work, 'news');
  ctx.plain = path.join(work, 'plain');
  fs.mkdirSync(path.join(ctx.folder, 'img'), { recursive: true });
  fs.mkdirSync(ctx.plain, { recursive: true });
  for (const [name, bytes] of [['photo', PHOTO], ['layer', LAYER], ['cover', COVER]]) fs.writeFileSync(path.join(ctx.folder, 'img', `${name}.png`), bytes);
  fs.writeFileSync(path.join(ctx.folder, 'index.html'), ARTICLE_PAGE);
  fs.writeFileSync(path.join(ctx.plain, 'index.html'), page('<h1>Plain</h1><script>document.querySelector("[data-oa-article]")</script>'));
  ctx.services = await startFakeSendServices();
  ctx.wechat = ctx.services.wechat;
  ctx.daemon = await startDocsDaemon({ root: path.join(ctx.root, 'daemon'), work, env: { ...ctx.services.env, ...env } });
  ctx.id = await ctx.daemon.adopt(ctx.folder, 'page');
  ctx.plainId = await ctx.daemon.adopt(ctx.plain, 'page');
  ctx.origin = JSON.parse(fs.readFileSync(path.join(ctx.daemon.home, 'daemon.json'), 'utf8')).url;
  await ctx.daemon.command(['send', 'targets', 'add', 'official', '--provider', 'wechat', '--set', `appId=${ctx.wechat.appId}`, '--set', `apiBase=${ctx.wechat.origin}`, '--secret-stdin'], ctx.wechat.appSecret);
  ctx.artifact = async (args, options) => {
    const said = await ctx.daemon.command(['artifact', J(args)], undefined, options);
    return JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1));
  };
  ctx.call = (id, name, args = {}, options = {}) => ctx.artifact({ action: 'call', url: `open-artifacts://artifact/${id}`, name, args }, options);
  /** The address the account gave a picture, as it is written in the text. */
  ctx.addressOf = bytes => [...ctx.wechat.pictures].find(([, kept]) => kept.equals(bytes))?.[0].replaceAll('&', '&amp;');
  ctx.close = async () => {
    await ctx.browser?.close();
    await ctx.daemon?.stop();
    await ctx.services?.close();
  };
  return ctx;
}

/** The draft as it must be: an <img> has the address as it was given, the rest loads it over https. */
function assertWhole(ctx, draft) {
  const layer = ctx.addressOf(LAYER).replace(/^http:/, 'https:');
  assert.equal(draft.content, article(ctx.addressOf(PHOTO), layer));
  assert.equal(draft.title, 'What is new in my-app');
  assert.equal(draft.digest, 'In one line.');
  assert.deepEqual(ctx.wechat.materials.get(draft.thumb_media_id).bytes, COVER, 'the cover is not the one the page names');
}

for (const [where, env] of [
  ['an ordinary daemon', {}],
  ['a daemon confined to its workspace', { OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY: '1' }],
]) {
  describe(`sending a page to WeChat from ${where}`, { skip: skip() }, () => {
    let ctx;
    before(async () => {
      ctx = await setUp('page-send', env);
    }, { timeout: 60000 });
    after(async () => {
      await ctx?.close();
      removeTmp();
    });

    it('a read names the account for a page with an article part only', T, async () => {
      const read = id => ctx.artifact({ action: 'read', url: `open-artifacts://artifact/${id}` });
      assert.deepEqual((await read(ctx.id)).send_targets?.map(target => target.label ?? target.to).length, 1);
      assert.equal((await read(ctx.plainId)).send_targets, undefined);
    });

    it('article finds nothing wrong with it', T, async () => {
      const { article: report } = await ctx.call(ctx.id, 'article');
      assert.deepEqual(report.problems, []);
      assert.deepEqual(report.counts, { svg: 1, animate: 2, animateTransform: 1, animateMotion: 0, set: 1, image: 1 });
      assert.equal(report.pictures, 2);
    });

    it('the draft has the animated SVG as it is, with the account’s own addresses', T, async () => {
      const facts = JSON.parse(await ctx.daemon.command(['send', ctx.id, '--json'])).facts;
      assert.equal(facts.pictures[0].ref, 'file/img/cover.png');
      const said = await ctx.daemon.command(['send', ctx.id, '--to', 'official']);
      assert.match(said, /in the drafts of/);
      assert.doesNotMatch(said, /Left out|read back|does not keep/);
      assert.equal(ctx.wechat.drafts.size, 1);
      assertWhole(ctx, [...ctx.wechat.drafts.values()][0]);
      assert.equal(ctx.wechat.asked('media/uploadimg').length, 2);
      assert.equal(ctx.wechat.asked('draft/get').length, 1);
      assert.deepEqual(fs.readdirSync(ctx.folder).filter(name => name === 'exports'), [], 'the send left something in the folder');
    });

    it('what the account took out is said, and a look that fails is no failed send', T, async () => {
      ctx.wechat.state.removes = ['animate', 'set'];
      const said = await ctx.daemon.command(['send', ctx.id, '--to', 'official']);
      assert.match(said, /Left out: SVG animate element \(2\)\./);
      assert.match(said, /Left out: SVG set element\./);
      assert.doesNotMatch(said, /animateTransform|SVG image/);
      const answer = await ctx.call(ctx.id, 'send', { to: 'official' });
      assert.equal(answer.state, 'draft', J(answer));
      assert.deepEqual(answer.notes, ['Left out: SVG animate element (2).', 'Left out: SVG set element.']);
      // Names in lower case are no loss.
      ctx.wechat.state.removes = [];
      ctx.wechat.state.lowers = true;
      assert.doesNotMatch(await ctx.daemon.command(['send', ctx.id, '--to', 'official']), /Left out/);
      ctx.wechat.state.lowers = false;
      // The first look finds the draft to replace, the second is the one after.
      ctx.wechat.fail(/draft\/get$/, { errcode: -1, errmsg: 'system error' }, { times: 2 });
      assert.match(await ctx.daemon.command(['send', ctx.id, '--to', 'official']), /could not be read back/);
      assert.equal(ctx.wechat.drafts.size, 1);
    });

    it('a page without an article part is not sent', T, async () => {
      const before = ctx.wechat.requests.length;
      const said = await ctx.daemon.command(['send', ctx.plainId, '--to', 'official'], undefined, { refused: true });
      assert.match(said, /no article part/);
      assert.equal(ctx.wechat.requests.length, before);
    });

    it('an empty part, a part that is never finished and a picture of another type are refused with the reason', T, async () => {
      const file = path.join(ctx.folder, 'index.html');
      const kept = fs.readFileSync(file);
      const before = ctx.wechat.requests.length;
      try {
        for (const [body, why] of [
          ['<main data-oa-article></main>', /article part of the page is empty/],
          ['<main data-oa-article aria-busy="true">half</main>', /not finished 10 seconds after/],
          ['<main data-oa-article><p>x</p><img src="img/drawn.svg"></main>', /img\/drawn\.svg cannot be sent: it has to be PNG/],
        ]) {
          fs.writeFileSync(path.join(ctx.folder, 'img', 'drawn.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
          fs.writeFileSync(file, page(body));
          assert.match(await ctx.daemon.command(['send', ctx.id, '--to', 'official', '--field', 'cover=file/img/cover.png'], undefined, { refused: true }), why);
          const { error } = await ctx.call(ctx.id, 'send', { to: 'official' }, { refused: true });
          assert.match(error?.message ?? '', why);
        }
        assert.equal(ctx.wechat.requests.length, before);
      } finally {
        fs.writeFileSync(file, kept);
      }
    });

    it('a page type of the person’s own is sent in the same way, found by its first read', T, async () => {
      const type = path.join(ctx.root, 'daemon', 'types', 'my-pages');
      fs.mkdirSync(type, { recursive: true });
      fs.writeFileSync(path.join(type, 'artifact-type.json'), J({ slug: 'my-pages', name: 'My pages', title: 'My pages', description: 'A page.', version: '1.0.0', skill: 'SKILL.md', openArtifacts: { style: 'page' } }));
      fs.writeFileSync(path.join(type, 'SKILL.md'), '---\nname: my-pages\ndescription: A page.\n---\n\n# My pages\n');
      const folder = path.join(path.dirname(ctx.folder), 'own');
      fs.mkdirSync(path.join(folder, 'img'), { recursive: true });
      for (const name of ['photo.png', 'layer.png', 'cover.png']) fs.copyFileSync(path.join(ctx.folder, 'img', name), path.join(folder, 'img', name));
      fs.writeFileSync(path.join(folder, 'index.html'), ARTICLE_PAGE);
      const id = await ctx.daemon.adopt(folder, 'my-pages');
      assert.equal((await ctx.artifact({ action: 'read', url: `open-artifacts://artifact/${id}` })).send_targets?.length, 1);
      const drafts = new Set(ctx.wechat.drafts.keys());
      await ctx.daemon.command(['send', id, '--to', 'official']);
      assertWhole(ctx, [...ctx.wechat.drafts].find(([key]) => !drafts.has(key))[1]);
    });
  });
}

describe('sending a page from its own page', { skip: skip() }, () => {
  let ctx;
  before(async () => {
    ctx = await setUp('page-send-shell', {});
    ctx.browser = await launch({ width: 1280, height: 1000 });
  }, { timeout: 60000 });
  after(async () => {
    await ctx?.close();
    removeTmp();
  });
  const SHARE = 'header button[aria-label="Share"]';
  const show = id => ctx.browser.load(`${ctx.origin}/a/${id}`, { ready: `!!document.querySelector(${J(SHARE)})`, ignore: [/favicon\.ico/] });
  const press = async (shown, selector) => {
    assert.ok(await shown.waitFor(`document.querySelector(${J(selector)}) && !document.querySelector(${J(selector)}).disabled`, 20000), `nothing to press at ${selector}`);
    await shown.click(...(await shown.evaluate(`(() => { const e = document.querySelector(${J(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`)));
  };

  it('says why an empty part is not sent', T, async () => {
    const file = path.join(ctx.folder, 'index.html');
    fs.writeFileSync(file, page('<main data-oa-article data-title="Empty" data-cover="img/cover.png"></main>'));
    const shown = await show(ctx.id);
    await openExport(shown);
    await press(shown, '[data-send-row="official"]');
    await press(shown, '[data-send-go]');
    assert.ok(await shown.waitFor("/article part of the page is empty/.test(document.querySelector('[data-send-page]')?.innerText ?? '')", 30000), await shown.evaluate("document.querySelector('[data-send-page]')?.innerText"));
    assert.equal(ctx.wechat.drafts.size, 0);
    await shown.close();
    fs.writeFileSync(file, ARTICLE_PAGE);
  });

  it('has Send to, with what the page says of itself filled in, and makes the draft', T, async () => {
    const shown = await show(ctx.id);
    await openExport(shown);
    await press(shown, '[data-send-row="official"]');
    const value = field => shown.evaluate(`document.querySelector('[data-send-field=${field}]')?.value ?? null`);
    assert.ok(await shown.waitFor("document.querySelector('[data-send-field=title]')?.value", 20000));
    assert.equal(await value('title'), 'What is new in my-app');
    assert.equal(await value('digest'), 'In one line.');
    assert.equal(await shown.evaluate("document.querySelector('[data-send-picture]:checked')?.dataset.sendPicture"), 'file/img/cover.png');
    assert.ok(await shown.waitFor("[...document.querySelectorAll('[data-send-page] img')].some((img) => img.src.includes('cover.png') && img.naturalWidth === 90)"), 'the form does not show the cover');
    await press(shown, '[data-send-go]');
    assert.ok(await shown.waitFor("document.querySelector('[data-send-view]')?.dataset.sendView === 'done'", 60000), await shown.evaluate("document.querySelector('[data-send-page]')?.innerText"));
    assertWhole(ctx, [...ctx.wechat.drafts.values()][0]);
    assert.deepEqual(shown.problems, []);
    await shown.close();
  });

  it('has none for a page without an article part, and no error', T, async () => {
    const shown = await show(ctx.plainId);
    const answered = shown.evaluate(`new Promise((done) => { const fetch = window.fetch.bind(window); window.fetch = async (...args) => { const response = await fetch(...args); if (String(args[0]?.url ?? args[0]).includes('send.facts')) response.clone().json().then((body) => done([response.status, Object.keys(body)])); return response; }; setTimeout(done, 30000, null); })`, { awaitPromise: true });
    await openExport(shown);
    assert.deepEqual(await answered, [200, ['unsupported']]);
    assert.equal(await shown.evaluate("!!document.querySelector('[data-send-row]')"), false);
    assert.deepEqual(shown.problems, []);
    await shown.close();
  });
});
