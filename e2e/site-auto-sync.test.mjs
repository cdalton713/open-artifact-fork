// Automatic sync of installed design systems on a site (#206): the real Node host (`packages/host`) on a free port, its
// owner in Chrome. One design system, and three copies of it: two design canvases and a deck.
//
//  (a) The Theme tab offers Automatically sync updates, off. Turned on in one canvas, and in the deck, it brings that
//      copy up to date; the other canvas keeps its copy.
//  (b) The system changes. The canvas with a page open follows by itself, the page says Up to date without a reload,
//      and its history names the automatic sync; the deck follows when it is next opened; the other canvas says Behind
//      source.
//  (c) A copy changed in its canvas pauses it: the page says why, and Sync and replace takes the system's files.
//  (d) A copy whose file refuses to be looked at now and then (Windows, while another program has it in hand) is synced
//      all the same, not taken for changed or behind.
//
// `OA_E2E_SHOTS=<folder>` saves screenshots (names start `site-auto-sync-`).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { freePort, zipFolder } from './lib/cloudflare.mjs';
import { cookieOf } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const REFUSED = pathToFileURL(path.join(repoRoot, 'e2e', 'lib', 'refused-looks.mjs')).href;
const SYSTEM = path.join(repoRoot, 'e2e', 'fixtures', 'design-system');
const CANVAS = path.join(repoRoot, 'e2e', 'fixtures', 'design');
const DECK = path.join(repoRoot, 'test-artifacts', 'slides', 'browser-smoke');
const IGNORE = [/favicon\.ico/];
const TOKENS = 'project/ds/harbor/tokens.json';
const LABEL = 'Automatically sync updates';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const picture = screenshots();
/** A picture once the panel's own transitions are over. */
const shots = async (page, name) => {
  if (!picture.dir) return;
  await sleep(500);
  await picture(page, name);
};

// In the editor's own frame (the Shell frames it from another origin): `evaluateAll` and `waitFor` ask every frame.
const TAB = `[...document.querySelectorAll('[role=tab], [aria-label="Panel"] button, [aria-label="Panel"] [role=radio]')].find(t => t.textContent.trim() === 'Theme')`;
const TOGGLE = `document.querySelector('[aria-label=${JSON.stringify(LABEL)}]')`;
const ON = `(e => !!e && (e.getAttribute('aria-checked') === 'true' || e.checked === true))(${TOGGLE})`;
const OFF = `(e => !!e && (e.getAttribute('aria-checked') === 'false' || e.checked === false))(${TOGGLE})`;
const says = text => `[...document.querySelectorAll('[role=status]')].some(e => e.textContent.includes(${JSON.stringify(text)}))`;
const button = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/home/index.html', 'dist/daemon/shell/index.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

describe('automatic sync of design systems on a site', { skip: skip() }, () => {
  const ctx = {};
  const ids = {};
  const views = {};

  const upload = async folder => {
    const answer = await fetch(`${ctx.app}/api/open-artifacts.artifacts.import`, { method: 'POST', headers: { cookie: `oa_session=${ctx.session}`, origin: ctx.app, 'content-type': 'application/zip' }, body: await zipFolder(folder) });
    const text = await answer.text();
    assert.equal(answer.status, 201, text);
    return JSON.parse(text).id;
  };

  /** A copy of `source` with Harbor installed in it, on the site. */
  const install = async (source, title) => {
    const root = path.join(ctx.dir, title);
    fs.cpSync(source, root, { recursive: true });
    fs.mkdirSync(path.join(root, 'project/ds/harbor'), { recursive: true });
    for (const file of ['tokens.json', 'README.md']) fs.copyFileSync(path.join(SYSTEM, 'project', file), path.join(root, 'project/ds/harbor', file));
    const index = path.join(root, 'project', source === DECK ? 'deck.json' : 'canvas.json');
    const data = JSON.parse(fs.readFileSync(index, 'utf8'));
    data.title = title;
    data.designSystems = [{ title: 'Harbor', namespace: 'harbor', artifact: `open-artifacts://artifact/${ids.system}`, version: null, copiedAt: '2026-01-01T00:00:00Z' }];
    fs.writeFileSync(index, JSON.stringify(data));
    return upload(root);
  };

  /** A call of an artifact's own page (its address is on a host of its own), as its owner. */
  const page = (name, route, body) =>
    new Promise((resolve, reject) => {
      const url = new URL(route, views[name]);
      const asked = request({ host: '127.0.0.1', port: ctx.port, method: body ? 'POST' : 'GET', path: url.pathname + url.search, headers: { host: url.host, origin: url.origin, ...(body ? { 'content-type': 'application/json' } : {}) } }, answer => {
        let text = '';
        answer.on('data', chunk => (text += chunk));
        answer.on('end', () => (answer.statusCode === 200 ? resolve(text) : reject(new Error(`${route}: ${answer.statusCode} ${text}`))));
      });
      asked.on('error', reject);
      asked.end(body ? JSON.stringify(body) : undefined);
    });
  const read = (name, file) => page(name, `_api/file?path=${encodeURIComponent(file)}`);
  const save = (name, file, content) => page(name, '_api/publish', { client: 'e2e', files: { [file]: { content } } });
  const accentOf = async name => JSON.parse(await read(name, TOKENS)).color.tokens.find(t => t.name === 'accent').value.light;
  /** The system's owner changes its accent color. */
  const recolor = async accent => save('system', 'project/tokens.json', (await read('system', 'project/tokens.json')).replace(/("name":"accent","value":\{"light":")[^"]+/, `$1${accent}`));

  /** The artifact's page, at its Theme tab. */
  const open = async name => {
    const shown = await ctx.browser.load(`${ctx.app}/a/${ids[name]}`, { ready: "document.readyState === 'complete'", ignore: IGNORE });
    assert.ok(await shown.waitFor(`!!document.querySelector('button[aria-label="Show the properties panel"]') || !!(${TAB})`, 20000), `${name}: no editor`);
    await shown.evaluateAll(`document.querySelector('button[aria-label="Show the properties panel"]')?.click()`);
    assert.ok(await shown.waitFor(`!!(${TAB})`, 10000), `${name}: no Theme tab`);
    await shown.evaluateAll(`(${TAB})?.click()`);
    assert.ok(await shown.waitFor(`document.querySelectorAll('[aria-label=${JSON.stringify(LABEL)}]').length === 1`, 15000), `${name}: the Theme tab has no ${LABEL}, or two`);
    return shown;
  };

  before(async () => {
    ctx.dir = tmpDir('site-auto-sync');
    ctx.port = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;
    const env = { ...process.env, OA_DATA_DIR: path.join(ctx.dir, 'data'), OA_PORT: String(ctx.port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${ctx.port}` };
    for (const key of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_PLUGINS', 'OA_PLUGINS_FILE']) delete env[key];
    env.OA_E2E_REFUSE = ctx.refuse = path.join(ctx.dir, 'refuse');
    ctx.log = '';
    ctx.host = spawn(process.execPath, ['--import', REFUSED, MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    assert.ok(signIn(), `the host printed no sign-in address:\n${ctx.log}`);
    ctx.browser = await launch({ width: 1280, height: 860 });
    const home = await ctx.browser.load(signIn(), { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await home.evaluate(`document.querySelector('form[action="/auth/owner-key"] button[type=submit]').click()`);
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${ctx.app}/`)}`, 20000), 'not signed in');
    ctx.session = await cookieOf(home, ctx.app, 'oa_session');
    await home.close();

    ids.system = await upload(SYSTEM);
    ids.active = await install(CANVAS, 'Active prototype');
    ids.approved = await install(CANVAS, 'Approved design');
    ids.deck = await install(DECK, 'Launch deck');
    for (const [name, id] of Object.entries(ids)) {
      const html = await (await fetch(`${ctx.app}/a/${id}`, { headers: { cookie: `oa_session=${ctx.session}`, accept: 'text/html' } })).text();
      const found = /"pageUrl":("[^"]+")/.exec(html);
      assert.ok(found, `${name}: no page address`);
      views[name] = JSON.parse(found[1]);
    }
  });

  after(async () => {
    await ctx.browser?.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp(ctx.dir);
  });

  it('is off until it is turned on in the Theme tab, for that canvas or deck alone', T, async () => {
    await recolor('#1e6fd9');
    for (const name of ['active', 'deck']) {
      const shown = await open(name);
      assert.ok(await shown.waitFor(`${OFF} && ${says('Behind source')}`, 10000), `${name}: not off and behind`);
      await shots(shown, `site-auto-sync-${name}-off.png`);
      await shown.evaluateAll(`${TOGGLE}?.click()`);
      assert.ok(await shown.waitFor(`${ON} && ${says('Up to date')}`, 15000), `${name}: turning it on did not sync`);
      assert.equal(await accentOf(name), '#1e6fd9');
      await shots(shown, `site-auto-sync-${name}-on.png`);
      if (name === 'deck') await shown.close();
      else ctx.active = shown;
    }
    assert.equal(await accentOf('approved'), '#c2562b');
  });

  it('follows the system: at once where a page is open, on opening elsewhere, never where it is off', T, async () => {
    await recolor('#1257b8');
    for (const end = Date.now() + 30000; Date.now() < end && (await accentOf('active')) !== '#1257b8'; ) await sleep(250);
    assert.equal(await accentOf('active'), '#1257b8', 'the open canvas followed');
    assert.ok(await ctx.active.waitFor(`${ON} && ${says('Up to date')}`, 10000), 'the open page says so without a reload');
    const { versions } = JSON.parse(await page('active', '_api/history'));
    assert.match(versions[0].author.name, /^Automatic sync/);
    assert.equal((await ctx.active.evaluateAll(`[...document.querySelectorAll('[role=status]')].filter(e => e.textContent === 'Up to date').length`)).filter(n => n > 0)[0], 2, 'the look and the system say the same');
    // Nobody has the deck open.
    assert.equal(await accentOf('deck'), '#1e6fd9');
    const deck = await open('deck');
    for (const end = Date.now() + 10000; Date.now() < end && (await accentOf('deck')) !== '#1257b8'; ) await sleep(100);
    assert.equal(await accentOf('deck'), '#1257b8', 'the deck followed when it was opened');
    assert.ok(await deck.waitFor(says('Up to date'), 10000));
    await deck.close();
    const approved = await open('approved');
    assert.ok(await approved.waitFor(`${OFF} && ${says('Behind source')}`, 10000));
    assert.equal(await accentOf('approved'), '#c2562b');
    await shots(approved, 'site-auto-sync-approved-kept.png');
    await approved.close();
  });

  it('pauses on a copy changed in its canvas, says why, and Sync and replace goes on', T, async () => {
    await save('active', TOKENS, (await read('active', TOKENS)).replace('#1257b8', '#aa0000'));
    assert.ok(await ctx.active.waitFor(`${ON} && ${says('Paused: this copy was changed here.')}`, 15000), 'the open page does not say it is paused');
    await recolor('#0b7a4b');
    await sleep(12000);
    assert.equal(await accentOf('active'), '#aa0000', 'the change made here is kept');
    await shots(ctx.active, 'site-auto-sync-active-paused.png');
    await ctx.active.evaluateAll(`${button('Sync and replace')}?.click()`);
    assert.ok(await ctx.active.waitFor(`${ON} && ${says('Up to date')} && !${says('Paused')}`, 15000), 'still paused after Sync and replace');
    assert.equal(await accentOf('active'), '#0b7a4b');
    await ctx.active.close();
  });

  it('syncs a copy whose file refuses to be looked at now and then', T, async () => {
    const shown = await open('approved');
    assert.ok(await shown.waitFor(`${OFF} && ${says('Behind source')}`, 10000));
    fs.writeFileSync(ctx.refuse, 'ds/harbor/tokens.json');
    try {
      await shown.evaluateAll(`${TOGGLE}?.click()`);
      assert.ok(await shown.waitFor(`${ON} && ${says('Up to date')} && !${says('Paused')}`, 15000), `turning it on did not sync:\n${ctx.log.slice(-2000)}`);
      assert.equal(await accentOf('approved'), '#0b7a4b');
      const refused = fs.readFileSync(`${ctx.refuse}.log`, 'utf8').split('\n').filter(line => line.includes(ids.approved));
      assert.ok(refused.some(line => !line.startsWith('rename ')), 'no look at the copy was refused');
      assert.ok(refused.some(line => line.startsWith('rename ')), 'no rename over the copy was refused');
    } finally {
      fs.rmSync(ctx.refuse, { force: true });
    }
    await shown.close();
  });
});
