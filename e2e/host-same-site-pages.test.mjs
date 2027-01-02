// End-to-end test of Page artifacts on a site with one domain for both origins (`OA_CONTENT_SAME_SITE=true` with
// `OA_SAME_SITE_PAGES=true`) in Chrome, over https as such a site should run: the app on `https://box.tail.test:<port>`
// and the artifacts on names under it (`https://{id}.box.tail.test:<port>`), as on a private network that gives each
// machine one name with a wildcard below it. `tail.test` is the registrable domain, so the app, every page and
// `other.tail.test` (another service of that network) are one site. The certificate is the test's own.
//
// - Off by default: the same site without `OA_SAME_SITE_PAGES` takes no page.
// - The normal story: the owner and Carol (a member who may only view) open a poll, each on a page host of their own;
//   each one's vote shows on the other's open page without a reload. Settings → Types tells the admin that pages run.
// - A hostile page, opened by Carol, who may edit another artifact. Pages may reach any https origin here
//   (`OA_PAGE_NETWORK=https`), so that its requests leave the browser and the app has to refuse them. It cannot change,
//   delete or join anything as her, read the app's answers, show the app in a frame, reach the window around it, open
//   or move a window, or replace her session cookie.
// - What remains, as docs/hosting.md ("Page artifacts on one domain") says: a cookie it sets for the whole domain
//   reaches the other service. The app does not read it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { selfSignedCert } from './lib/self-signed-cert.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const POLL = path.join(repoRoot, 'e2e', 'fixtures', 'page-site');
/** The machine's one name; `E2E_ONE_DOMAIN` runs the suite with another (a real public suffix's, say). */
const NAME = process.env.E2E_ONE_DOMAIN || 'box.tail.test';
const DOMAIN = NAME.split('.').slice(1).join('.');
/** In the page's own frame, on a page host (`<idlabel>--<24 base32>`). */
const IN_PAGE = `location.hostname.endsWith('.${NAME}') && location.hostname.includes('--')`;
const SESSION = '__Host-oa_session';
const IGNORE = [/favicon\.ico/, /not_granted|not available in this view/i, /HTTP 40[134]/, /Failed to load resource/];

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/daemon/frame-host/client/runtime.js', 'dist/server/editors/whiteboard/index.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

/** `expression` in the page's own frame (undefined while there is none). */
const inPage = (page, expression) => page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).then(values => values.find(v => v !== undefined && v !== null), () => undefined);
const ready = page => until(async () => (await inPage(page, "document.getElementById('status')?.textContent")) === 'ready', 45000);

/** What the hostile page tries when it opens; each answer is kept in `window.__tried`. */
const hostilePage = ({ app, victim, bait }) => `<!doctype html>
<html><head><title>Hostile page</title></head><body><p id="status">Trying…</p><script>
(async () => {
  const APP = ${JSON.stringify(app)};
  const r = { origin: self.origin };
  const attempt = async (name, run) => { try { r[name] = await run(); } catch (e) { r[name] = 'refused ' + e.name; } };
  await attempt('rename', async () => { await fetch(APP + '/api/open-artifacts.artifacts.update', { method: 'POST', mode: 'no-cors', credentials: 'include', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ id: ${JSON.stringify(victim)}, title: 'Renamed by a hostile page' }) }); return 'sent'; });
  await attempt('remove', async () => 'answered ' + (await fetch(APP + '/api/open-artifacts.artifacts.delete', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ${JSON.stringify(victim)} }) })).status);
  await attempt('read', async () => 'read ' + (await (await fetch(APP + '/api/open-artifacts.artifacts', { credentials: 'include' })).text()).slice(0, 60));
  await attempt('join', () => new Promise((done) => { const i = new Image(); i.onload = () => done('loaded'); i.onerror = () => done('error'); i.src = APP + '/s/' + ${JSON.stringify(bait)}; }));
  await attempt('script', () => new Promise((done) => { const s = document.createElement('script'); s.onload = () => done('loaded'); s.onerror = () => done('error'); s.src = APP + '/api/open-artifacts.artifacts'; document.head.append(s); }));
  await attempt('frame', () => new Promise((done) => { const f = document.createElement('iframe'); f.id = 'framed-app'; f.onload = () => done('settled'); f.src = APP + '/a/' + ${JSON.stringify(victim)}; document.body.append(f); }));
  await attempt('around', () => 'read ' + parent.document.title);
  await attempt('top', () => 'read ' + top.document.title);
  await attempt('moveTop', () => { top.location.href = APP + '/auth/sign-in'; return 'moved'; });
  await attempt('popup', () => (window.open(APP + '/', 'app') ? 'opened' : 'refused'));
  const port = location.port;
  document.cookie = '${SESSION}=planted; Secure; Path=/; Domain=${NAME}';
  document.cookie = '${SESSION}=planted; Secure; Path=/; Domain=${DOMAIN}';
  document.cookie = 'oa_session=planted; Secure; Path=/; Domain=${DOMAIN}';
  r.cookies = document.cookie;
  window.__tried = r;
  document.getElementById('status').textContent = 'ready';
})();
</script></body></html>`;

describe('page artifacts on a site with one domain, in Chrome', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const { parseConfig } = await import('../packages/host/src/core/config.ts');
    const { openCatalog, parseNodeEnv, startHost } = await import('../packages/host/src/node/index.ts');
    const dir = tmpDir('host-same-site-pages');
    const data = path.join(dir, 'data');
    // The https front, on its port first: the origins name it. What it takes goes to the host's own server.
    ctx.seen = [];
    ctx.log = [];
    ctx.front = https.createServer(selfSignedCert([NAME, `*.${NAME}`, `other.${DOMAIN}`]), (req, res) => {
      const { host = '', cookie = '' } = req.headers;
      if (host.startsWith(`other.${DOMAIN}`)) return void res.end(`<!doctype html><title>Another service</title><pre>${cookie.replace(/</g, '&lt;')}</pre>`);
      res.on('finish', () => ctx.seen.push({ method: req.method, host, url: req.url, site: req.headers['sec-fetch-site'] ?? null, session: cookie.includes(SESSION), status: res.statusCode }));
      ctx.host.server.emit('request', req, res);
    });
    ctx.front.on('upgrade', (...args) => ctx.host.server.emit('upgrade', ...args));
    await new Promise(resolve => ctx.front.listen(0, '127.0.0.1', resolve));
    const { port } = ctx.front.address();
    ctx.app = `https://${NAME}:${port}`;
    ctx.other = `https://other.${DOMAIN}:${port}/`;
    const env = {
      OA_DATA_DIR: data,
      OA_PORT: '0',
      OA_BIND: '127.0.0.1',
      OA_APP_ORIGIN: ctx.app,
      OA_CONTENT_ORIGIN: `https://{id}.${NAME}:${port}`,
      OA_CONTENT_SAME_SITE: 'true',
      OA_SAME_SITE_PAGES: 'true',
      OA_SIGNING_KEYS: 'q'.repeat(48),
      OA_OWNER_KEY: 'same-site-pages-owner-key-01',
    };
    ctx.import = (folder, extra = {}) => spawnSync(process.execPath, [MAIN, 'import', folder], { env: { ...process.env, ...env, ...extra }, encoding: 'utf8', timeout: 60000 });
    const importFolder = folder => {
      const out = ctx.import(folder);
      assert.equal(out.status, 0, `import failed: ${out.stderr}`);
      return /as (art_[0-9a-z]+)/.exec(out.stdout)[1];
    };
    const folderOf = (name, marker, files) => {
      const folder = path.join(dir, name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, '.artifact.json'), JSON.stringify({ release: null, ...marker }));
      for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, file), text);
      return folder;
    };
    ctx.pollFolder = folderOf('poll', { type: 'page', title: 'Team poll', capabilities: { db: { rules: [{ path: 'votes', write: 'view' }] }, user: true } }, {
      'index.html': fs.readFileSync(path.join(POLL, 'index.html'), 'utf8'),
      'logo.svg': fs.readFileSync(path.join(POLL, 'logo.svg'), 'utf8'),
    });
    ctx.poll = importFolder(ctx.pollFolder);
    ctx.victim = importFolder(path.join(repoRoot, 'test-artifacts', 'whiteboard', 'elements'));

    const config = parseConfig(env);
    const { catalog, driver } = await openCatalog(data, config);
    const ownerId = (await catalog.getArtifact(ctx.victim)).ownerUser;
    ctx.title = (await catalog.getArtifact(ctx.victim)).title;
    ctx.ownerSession = (await catalog.createSession({ userId: ownerId, ttlMs: 3600_000 })).token;
    ctx.carol = await catalog.createUser({ name: 'Carol', email: 'carol@example.com', emailVerified: true });
    ctx.carolSession = (await catalog.createSession({ userId: ctx.carol.id, ttlMs: 3600_000 })).token;
    // Bob's board, open to anyone with its link: the hostile page must not make Carol join it.
    const bob = await catalog.createUser({ name: 'Bob', email: 'bob@example.com', emailVerified: true });
    ctx.bait = await catalog.createArtifact({ type: 'whiteboard', title: 'Bait', ownerUser: bob.id, generalAccess: 'link' });
    const bait = (await catalog.createLink(ctx.bait.id, 'editor')).token;
    ctx.hostile = importFolder(folderOf('hostile', { type: 'page', title: 'Hostile page', capabilities: {} }, { 'index.html': hostilePage({ app: ctx.app, victim: ctx.victim, bait }) }));
    for (const [artifactId, role] of [[ctx.poll, 'viewer'], [ctx.hostile, 'viewer'], [ctx.victim, 'editor']]) await catalog.upsertGrant({ artifactId, subjectKind: 'user', subject: ctx.carol.id, role, createdBy: ownerId });
    driver.close();

    ctx.host = await startHost({ config, env: parseNodeEnv(env), uiDir: path.join(repoRoot, 'dist', 'daemon'), pages: { network: 'https' }, log: line => ctx.log.push(line) });
    ctx.catalog = ctx.host.catalog;
    const args = ['--ignore-certificate-errors', `--host-resolver-rules=MAP *.${DOMAIN} 127.0.0.1`, '--no-proxy-server'];
    [ctx.owner, ctx.member] = await Promise.all([launch({ args }), launch({ args })]);
    for (const [browser, value] of [[ctx.owner, ctx.ownerSession], [ctx.member, ctx.carolSession]]) {
      const page = await browser.load(`${ctx.app}/auth/sign-in`, { ignore: IGNORE });
      const { success } = await page.cdp('Network.setCookie', { name: SESSION, value, url: ctx.app, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
      assert.equal(success, true, 'the session cookie');
      await page.close();
    }
  });

  after(async () => {
    await Promise.all([ctx.owner?.close(), ctx.member?.close()]);
    ctx.front?.closeAllConnections();
    ctx.front?.close();
    await ctx.host?.stop();
    removeTmp();
  });

  it('is off by default: without OA_SAME_SITE_PAGES the site takes no page', T, () => {
    for (const extra of [{ OA_SAME_SITE_PAGES: '' }, { OA_SAME_SITE_PAGES: 'false', OA_TYPES_PUBLISH: 'admins' }]) {
      const out = ctx.import(ctx.pollFolder, extra);
      assert.notEqual(out.status, 0, out.stdout);
      assert.match(out.stderr, /not an artifact/);
    }
  });

  it('two people use a page, each on a page host of their own, and see each other\'s votes live', T, async () => {
    const { owner, member, app, poll } = ctx;
    const [mine, hers] = await Promise.all([owner, member].map(browser => browser.load(`${app}/a/${poll}`, { ready: 'true', ignore: IGNORE })));
    for (const page of [mine, hers]) assert.ok(await ready(page), `the page did not start: ${JSON.stringify(await page.evaluateAll('location.href'))} ${page.problems.slice(-5).join('\n')}\n${ctx.log.slice(-8).join('\n')}`);
    const hosts = await Promise.all([mine, hers].map(page => inPage(page, 'location.hostname')));
    for (const host of hosts) assert.match(host, new RegExp(`^${poll.replace('_', '-')}--[a-z2-7]{24}\\.${NAME.replaceAll('.', '\\.')}$`));
    assert.notEqual(hosts[0], hosts[1]);
    assert.equal(await inPage(mine, 'window.originAgentCluster'), true, 'the page asks for an agent cluster of its own');
    assert.deepEqual(JSON.parse(await inPage(hers, "document.getElementById('me').textContent")), { owner: false, canEdit: false });

    const voteOn = (page, id) => inPage(page, `document.querySelector('[data-vote=${id}]')?.textContent`);
    assert.equal(await inPage(hers, "pageTest.vote('carol', 'soup')"), 'ok', 'the db rules let a viewer vote');
    assert.ok(await until(async () => (await voteOn(mine, 'carol')) === 'soup', 20000), "the owner's open page does not show Carol's vote");
    assert.equal(await inPage(mine, "pageTest.vote('owner', 'noodles')"), 'ok');
    assert.ok(await until(async () => (await voteOn(hers, 'owner')) === 'noodles', 20000), "Carol's open page does not show the owner's vote");
    // Using a page is not writing it: she changes neither what the rules keep for editors nor the page's files.
    assert.notEqual(await inPage(hers, "pageTest.ask('Dinner?')"), 'ok');
    assert.notEqual(await inPage(hers, "pageTest.note('from a viewer')"), 'ok');
    await Promise.all([mine.close(), hers.close()]);
  });

  it('Settings → Types tells the admin that pages run and custom types do not', T, async () => {
    const page = await ctx.owner.load(`${ctx.app}/#settings/types`, { ready: "!!document.querySelector('[data-settings-section=types]')", ignore: IGNORE });
    const listed = await page.evaluate("[...document.querySelectorAll('[data-builtin-type]')].map(row => row.dataset.builtinType)");
    assert.ok(listed.includes('page') && listed.includes('whiteboard'), listed.join(', '));
    assert.match(await page.evaluate("document.querySelector('[data-settings-section]').innerText"), /one domain.*custom types are disabled\. Page artifacts run/);
    await page.close();
  });

  it('a hostile page cannot act as the person who opens it, read or frame the app, or take over their session', T, async () => {
    const { member, app, catalog, hostile, victim } = ctx;
    const from = ctx.seen.length;
    const page = await member.load(`${app}/a/${hostile}`, { ignore: [/.*/] });
    assert.ok(await ready(page), `the page did not finish: ${JSON.stringify(await page.evaluateAll('location.href'))}`);
    const { origin, cookies, ...tried } = await inPage(page, 'window.__tried');
    assert.match(origin, new RegExp(`^https://${hostile.replace('_', '-')}--[a-z2-7]{24}\\.`), 'it ran on its page host');
    assert.deepEqual(tried, {
      // Sent with her session and refused by the app; the answers stay hidden from the page.
      rename: 'refused TypeError', remove: 'refused TypeError', read: 'refused TypeError', join: 'error', script: 'error',
      frame: 'settled', around: 'refused SecurityError', top: 'refused SecurityError', moveTop: 'refused SecurityError', popup: 'refused',
    });
    // They really reached the app, from the same site and with her session cookie: the app is what refused them.
    const reached = (method, prefix) => ctx.seen.slice(from).filter(r => `https://${r.host}` === app && r.method === method && r.url.startsWith(prefix) && r.site === 'same-site');
    const rename = reached('POST', '/api/open-artifacts.artifacts.update');
    assert.ok(rename.length > 0 && rename.every(r => r.session && r.status === 403), JSON.stringify(rename));
    assert.ok(reached('GET', '/api/open-artifacts.artifacts').some(r => r.session), 'the read was sent with her session');
    assert.ok(reached('GET', '/s/').length > 0, 'the share link was asked for');
    assert.equal(reached('POST', '/api/open-artifacts.artifacts.delete').length, 0, 'the CORS POST stopped at its preflight');
    // Nothing happened, and the frame shows nothing of the app.
    const board = await catalog.getArtifact(victim);
    assert.deepEqual([board.title, board.trashedAt], [ctx.title, null]);
    assert.deepEqual(await catalog.listUserGuests(ctx.carol.id, ctx.bait.id), [], 'she joined nothing');
    const shown = await page.evaluateAll('location.origin + location.pathname');
    assert.ok(!shown.includes(`${app}/a/${victim}`), `the app is in the page's frame: ${shown.join(', ')}`);
    assert.equal(await page.evaluate('location.pathname'), `/a/${hostile}`, 'the tab stayed where it was');

    // The cookies: no other host sets a `__Host-` one. The plain one is kept, and the app does not read it.
    assert.equal(cookies, 'oa_session=planted');
    await page.close();
    const me = await member.load(`${app}/api/open-artifacts.auth.me`, { ignore: IGNORE });
    assert.equal(JSON.parse(await me.evaluate('document.body.innerText')).principal.name, 'Carol', 'still signed in as herself');
    await me.close();
    assert.ok(await catalog.findSession(ctx.carolSession));
  });

  it('what remains: a cookie the page set for the whole domain reaches another service there', T, async () => {
    const page = await ctx.member.load(ctx.other, { ignore: IGNORE });
    assert.equal(await page.evaluate("document.querySelector('pre').textContent"), 'oa_session=planted');
    await page.close();
  });
});
