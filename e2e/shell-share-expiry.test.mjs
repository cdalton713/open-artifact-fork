// When a snapshot's link expires, from the Shell's Share panel: a real daemon (`open-artifacts daemon run`, from source, a
// temporary OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Slides type, in Chrome. Its official site is a
// fake share service that ends links by itself (`lib/fake-share-server.mjs`, `expiry`, 60 days at most), and a second
// fake is an older one that does not. Nothing reaches a real one.
//
//  (a) The confirmation: "Link expires" is one folded line that says Never. Unfolded, it has Never, 1 hour, 1 day,
//      7 days, 30 days and Custom, and says when the picked one ends; folded again, the line says the pick. Custom takes
//      a whole number of hours or days: an empty field disables Share, says the limits and cannot be folded away, Enter
//      in it shares nothing. Shared with 36 hours, the service ends the link then, and the card says when.
//  (b) The settings page, folded too: another time applies at once and is counted from now; Custom applies with Set, and
//      is let go when folded before that; Never takes it away, and the card's line goes.
//  (c) An update leaves the end where it was.
//  (d) The time runs out: the card says the link expired, the Share button's count goes, the link's page answers 410,
//      and sharing again gives a new link that does not expire.
//  (e) The older service: no "Link expires" in its confirmation.
//  (f) In Chinese.
//
// With OA_E2E_SHOTS=<folder>, screenshots of the panel go there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const HOUR = 3600;
const DAY = 24 * HOUR;
const MAX = 60 * DAY;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('slides');
  if (missing) return missing;
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const slide = text => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const inCard = (site, selector = '') => `[data-share-card="${site}"] ${selector}`.trim();
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const PICK = '[data-share-confirm] [data-share-expiry]';
const SETTING = '[data-share-setting="expires"]';

describe('when a snapshot’s link expires, from the Share panel', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const discovery = (name, expires) => origin => ({
      open_artifacts: 1,
      site: { name, account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, ...(expires ? { expires } : {}) },
    });
    ctx.fake = await startFakeShareServer({ expiry: { max: MAX }, discovery: discovery('Open Artifacts', { max: MAX }) });
    ctx.older = await startFakeShareServer({ discovery: discovery('Team Share') });
    const root = (ctx.root = tmpDir('shell-share-expiry'));
    ctx.home = path.join(root, 'oa-home');
    const workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, workspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
    const env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      // The official site is the fake: never the real one.
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: ctx.fake.origin,
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN', 'OPEN_ARTIFACTS_OFFICIAL_SITE', 'OPEN_ARTIFACTS_DEFAULT_SITE']) delete env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    ctx.host = await createHarness({ harness: 'expiry-e2e', agentName: 'Sharer', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    const caller = { session: 'expiry-1', workspace };
    await ctx.host.attach({ ...caller, title: 'Expiry chat', status: 'idle' });
    ctx.call = async args => {
      const result = await ctx.host.call('Artifact', args, caller);
      assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };
    ctx.deck = await deck('Launch plan');
    ctx.zhDeck = await deck('Roadmap');
    await signIn('official', 'sites.signin', { site: 'official', browse: false }, ctx.fake);
    await signIn('older', 'sites.add', { url: ctx.older.origin, name: 'older', browse: false }, ctx.older);
    ctx.browser = await launch({ width: 1280, height: 1000 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.zh?.close();
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.fake?.close();
    await ctx.older?.close();
    removeTmp(ctx.root);
  });

  async function deck(title) {
    const made = await ctx.call({ action: 'publish', type_url: 'open-artifacts://type/slides', title, open: 'never' });
    const viewUrl = (await ctx.call({ action: 'open', url: made.url })).view_url;
    const deckFile = path.join(made.root, 'project', 'deck.json');
    assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
    const json = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
    await ctx.call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide(title), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
    return { ...made, id: made.url.slice('open-artifacts://artifact/'.length), viewUrl };
  }

  /** A call to the daemon as the command line makes it (its token). */
  const daemonCall = async (route, body) => {
    const response = await fetch(`${ctx.state.url}/api/open-artifacts.${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ctx.state.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = await response.json();
    assert.equal(response.status, 200, `${route}: ${JSON.stringify(answer)}`);
    return answer;
  };
  async function signIn(site, route, body, fake) {
    await daemonCall(route, body);
    assert.ok(fake.approve());
    let result;
    do result = await daemonCall('sites.add.wait', { site, ms: 5000 });
    while (result.status === 'pending');
    assert.equal(result.status, 'done', JSON.stringify(result));
  }

  const body = page => page.evaluate('document.body.innerText');
  const text = (page, selector) => page.evaluate(`${q(selector)}?.textContent ?? null`);
  const has = (page, expression, what, ms = 15000) => page.waitFor(expression, ms).then(async ok => assert.ok(ok, `${what}: ${await body(page)}`));
  const openPanel = async (viewUrl, browser = ctx.browser, label = 'Share') => {
    const page = await browser.load(viewUrl, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    await clickOn(page, `document.querySelector('header button[aria-label="${label}"]')`, 'Share');
    await has(page, q(inCard('official')), 'no cards');
    return page;
  };
  const openCardOf = async (page, site) => {
    if ((await page.evaluate(`${q(inCard(site))}.dataset.open`)) !== 'true') await clickOn(page, q(`[data-share-card-toggle="${site}"]`), `${site}: the card`);
    await has(page, `${q(inCard(site))}.dataset.open === 'true'`, `${site} did not open`);
  };
  const openSettings = async (page, site) => {
    await clickOn(page, q(`[data-share-card-settings="${site}"]`), `${site}: the settings gear`);
    await has(page, q(`[data-share-card-settings-page="${site}"]`), 'no settings page');
  };
  const back = async page => {
    await clickOn(page, q('[data-share-settings-back]'), 'Back');
    await has(page, `!${q('[data-share-card-settings-page]')} && !!${q('[data-share-targets]')}`, 'still on the settings page');
  };
  const unfolded = (page, scope) => page.evaluate(`${q(`${scope} [data-share-expiry-toggle]`)}?.getAttribute('aria-expanded') === 'true'`);
  const line = (page, scope) => text(page, `${scope} [data-share-expiry-toggle]`);
  /** Folds or unfolds "Link expires" under `scope` with the mouse. */
  const toggleExpiry = async (page, scope, open) => {
    await clickOn(page, q(`${scope} [data-share-expiry-toggle]`), 'Link expires');
    await has(page, `${q(`${scope} [data-share-expiry-toggle]`)}.getAttribute('aria-expanded') === '${open}' && !!${q(`${scope} [data-share-expiry-choice]`)} === ${open}`, open ? 'it does not unfold' : 'it does not fold');
  };
  /** Its choices, unfolded: [key, pressed, label]. */
  const choicesOf = async (page, scope) => {
    if (!(await unfolded(page, scope))) await toggleExpiry(page, scope, true);
    return page.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${scope} [data-share-expiry-choice]`)})].map(e => [e.dataset.shareExpiryChoice, e.getAttribute('aria-pressed'), e.textContent.trim()])`);
  };
  const pick = async (page, scope, key) => {
    if (!(await unfolded(page, scope))) await toggleExpiry(page, scope, true);
    await clickOn(page, q(`${scope} [data-share-expiry-choice="${key}"]`), key);
  };
  /** Types a number over what the custom field has, as a person does. */
  const typeAmount = async (page, scope, value) => {
    await clickOn(page, q(`${scope} [data-share-expiry-amount] input`), 'the number');
    await page.evaluate(`${q(`${scope} [data-share-expiry-amount] input`)}.select()`);
    await page.press('Backspace');
    if (value) await page.type(value);
  };
  const unit = (page, scope, name) => clickOn(page, `[...document.querySelectorAll(${JSON.stringify(`${scope} [data-share-expiry-custom] button, ${scope} [data-share-expiry-custom] [role="radio"]`)})].find(b => b.textContent.trim() === ${JSON.stringify(name)})`, name);
  const statusOf = async (id = ctx.deck.id) => daemonCall(`webshare.status?id=${id}`);
  const heldEnd = async () => ctx.fake.shares.get((await statusOf()).share.id).expires_at;
  const about = (iso, seconds) => assert.ok(Math.abs(Date.parse(iso ?? '') - (Date.now() + seconds * 1000)) < 120_000, `${iso} is not about ${seconds} s from now`);

  it('asks before a first share: never, a common time, or any number of hours or days', async () => {
    const page = (ctx.page = await openPanel(ctx.deck.viewUrl));
    await openCardOf(page, 'official');
    await has(page, q(`${PICK}[data-share-expiry="never"]`), 'no "Link expires" in the confirmation');
    assert.equal(await text(page, PICK), 'Link expires · Never', 'folded, it is one line');
    assert.equal(await unfolded(page, PICK), false);
    await shots(page, 'expiry-folded.png');
    assert.deepEqual(await choicesOf(page, PICK), [
      ['never', 'true', 'Never'],
      ['3600', 'false', '1 hour'],
      ['86400', 'false', '1 day'],
      ['604800', 'false', '7 days'],
      ['2592000', 'false', '30 days'],
      ['custom', 'false', 'Custom'],
    ]);
    await pick(page, PICK, '604800');
    await has(page, q(`${PICK}[data-share-expiry="604800"]`), '7 days was not picked');
    assert.match(await text(page, `${PICK} [data-share-expiry-note]`), /^The link stops working at [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d\d\s[AP]M\. It then ends for good, as with Stop sharing\./);
    await sleep(200);
    await shots(page, 'expiry-choices.png');
    await toggleExpiry(page, PICK, false);
    assert.equal(await text(page, PICK), 'Link expires · 7 days', 'folded, the line says the pick');

    await pick(page, PICK, 'custom');
    await has(page, q(`${PICK}[data-share-expiry="custom"] [data-share-expiry-custom]`), 'no custom fields');
    await typeAmount(page, PICK, '');
    await has(page, `${q(`${PICK} [data-share-expiry-problem]`)} && ${q('[data-share-confirm-ok]')}.disabled`, 'an empty number can be shared');
    assert.equal(await text(page, `${PICK} [data-share-expiry-problem]`), 'Enter a whole number: 1 hour at least, 60 days at most.');
    await shots(page, 'expiry-custom-empty.png');
    await clickOn(page, q(`${PICK} [data-share-expiry-toggle]`), 'Link expires');
    await sleep(200);
    assert.ok(await page.evaluate(`!!${q(`${PICK} [data-share-expiry-problem]`)}`), 'what keeps Share off is folded away');
    await unit(page, PICK, 'Hours');
    await typeAmount(page, PICK, '36');
    await page.press('Enter');
    await has(page, `!${q(`${PICK} [data-share-expiry-problem]`)} && !${q('[data-share-confirm-ok]')}.disabled`, '36 hours is refused');
    await sleep(300);
    assert.equal(ctx.fake.shares.size, 0, 'Enter in the number shares nothing');
    await shots(page, 'expiry-custom.png');
    assert.equal(await line(page, PICK), 'Link expires · 36 hours');
    assert.equal(await unfolded(page, PICK), true, 'it folded while the number was typed');
    await clickOn(page, q('[data-share-confirm-ok]'), 'Share');
    await has(page, `${q(inCard('official'))}?.dataset.shareAddress`, 'not shared', 30000);
    about(await heldEnd(), 36 * HOUR);
    await has(page, q(inCard('official', '[data-share-expires]')), 'the card does not say when it ends');
    assert.equal(await page.evaluate(`${q(inCard('official', '[data-share-expires]'))}.dataset.shareExpires`), await heldEnd());
    assert.match(await text(page, inCard('official', '[data-share-expires]')), /^The link stops working at .+\d{4}.+\.$/);
    await shots(page, 'expiry-card.png');
  });

  it('changes it on the settings page: a common time at once, a custom one with Set, and never', async () => {
    const page = ctx.page;
    await openSettings(page, 'official');
    assert.equal(await unfolded(page, SETTING), false, 'the settings page starts with it folded');
    assert.match(await text(page, SETTING), /^Link expires · [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d\d\s[AP]M$/);
    await shots(page, 'expiry-settings-folded.png');
    await pick(page, SETTING, '2592000');
    assert.ok(await until(async () => Date.parse(await heldEnd()) > Date.now() + 29 * DAY * 1000, 8000), 'the service was not told');
    about(await heldEnd(), 30 * DAY);
    await has(page, `${q(SETTING)}.dataset.shareExpires === ${JSON.stringify(await heldEnd())}`, 'the page shows another time');
    await shots(page, 'expiry-settings.png');

    await pick(page, SETTING, 'custom');
    await typeAmount(page, SETTING, '10');
    const before = await heldEnd();
    await sleep(300);
    assert.equal(await heldEnd(), before, 'typing alone changes nothing');
    await shots(page, 'expiry-settings-custom.png');
    await toggleExpiry(page, SETTING, false);
    await toggleExpiry(page, SETTING, true);
    assert.equal(await page.evaluate(`!!${q(`${SETTING} [data-share-expiry-custom]`)}`), false, 'folding lets the unset time go');
    assert.equal(await heldEnd(), before);
    await pick(page, SETTING, 'custom');
    await typeAmount(page, SETTING, '10');
    await clickOn(page, q(`${SETTING} [data-share-expiry-set]`), 'Set');
    await has(page, `!${q(`${SETTING} [data-share-expiry-custom]`)}`, 'the custom fields stay after Set');
    about(await heldEnd(), 10 * DAY);

    // An update leaves the end where it was.
    const end = await heldEnd();
    const sent = ctx.fake.uploads.length;
    await ctx.call({ action: 'publish', url: ctx.deck.url, files: { 'project/slides/s1.html': slide('Launch plan, revised') } });
    await back(page);
    await has(page, q(inCard('official', '[data-share-behind]')), 'the edit is not seen');
    await clickOn(page, q('[data-share-update]'), 'Update now');
    assert.ok(await until(() => ctx.fake.uploads.length > sent, 15000), 'nothing was sent');
    await has(page, `!${q('[data-share-behind]')} && !!${q('[data-share-updated]')}`, 'still behind');
    assert.equal(await heldEnd(), end);

    await openSettings(page, 'official');
    await pick(page, SETTING, 'never');
    await has(page, `${q(SETTING)}?.dataset.shareExpires === 'never'`, 'it still ends');
    assert.equal(await heldEnd(), null);
    await back(page);
    assert.equal(await page.evaluate(`!!${q(inCard('official', '[data-share-expires]'))}`), false, 'the card still says when it ends');
  });

  it('says the link expired once its time is over, and shares again at a new link', async () => {
    const page = ctx.page;
    await openSettings(page, 'official');
    await pick(page, SETTING, '3600');
    await has(page, `${q(SETTING)}?.dataset.shareExpires !== 'never'`, 'no time was set');
    await back(page);
    const { share } = await statusOf();
    ctx.fake.runOut(share.id);
    await daemonCall('shares.refresh', { id: ctx.deck.id });
    await has(page, `${q(inCard('official'))}.dataset.shared === 'no'`, 'still shown as shared');
    await has(page, `document.body.innerText.includes('The link expired and no longer works.')`, 'the panel does not say so');
    await shots(page, 'expiry-over.png');
    await has(page, `!document.querySelector('header [data-share-count]')`, 'the count stays');
    assert.equal((await fetch(share.url)).status, 410);
    if (!(await page.evaluate(`!!${q('[data-share-confirm="snapshot"]')}`))) await clickOn(page, q('[data-share-start="official"], [data-share-begin="official"]'), 'Share…');
    await has(page, q(`${PICK}[data-share-expiry="never"]`), 'the confirmation does not start from Never');
    await clickOn(page, q('[data-share-confirm-ok]'), 'Share');
    await has(page, `${q(inCard('official'))}?.dataset.shareAddress`, 'not shared again', 30000);
    const again = (await statusOf()).share;
    assert.notEqual(again.id, share.id);
    assert.equal(again.expires_at, undefined);
    assert.equal(ctx.fake.shares.get(again.id).expires_at ?? null, null);
    assert.deepEqual(page.problems, []);
    await page.close();
    ctx.page = null;
  });

  it('offers none of it on a service that does not end links by itself', async () => {
    const page = await openPanel(ctx.zhDeck.viewUrl);
    await openCardOf(page, 'older');
    await has(page, q(inCard('older', '[data-share-confirm="snapshot"]')), 'no confirmation');
    assert.equal(await page.evaluate(`!!${q(inCard('older', '[data-share-expiry]'))}`), false);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  it('in Chinese: the line, the choices, a custom time and the card', async () => {
    ctx.zh = await launch({ width: 1280, height: 1000, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await openPanel(ctx.zhDeck.viewUrl, ctx.zh, '分享');
    await openCardOf(page, 'official');
    await has(page, q(PICK), 'no 链接有效期');
    assert.equal(await text(page, PICK), '链接有效期 · 永不过期');
    await shots(page, 'zh-expiry-folded.png');
    const items = await choicesOf(page, PICK);
    assert.deepEqual(items.map(([, , label]) => label), ['永不过期', '1 小时', '1 天', '7 天', '30 天', '自定义']);
    await shots(page, 'zh-expiry-choices.png');
    await pick(page, PICK, 'custom');
    await has(page, q(`${PICK} [data-share-expiry-custom]`), 'no custom fields');
    await typeAmount(page, PICK, '45');
    await shots(page, 'zh-expiry-custom.png');
    await clickOn(page, q('[data-share-confirm-ok]'), '分享');
    await has(page, q(inCard('official', '[data-share-expires]')), 'the card does not say when it ends', 30000);
    assert.match(await text(page, inCard('official', '[data-share-expires]')), /^链接将在 \d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d\d 失效。$/);
    await shots(page, 'zh-expiry-card.png');
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
