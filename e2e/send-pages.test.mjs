// End-to-end test of sending a doc from the pages, in Chrome: Settings → Send targets on the home page, then "Send to" in
// the Export page of the doc's own page. A real daemon from source in folders of its own, the built docs type, and the fake
// services of `lib/fake-send-services.mjs`. Everything is on this computer; no real service, account or key.
//
// Two docs: "Pictures" (`lib/docs-rig.mjs`: a photo, a crop, an SVG upload and a chart) and "Words", which has none.
//
//  (a) Settings, a WeChat account: Test in the form says the address is not on the account's whitelist and which address
//      it is; once allowed the same button says it works. Saved, its row shows the AppSecret's last characters only.
//  (b) Google Docs and Feishu: saved but not signed in, Feishu's row with the callback address to register. Sign in opens
//      the service's page; when the browser comes back the row says who is signed in, without a reload.
//  (c) The Export page lists the three. WeChat's form has the doc's title and first words; Send makes a draft with the four
//      pictures as PNG or JPEG, and the panel says it is in the drafts.
//  (d) Send again updates that draft. With the draft deleted there, the page offers a new one and makes it.
//  (e) "Words" cannot go without a cover: said at the field. A picture uploaded there is the draft's cover.
//  (f) Google Docs: a doc is made; changed there meanwhile, it is replaced only after "Send anyway". Feishu gets a Word file.
//  (g) A reload during a send finds it running, and Cancel ends it with no draft made.
//  (h) A slide deck has the Export page without "Send to", and its page reports no error.
//  (i) An agent may send to Google Docs once the person turns on "Let agents send here", in the target's form or in
//      Settings, and no longer once it is off. WeChat, where it only makes a draft, has no such switch.
//  (j) A blog over Micropub: Test in the form says its name and that it keeps drafts. The form asks for its own field
//      too; the post is a draft unless "Publish at once" is on, which an update does not ask. Changed there, it is
//      replaced only after "Send anyway".
//  (k) A blog that asks for the original and a series, and a doc that names its original and has properties: the form is
//      filled in from it, but for "Publish at once". A title where a link belongs is told as soon as the field is left, and
//      Send uploads nothing. When the blog refuses the post, the form says how many files are there, and the next send
//      uploads none of them again.
//  (l) No secret or token in the pages' markup, in any answer they got, or in the daemon's log.
//
// Skipped (with the reason) without Chrome or before `npm run build`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { makePictureDoc, startDocsDaemon } from './lib/docs-rig.mjs';
import { startFakeMicropub, startFakeSendServices } from './lib/fake-send-services.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir } from './lib/target.mjs';
import { openExport } from './lib/export-panel.mjs';

const T = { timeout: 120000 };
const IGNORE = [/favicon\.ico/];
const SHARE = 'header button[aria-label="Share"]';
const J = JSON.stringify;
const ORIGINAL = 'https://example.com/the-original';
/** Every answer the page's own requests to the daemon got, kept in the page (to look for a secret in). */
const KEEP_ANSWERS = `(() => {
  const answers = (window.__answers = []);
  const fetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await fetch(...args);
    if (/json|text/.test(response.headers.get('content-type') ?? '')) response.clone().text().then((text) => answers.push(text), () => {});
    return response;
  };
})();`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
  return skipFor('docs') || skipFor('slides');
}

describe('sending a doc from the pages', { skip: skip() }, () => {
  const ctx = {};
  const seen = [];

  /** The page's own document, not its frames: the panel and Settings are there. */
  const at = (selector) => ctx.page.evaluate(`(() => {
    const element = document.querySelector(${J(selector)});
    if (!element || element.disabled) return null;
    element.scrollIntoView({ block: 'center' });
    const box = element.getBoundingClientRect();
    return box.width ? [box.x + box.width / 2, box.y + box.height / 2] : null;
  })()`);
  const clickOn = async (selector) => {
    let point = null;
    assert.ok(await until(async () => (point = await at(selector)), 8000), `nothing to press at ${selector}`);
    await ctx.page.click(...point);
  };
  const has = (selector, ms = 15000) => ctx.page.waitFor(`document.querySelector(${J(selector)})`, ms);
  const textOf = (selector) => ctx.page.evaluate(`document.querySelector(${J(selector)})?.innerText ?? ''`);
  const valueOf = (selector) => ctx.page.evaluate(`document.querySelector(${J(selector)})?.value ?? null`);
  /** Keeps what the page showed and was answered, before it goes. */
  const look = async () => seen.push(await ctx.page.evaluate('document.documentElement.outerHTML'), ...(await ctx.page.evaluate('window.__answers ?? []')));
  const open = async (address, ready) => {
    if (ctx.page) {
      await look();
      await ctx.page.close();
    }
    // A refused request is an error of the page to Chrome; most cases ask for one.
    ctx.page = await ctx.browser.load(address, { ready, ignore: [...IGNORE, /status of 4\d\d/], beforeLoad: KEEP_ANSWERS });
  };

  // ---- Settings
  const target = (name) => `[data-testid=send-targets] [data-send-target="${name}"]`;
  /** The steps of a new target of `service`, filled in by the labels a person reads. */
  const fill = async (service, values) => {
    await clickOn('[data-send-add]');
    assert.ok(await has('[data-send-form] select'), 'the first step is open');
    await ctx.page.evaluate(`(() => {
      const select = document.querySelector('[data-send-form] select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${J(service)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await clickOn('[data-send-next]');
    assert.ok(await has('[data-send-form][data-step="2"]'), 'the second step is open');
    for (const [label, value] of Object.entries(values)) {
      const id = await ctx.page.evaluate(`[...document.querySelectorAll('[data-send-form] label')].find((label) => label.innerText.trim() === ${J(label)})?.htmlFor ?? null`);
      assert.ok(id, `no field called ${label}`);
      await clickOn(`[id="${id}"]`);
      await ctx.page.type(value);
      assert.equal(await valueOf(`[id="${id}"]`), value);
    }
  };
  const signIn = async (name, service) => {
    await ctx.page.evaluate('(window.__opened = [], window.open = (address) => (window.__opened.push(address), null))');
    await clickOn(`${target(name)} [data-send-signin]`);
    assert.ok(await ctx.page.waitFor('window.__opened?.length', 8000), 'no sign-in page was opened');
    const address = await ctx.page.evaluate('window.__opened[0]');
    assert.equal(new URL(address).origin, service.origin);
    // The person allows it: the service sends their browser back to the daemon.
    const back = await fetch(address);
    assert.equal(back.status, 200);
    assert.match(await back.text(), /Signed in/);
    assert.ok(await has(`${target(name)}[data-state=ready]`), `Settings did not hear of the sign-in: ${await textOf(target(name))}`);
  };

  // ---- the doc's page
  const view = () => ctx.page.evaluate("document.querySelector('[data-send-view]')?.dataset.sendView ?? null");
  const failure = () => ctx.page.evaluate("document.querySelector('[data-send-page] [data-send-error]')?.dataset.sendError ?? null");
  const exportPage = async (id) => {
    await open(`${ctx.origin}/a/${id}`, `!!document.querySelector(${J(SHARE)})`);
    await openExport(ctx.page);
  };
  const openTarget = async (id, name) => {
    await exportPage(id);
    await clickOn(`[data-send-row="${name}"]`);
    assert.ok(await has('[data-send-view]'), 'the target has no page');
  };
  /** Presses `button` and waits for the send to end; what the page then is. */
  const send = async (button = '[data-send-go]') => {
    assert.ok(await ctx.page.waitFor(`document.querySelector(${J(button)}) && !document.querySelector(${J(button)}).disabled`), `${button} cannot be pressed: ${await textOf('[data-send-page]')}`);
    await ctx.page.evaluate("(window.__send = document.querySelector('[data-send-page] [role=alert]'), true)");
    await clickOn(button);
    // Either it has a page of its own, or it went back to the form with something to say (another box than before).
    assert.ok(
      await ctx.page.waitFor(`(() => {
        const page = document.querySelector('[data-send-view]')?.dataset.sendView;
        const said = document.querySelector('[data-send-page] [role=alert]');
        return page === 'done' || page === 'blocked' || (page === 'form' && said && said !== window.__send);
      })()`, 60000),
      `the send did not end: ${await textOf('[data-send-page]')}`,
    );
    return view();
  };
  /** Uploads `file` as the cover; it is the one picked then. */
  const upload = async (file) => {
    const picked = await valueOf('input[data-send-picture]:checked');
    const { root } = await ctx.page.cdp('DOM.getDocument', { depth: -1 });
    const { nodeId } = await ctx.page.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-send-upload]' });
    await ctx.page.cdp('DOM.setFileInputFiles', { nodeId, files: [file] });
    assert.ok(await ctx.page.waitFor(`(() => { const now = document.querySelector('input[data-send-picture]:checked')?.value ?? ''; return now.startsWith('upload/') && now !== ${J(picked)}; })()`, 8000), 'the uploaded picture is not picked');
  };
  const pictures = (html) => [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map(([, src]) => src.replaceAll('&amp;', '&'));

  before(async () => {
    const root = tmpDir('send-pages');
    const work = path.join(root, 'work');
    const { birth } = await import('../packages/type-server/src/docs/calls.ts');
    const { docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    await makePictureDoc(path.join(work, 'pictures'));
    const { DocStore } = await import('../packages/type-server/src/docs/store.ts');
    const link = { type: 'text', text: 'The original, in full', marks: [{ type: 'link', attrs: { href: ORIGINAL } }] };
    await makePictureDoc(path.join(work, 'translated'), [{ type: 'paragraph', content: [{ type: 'text', text: 'Original: ' }, link, { type: 'text', text: ' · by Ada' }] }]);
    DocStore.open(docDirOf(path.join(work, 'translated'))).setProperty(undefined, { tags: ['one', 'two'], series: 'Guides', publish: 'true' });
    fs.mkdirSync(path.join(work, 'words'), { recursive: true });
    assert.equal(birth(docDirOf(path.join(work, 'words')), { name: 'Words', doc: { markdown: '# Words\n\nNothing to look at here.\n' } }, { id: 'owner', name: 'Owner' }).status, 200);
    ctx.cover = path.join(root, 'cover.png');
    fs.writeFileSync(ctx.cover, png([40, 110, 90], { width: 900, height: 383 }));
    ctx.services = await startFakeSendServices();
    ctx.daemon = await startDocsDaemon({ root: path.join(root, 'daemon'), work, env: { ...ctx.services.env, OPEN_ARTIFACTS_OFFICIAL_SITE_URL: 'http://127.0.0.1:9' } });
    ctx.origin = new URL(JSON.parse(fs.readFileSync(path.join(ctx.daemon.home, 'daemon.json'), 'utf8')).url).origin;
    ctx.pictures = await ctx.daemon.adopt(path.join(work, 'pictures'));
    ctx.words = await ctx.daemon.adopt(path.join(work, 'words'));
    ctx.translated = await ctx.daemon.adopt(path.join(work, 'translated'));
    const deck = await ctx.daemon.command(['artifact', J({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'A deck', open: 'never' })]);
    ctx.deck = /art_[0-9a-z]+/.exec(deck)?.[0];
    assert.ok(ctx.deck, deck);
    ctx.browser = await launch({ width: 1280, height: 1000 });
    await open(`${ctx.origin}/#settings/send`, "!!document.querySelector('[data-send-add]')");
  }, { timeout: 120000 });

  after(async () => {
    await ctx.page?.close();
    await ctx.browser?.close();
    await ctx.daemon?.stop();
    await ctx.services?.close();
    await ctx.described?.close();
    removeTmp();
  });

  it('sets a WeChat account up in Settings, with the address to allow', T, async () => {
    const { wechat } = ctx.services;
    await fill('wechat', { AppID: wechat.appId, AppSecret: wechat.appSecret, 'API address (optional)': wechat.origin, 'What to call it': 'River notes' });
    wechat.state.allowed = false;
    await clickOn('[data-send-form-test]');
    assert.ok(await has('[data-send-form] [data-send-error=ip_not_allowed]'), await textOf('[data-send-form]'));
    assert.ok((await textOf('[data-send-form] [data-send-error]')).includes(wechat.state.ip), 'the address to allow is not said');
    wechat.state.allowed = true;
    await clickOn('[data-send-form-test]');
    assert.ok(await has('[data-send-form] [data-send-tested]'), await textOf('[data-send-form]'));
    await clickOn('[data-send-save]');
    assert.ok(await has(`${target('wechat')}[data-state=ready]`), await textOf('[data-testid=send-targets]'));
    const row = await textOf(target('wechat'));
    assert.match(row, /River notes/);
    assert.ok(row.includes(`…${wechat.appSecret.slice(-4)}`), row);
    const file = path.join(ctx.daemon.home, 'send.json');
    assert.ok(fs.readFileSync(file, 'utf8').includes(wechat.appSecret), 'the secret is not kept');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });

  it('signs in to Google and Feishu from Settings', T, async () => {
    const { google, feishu } = ctx.services;
    await fill('google', { 'OAuth client ID': google.clientId, 'OAuth client secret': google.clientSecret });
    await clickOn('[data-send-save]');
    assert.ok(await has(`${target('google')} [data-send-signin]`), await textOf('[data-testid=send-targets]'));
    await fill('feishu', { 'App ID': feishu.appId, 'App Secret': feishu.appSecret });
    await clickOn('[data-send-save]');
    assert.ok(await has(`${target('feishu')} [data-send-callback]`), await textOf('[data-testid=send-targets]'));
    assert.match(await textOf(`${target('feishu')} [data-send-callback]`), /http:\/\/localhost:\d+\/api\/open-artifacts\.send\.callback/);
    await signIn('google', google);
    assert.ok((await textOf(target('google'))).includes(google.state.email));
    await signIn('feishu', feishu);
    assert.ok((await textOf(target('feishu'))).includes(feishu.state.name));
  });

  it('sends a doc with its pictures to the drafts', T, async () => {
    const { wechat } = ctx.services;
    await exportPage(ctx.pictures);
    assert.ok(await has('[data-send-group]'), 'the Export page has no Send to');
    assert.deepEqual(await ctx.page.evaluate("[...document.querySelectorAll('[data-send-row]')].map((row) => row.dataset.sendRow)"), ['wechat', 'google', 'feishu']);
    await clickOn('[data-send-row=wechat]');
    assert.ok(await has('[data-send-view=form] [data-send-field=title]'), 'no form');
    assert.equal(await valueOf('[data-send-field=title]'), 'Pictures');
    assert.match(await valueOf('[data-send-field=digest]'), /^Read the guide first\./);
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-send-view=form] [role=switch]')?.getAttribute('aria-checked')"), 'true', 'comments are not on by default');
    // Who can comment is asked only while comments are open.
    const switches = () => ctx.page.evaluate("[...document.querySelectorAll('[data-send-view=form] [role=switch]')].map((one) => [one.getAttribute('aria-label'), one.getAttribute('aria-checked')])");
    const open = [['Open comments', 'true'], ['Only followers can comment', 'false']];
    assert.deepEqual(await switches(), open);
    await clickOn('[data-send-view=form] [role=switch][aria-label="Open comments"]');
    assert.ok(await ctx.page.waitFor("document.querySelectorAll('[data-send-view=form] [role=switch]').length === 1", 8000), 'it still asks who can comment');
    await clickOn('[data-send-view=form] [role=switch][aria-label="Open comments"]');
    assert.ok(await ctx.page.waitFor("document.querySelectorAll('[data-send-view=form] [role=switch]').length === 2", 8000), 'it does not ask who can comment');
    await clickOn('[data-send-view=form] [role=switch][aria-label="Only followers can comment"]');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.match(await textOf('[data-send-page]'), /in the drafts of River notes/);
    assert.equal(wechat.drafts.size, 1);
    const [draft] = wechat.drafts.values();
    assert.equal(draft.title, 'Pictures');
    assert.equal(draft.need_open_comment, 1);
    assert.equal(draft.only_fans_can_comment, 1);
    const shown = pictures(draft.content);
    assert.equal(shown.length, 4, draft.content);
    for (const src of shown) assert.match(wechat.pictures.get(src)?.toString('hex', 0, 4) ?? src, /^(?:89504e47|ffd8ff)/);
    assert.doesNotMatch(draft.content, /<svg|oa-picture:|data:/);
    assert.deepEqual(wechat.requests.filter(({ path: asked }) => /publish|sendall|mass/.test(asked)), [], 'something was published');
  });

  it('updates the draft, and makes a new one when it is gone', T, async () => {
    const { wechat } = ctx.services;
    const [first] = wechat.drafts.keys();
    await clickOn('[data-send-again]');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-send-page] input[type=radio][value=update]')?.checked", 8000), 'an update is not what is picked');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.deepEqual([...wechat.drafts.keys()], [first]);
    wechat.removeDraft(first);
    await clickOn('[data-send-again]');
    assert.equal(await send(), 'form');
    assert.equal(await failure(), 'previous_gone');
    assert.equal(await send('[data-send-new]'), 'done', await textOf('[data-send-page]'));
    assert.equal(wechat.drafts.size, 1);
    assert.ok(!wechat.drafts.has(first));
  });

  it('asks for a cover where the doc has no picture', T, async () => {
    const { wechat } = ctx.services;
    await openTarget(ctx.words, 'wechat');
    assert.equal(await send(), 'form');
    assert.match(await textOf('[data-send-page]'), /Cover is needed/);
    assert.equal(wechat.drafts.size, 1);
    await upload(ctx.cover);
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    const draft = [...wechat.drafts.values()].find(({ title }) => title === 'Words');
    assert.ok(draft, 'no draft of it');
    assert.deepEqual(wechat.materials.get(draft.thumb_media_id)?.bytes, fs.readFileSync(ctx.cover));
  });

  it('replaces a Google doc someone changed only when told to, and gives Feishu a Word file', T, async () => {
    const { google, feishu } = ctx.services;
    await openTarget(ctx.pictures, 'google');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.equal(google.files.size, 1);
    const [[id, made]] = google.files;
    const was = made.bytes;
    assert.equal(was.toString('latin1', 0, 2), 'PK');
    google.changeDoc(id);
    const changed = google.files.get(id).version;
    await clickOn('[data-send-again]');
    assert.equal(await send(), 'form');
    assert.equal(await failure(), 'remote_changed');
    assert.equal(google.files.get(id).version, changed, 'it was replaced without being told to');
    assert.equal(await send('[data-send-force]'), 'done', await textOf('[data-send-page]'));
    assert.deepEqual([...google.files.keys()], [id]);
    assert.ok(google.files.get(id).version > changed);

    await openTarget(ctx.pictures, 'feishu');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.equal(feishu.docs.size, 1);
    const [doc] = feishu.docs.values();
    assert.equal(doc.name, 'Pictures');
    assert.equal(doc.bytes.toString('latin1', 0, 2), 'PK');
  });

  it('lets an agent send to Google Docs once the person turns that on, and no longer once it is off', T, async () => {
    const { google } = ctx.services;
    const asAgent = async (args, refused = false) => {
      const said = await ctx.daemon.command(['artifact', J({ action: 'call', url: `open-artifacts://artifact/${ctx.words}`, name: 'send', args })], undefined, { refused });
      seen.push(said);
      return refused ? said : JSON.parse(said);
    };
    const had = google.files.size;
    assert.deepEqual((await asAgent({})).targets.map(({ to, allowed }) => [to, allowed]).sort(), [['feishu', false], ['google', false], ['wechat', true]]);
    assert.match(await asAgent({ to: 'google' }, true), /not_granted[\s\S]*Let agents send here/);
    assert.equal(google.files.size, had, 'it was sent all the same');

    await openTarget(ctx.words, 'wechat');
    if ((await view()) === 'done') await clickOn('[data-send-again]');
    assert.ok(await has('[data-send-go]'));
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-send-agent]')"), false, 'a draft needs no leave');
    await openTarget(ctx.words, 'google');
    assert.ok(await has('[data-send-page] [data-send-agent=refused]'), await textOf('[data-send-page]'));
    await clickOn('[data-send-page] [data-send-agent] [role=switch]');
    assert.ok(await has('[data-send-page] [data-send-agent=allowed]'), await textOf('[data-send-page]'));
    const sent = await asAgent({ to: 'google', title: 'By the agent' });
    assert.deepEqual([sent.error, sent.state], [undefined, 'created']);
    assert.equal([...google.files.values()].at(-1).name, 'By the agent');
    assert.match(await asAgent({ to: 'feishu' }, true), /not_granted/, 'the leave is for one target');

    await open(`${ctx.origin}/#settings/send`, `!!document.querySelector(${J(`${target('google')} [data-send-agent=allowed]`)})`);
    assert.equal(await ctx.page.evaluate(`!!document.querySelector(${J(`${target('wechat')} [data-send-agent]`)})`), false);
    await clickOn(`${target('google')} [data-send-agent] [role=switch]`);
    assert.ok(await has(`${target('google')} [data-send-agent=refused]`), await textOf(target('google')));
    assert.match(await asAgent({ to: 'google' }, true), /not_granted/);
  });

  it('finds a send that runs after a reload, and cancels it', T, async () => {
    const { wechat } = ctx.services;
    const had = [...wechat.drafts.keys()];
    await openTarget(ctx.words, 'wechat');
    // The last send's result, or the form: a new draft either way.
    if ((await view()) === 'done') await clickOn('[data-send-again]');
    await clickOn('[data-send-page] input[type=radio][value=new]');
    // Another cover: the one of the last send is there already and is not uploaded again.
    const other = path.join(path.dirname(ctx.cover), 'other.png');
    fs.writeFileSync(other, png([120, 60, 20], { width: 900, height: 383 }));
    await upload(other);
    const held = wechat.hold(/material\/add_material/);
    await clickOn('[data-send-go]');
    await held.arrived;
    await openTarget(ctx.words, 'wechat');
    assert.equal(await view(), 'running');
    await clickOn('[data-send-cancel]');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-send-view]')?.dataset.sendView !== 'running'", 15000), 'the send did not end');
    held.release();
    assert.notEqual(await view(), 'done');
    assert.deepEqual([...wechat.drafts.keys()], had);
  });

  it('sends a doc to a blog as a draft, and updates the post without asking to publish', T, async () => {
    const { micropub } = ctx.services;
    await open(`${ctx.origin}/#settings/send`, "!!document.querySelector('[data-send-add]')");
    await fill('micropub', { 'Endpoint address': micropub.endpoint, Token: micropub.token });
    await clickOn('[data-send-form-test]');
    assert.ok(await has('[data-send-form] [data-send-tested][data-drafts=yes]'), await textOf('[data-send-form]'));
    assert.match(await textOf('[data-send-form] [data-send-tested]'), /My blog/);
    assert.equal(micropub.posts.size, 0, 'a test left something there');
    const had = new Set(await ctx.page.evaluate("[...document.querySelectorAll('[data-send-target]')].map((row) => row.dataset.sendTarget)"));
    await clickOn('[data-send-save]');
    assert.ok(await ctx.page.waitFor(`document.querySelectorAll('[data-send-target]').length > ${had.size}`), await textOf('[data-testid=send-targets]'));
    const name = await ctx.page.evaluate(`[...document.querySelectorAll('[data-send-target]')].map((row) => row.dataset.sendTarget).find((one) => !${J([...had])}.includes(one))`);
    assert.ok(await has(`${target(name)}[data-state=ready]`), await textOf(target(name)));

    const switches = () => ctx.page.evaluate("[...document.querySelectorAll('[data-send-view=form] [role=switch]')].map((one) => [one.getAttribute('aria-label'), one.getAttribute('aria-checked')])");
    await openTarget(ctx.pictures, name);
    assert.ok(await has('[data-send-view=form] [data-send-field=title]'), 'no form');
    assert.deepEqual((await switches()).find(([label]) => label === 'Publish at once'), ['Publish at once', 'false']);
    assert.match(await textOf('[data-send-page]'), /Series/, 'the site’s own field is not asked');
    await clickOn('[data-send-field=tags]');
    await ctx.page.type('one, two');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.match(await textOf('[data-send-page]'), /Saved as a draft at My blog/);
    assert.equal(micropub.posts.size, 1);
    const [post] = micropub.posts.values();
    assert.deepEqual([post.draft, post.properties.name, post.properties.category], [true, ['Pictures'], ['one', 'two']]);
    assert.equal(pictures(post.properties.content[0].html).length, 4);

    await clickOn('[data-send-again]');
    assert.ok(await ctx.page.waitFor("document.querySelector('[data-send-page] input[type=radio][value=update]')?.checked", 8000), 'an update is not what is picked');
    assert.equal((await switches()).some(([label]) => label === 'Publish at once'), false, 'an update asks whether to publish');
    assert.ok(await has('[data-send-stays]'), 'it does not say that an update publishes nothing');
    micropub.changePost(micropub.addressOf(post), { content: [{ html: '<p>Corrected there.</p>' }] });
    assert.equal(await send(), 'form');
    assert.equal(await failure(), 'remote_changed');
    assert.match(post.properties.content[0].html, /Corrected there/);
    assert.equal(await send('[data-send-force]'), 'done', await textOf('[data-send-page]'));
    assert.equal(micropub.posts.size, 1);
    assert.doesNotMatch(post.properties.content[0].html, /Corrected there/);
    assert.equal(post.draft, true);
  });

  it('fills the form from the doc, tells a wrong link at once, and uploads no file twice', T, async () => {
    const field = (name, label, more) => ({ name, label, type: 'text', ...more });
    const described = { fields: [field('source-url', 'Original link', { format: 'url', maxLength: 1000 }), field('source-title', 'Original title'), { name: 'series', label: 'Series', type: 'choice', choices: [{ id: 'notes', label: 'Notes' }, { id: 'guides', label: 'Guides' }] }] };
    const fake = (ctx.described = await startFakeMicropub({ describe: described }));
    await ctx.daemon.command(['send', 'targets', 'add', 'described', '--provider', 'micropub', '--set', `endpoint=${fake.endpoint}`, '--secret-stdin'], fake.token);
    const [URL_FIELD, uploads] = ['[data-send-field="source-url"]', () => fake.asked('/media').length];
    await openTarget(ctx.translated, 'described');
    assert.ok(await has(`[data-send-view=form] ${URL_FIELD}`), 'no field for the original');
    assert.deepEqual(await Promise.all(['source-url', 'source-title', 'series', 'tags'].map((name) => valueOf(`[data-send-field="${name}"]`))), [ORIGINAL, 'The original, in full', 'guides', 'one, two']);
    assert.equal(await ctx.page.evaluate("document.querySelector('[data-send-switch=publish] [role=switch]')?.getAttribute('aria-checked')"), 'false', 'the doc turned on publishing');
    const about = (selector) => ctx.page.evaluate(`(document.querySelector(${J(selector)})?.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.innerText ?? '').join(' ')`);
    assert.match(await about(URL_FIELD), /Filled in from what it says\./);

    const write = async (text) => {
      await clickOn(URL_FIELD);
      await ctx.page.evaluate(`document.querySelector(${J(URL_FIELD)}).select()`);
      await ctx.page.type(text);
      assert.equal(await valueOf(URL_FIELD), text);
    };
    const wrong = `document.querySelector(${J(URL_FIELD)})?.getAttribute('aria-invalid') === 'true'`;
    await write('The original, in full');
    assert.equal(await ctx.page.evaluate(wrong), false, 'it is told while the person writes');
    await clickOn('[data-send-field=tags]');
    assert.ok(await ctx.page.waitFor(wrong, 8000), 'a title is taken for a link');
    assert.match(await about(URL_FIELD), /Original link has to be a web address, such as https:\/\/example\.com\./);
    assert.doesNotMatch(await about(URL_FIELD), /Filled in from what it says/);
    await clickOn('[data-send-go]');
    assert.ok(await ctx.page.waitFor(`document.activeElement?.matches(${J(URL_FIELD)})`, 8000), 'Send does not lead to the wrong field');
    assert.deepEqual([await view(), uploads(), fake.asked('/micropub', 'POST').length], ['form', 0, 0]);

    await write(ORIGINAL);
    fake.fail('/micropub', { error: 'invalid_request', error_description: 'Not today.' }, { method: 'POST', status: 400 });
    assert.equal(await send(), 'form', await textOf('[data-send-page]'));
    assert.match(await textOf('[data-send-page]'), /Not today/);
    assert.equal(uploads(), 4);
    assert.ok(await has('[data-send-kept="4"]', 8000), 'it does not say that the files are there');
    assert.equal(await send(), 'done', await textOf('[data-send-page]'));
    assert.equal(uploads(), 4, 'the files went up again');
    const [post] = fake.posts.values();
    assert.equal(pictures(post.properties.content[0].html).length, 4);
    assert.deepEqual([post.draft, post.properties['source-url'], post.properties['source-title'], post.properties.series, post.properties.category], [true, [ORIGINAL], ['The original, in full'], ['guides'], ['one', 'two']]);
  });

  it('offers nothing for a deck, and asks without an error', T, async () => {
    await look();
    await ctx.page.close();
    // Here a refused request counts: opening Export on what cannot be sent is not an error.
    ctx.page = await ctx.browser.load(`${ctx.origin}/a/${ctx.deck}`, { ready: `!!document.querySelector(${J(SHARE)})`, ignore: IGNORE, beforeLoad: KEEP_ANSWERS });
    await openExport(ctx.page);
    assert.ok(await ctx.page.waitFor("(window.__answers ?? []).some((answer) => answer.includes('\"unsupported\"'))", 15000), 'the page did not ask');
    assert.equal(await ctx.page.evaluate("!!document.querySelector('[data-send-group]')"), false);
    assert.deepEqual(ctx.page.problems, []);
  });

  it('says no secret and no token', T, async () => {
    await look();
    const { wechat, google, feishu, micropub } = ctx.services;
    const secrets = [micropub.token, ctx.described.token, wechat.appSecret, google.clientSecret, feishu.appSecret, ...wechat.tokens(), ...google.tokens(), ...feishu.tokens()];
    assert.ok(secrets.length > 6, 'no token was given out');
    assert.ok(seen.length > 20, 'the pages were not looked at');
    for (const secret of secrets) {
      assert.ok(!seen.some((text) => text.includes(secret)), 'a page or an answer to it has a secret');
      assert.ok(!ctx.daemon.log().includes(secret), 'the daemon’s log has a secret');
    }
  });
});
