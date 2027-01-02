// A portal on a sibling host, the site, and the editor on a separate content site. Only the site gets the cookie.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { freePort } from './lib/cloudflare.mjs';
import { abilities, byText, writeNote } from './lib/host-page.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const DRAWN = '!!document.querySelector(".wb-elements [data-wb-id]")';
const shots = screenshots();
const built = ['dist/daemon/shell/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/server/editors/whiteboard/index.html'];
const skip = browserOff || !findChrome() ? 'no browser' : built.every(f => fs.existsSync(path.join(repoRoot, f))) ? false : 'run npm run build first';

describe('individual artifacts in a trusted portal', { skip }, () => {
  let browser, host, portal, app, allowed, other, cross, board, poll, spare, cookie;
  const sessions = new Map();

  before(async () => {
    const { parseConfig } = await import('../packages/host/src/core/config.ts');
    const { sessionCookie } = await import('../packages/host/src/core/http.ts');
    const { startHost, parseNodeEnv } = await import('../packages/host/src/node/index.ts');
    portal = createServer((req, res) => {
      const src = req.url === '/nested' ? allowed : app + (req.url === '/poll' ? '/a/' + poll : req.url === '/spare' ? '/a/' + spare : req.url === '/library' ? '/' : '/a/' + board);
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(`<!doctype html><link rel="icon" href="data:,"><script>
        window.received = [];
        addEventListener("message", e => { if (e.origin === ${JSON.stringify(app)}) received.push(e.data); });
        </script><style>body{font:16px system-ui}iframe{width:100%;height:88vh;border:1px solid #ccc}</style>
        <p>Internal portal</p><iframe src="${src}"></iframe>`);
    });
    portal.listen(0, '127.0.0.1');
    await once(portal, 'listening');
    [allowed, other, cross] = ['portal.oa', 'other.oa', 'portal.other'].map(name => `http://${name}.localhost:${portal.address().port}`);
    const port = await freePort();
    app = `http://app.oa.localhost:${port}`;
    const env = {
      OA_APP_ORIGIN: app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
      OA_DATA_DIR: tmpDir('host-portal'), OA_BIND: '127.0.0.1', OA_PORT: String(port),
      OA_SIGNING_KEYS: randomBytes(32).toString('hex'), OA_OWNER_KEY: randomBytes(32).toString('hex'),
      OA_FRAME_ANCESTORS: `${allowed},${cross}`,
    };
    const importFolder = folder => {
      const cli = path.join(repoRoot, 'packages/host/src/node/main.ts');
      const result = execFileSync(process.execPath, [cli, 'import', folder], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
      const id = /as (art_[0-9a-z]+)/.exec(result)?.[1];
      assert.ok(id, result);
      return id;
    };
    board = importFolder(path.join(repoRoot, 'test-artifacts/whiteboard/elements'));
    const folder = tmpDir('portal-poll');
    fs.cpSync(path.join(fixtures, 'page-site'), folder, { recursive: true });
    fs.writeFileSync(path.join(folder, '.artifact.json'), JSON.stringify({ type: 'page', capabilities: { db: {}, user: true } }));
    poll = importFolder(folder);
    spare = importFolder(path.join(repoRoot, 'test-artifacts/whiteboard/pages'));
    const config = parseConfig(env);
    cookie = sessionCookie(config);
    host = await startHost({ config, env: parseNodeEnv(env), uiDir: path.join(repoRoot, 'dist/daemon'), log: () => {} });
    const { catalog } = host;
    const { ownerUser } = await catalog.getArtifact(board);
    for (const role of ['owner', 'editor', 'commenter', 'viewer']) {
      const userId = role === 'owner' ? ownerUser : (await catalog.createUser({ name: 'Test ' + role })).id;
      if (role !== 'owner') {
        for (const artifactId of [board, poll]) await catalog.upsertGrant({ artifactId, subjectKind: 'user', subject: userId, role, createdBy: ownerUser });
      }
      sessions.set(role, (await catalog.createSession({ userId, ttlMs: 600000 })).token);
    }
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
    await host?.stop();
    if (portal?.listening) await new Promise(resolve => portal.close(resolve));
    removeTmp();
  });

  // Install the session exactly as the site would after top-level sign-in.
  async function signIn(role) {
    const tab = await browser.load(app + '/auth/sign-in', { settle: 0 });
    await tab.cdp('Network.setCookie', { name: cookie.name, value: sessions.get(role), url: app, ...cookie.options });
    await tab.close();
  }

  /** What `fn` finds, asked again until it finds something. */
  async function found(fn, ms) {
    for (const end = Date.now() + ms; ; await new Promise(resolve => setTimeout(resolve, 100))) {
      const value = await fn();
      if (value || Date.now() > end) return value;
    }
  }

  /** Presses what `selector` finds in the framed site, with the real mouse. */
  async function press(tab, selector, what) {
    const at = await found(async () => {
      const places = await tab.evaluateAll(`(() => { if (location.origin !== ${JSON.stringify(app)}) return; const r = (${selector})?.getBoundingClientRect(); return r?.width ? [r.x + r.width / 2, r.y + r.height / 2] : undefined; })()`);
      return places.find(Array.isArray);
    }, 15000);
    assert.ok(at, `nothing to press: ${what}`);
    const frame = await tab.evaluate(`(() => { const r = document.querySelector('iframe'); const b = r.getBoundingClientRect(); return [b.x + r.clientLeft, b.y + r.clientTop]; })()`);
    await tab.click(at[0] + frame[0], at[1] + frame[1]);
  }

  /** The address of the tab a press opened, once it is there; that tab is closed again. */
  async function opened(tab, pathname) {
    const target = await found(async () => {
      const { targetInfos } = await tab.cdp('Target.getTargets');
      return targetInfos.find(t => t.type === 'page' && t.url.startsWith(app) && new URL(t.url).pathname === pathname);
    }, 10000);
    if (target) await tab.cdp('Target.closeTarget', { targetId: target.targetId });
    return target?.url;
  }

  const titleMenu = `document.querySelector('button[aria-label="Artifact options"]')`;

  it('keeps every role and saves edits, and takes no orders from the portal', T, async () => {
    for (const [role, comment, edit] of [['owner', 200, 200], ['editor', 200, 200], ['commenter', 200, 403], ['viewer', 403, 403]]) {
      await signIn(role);
      const tab = await browser.load(allowed, { ready: DRAWN, ignore: [/favicon\.ico/] });
      assert.ok((await tab.evaluateAll(DRAWN)).includes(true), 'the editor must draw in the portal');
      await tab.evaluate(`document.querySelector('iframe').contentWindow.postMessage({openArtifacts:'host_hello', caps:{switcher:true, home:true}, agentName:'Portal', theme:{scheme:'dark'}}, ${JSON.stringify(app)})`);
      assert.deepEqual(await abilities(tab), { role, comment, edit });
      if (role === 'editor') assert.equal(await writeNote(tab, 'kept', 'Saved from the portal'), 200);
      if (role === 'viewer') assert.ok(await tab.waitFor(`document.querySelector('[data-wb-id="kept"]')`, 10000));
      assert.deepEqual(await tab.evaluate('window.received.map(m => m.openArtifacts)'), ['shell_hello'], 'the site never answers as it does its own app');
      assert.ok(!(await tab.evaluateAll(`document.documentElement.dataset.theme === 'dark'`)).includes(true));
      await shots(tab, `portal-${role}.png`);
      await tab.close();
    }
  });

  it('lets an editor update a Page on its separate page host', T, async () => {
    await signIn('editor');
    const tab = await browser.load(allowed + '/poll', { ready: '!!window.pageTest' });
    const answers = await tab.evaluateAll(`window.pageTest && document.getElementById('me').textContent`);
    assert.ok(answers.includes(JSON.stringify({ owner: false, canEdit: true })), 'the editor should be able to update the poll');
    assert.ok((await tab.evaluateAll(`window.pageTest?.ask('Where should we meet?')`)).includes('ok'));
    assert.ok(await tab.waitFor(`document.getElementById('question')?.textContent === 'Where should we meet?'`));
    await shots(tab, 'portal-page.png');
    await tab.close();
  });

  it('blocks the library, an unlisted ancestor and a sign-in redirect even on a listed cross-site portal', T, async () => {
    await signIn('viewer');
    for (const url of [allowed + '/library', other, other + '/nested', cross]) {
      const tab = await browser.load(url);
      assert.ok(tab.problems.some(problem => problem.includes('frame-ancestors')), url);
      assert.ok(!(await tab.evaluateAll(DRAWN)).includes(true), url);
      assert.equal([...tab.urls].some(u => u.startsWith(app + '/auth/sign-in')), url === cross, url);
      await tab.close();
    }
  });

  // The library and sign-in refuse every frame: going there inside the portal left the browser's error page.
  it('opens the library in a new tab, and offers no Close', T, async () => {
    await signIn('owner');
    const tab = await browser.load(allowed, { ready: DRAWN, ignore: [/favicon\.ico/] });
    await press(tab, titleMenu, 'the title menu');
    await press(tab, byText('Switch artifact'), 'Switch artifact');
    await press(tab, byText('All artifacts'), 'All artifacts');
    assert.equal(await opened(tab, '/'), app + '/');
    assert.ok((await tab.evaluateAll(DRAWN)).includes(true), 'the portal still shows the artifact');
    assert.ok(!(await tab.evaluateAll(`!!document.querySelector('button[aria-label="Close"]')`)).includes(true), 'there is nothing to close to');
    assert.ok(!tab.problems.some(problem => problem.includes('frame-ancestors')), tab.problems.join('\n'));
    await shots(tab, 'portal-library.png');
    await tab.close();
  });

  // The portal's own title and address stayed on the first artifact: it cannot read where the frame went.
  it('tells the portal which artifact it shows, after a switch, Back, Forward and a rename', T, async () => {
    await signIn('owner');
    const tab = await browser.load(allowed, { ready: DRAWN, ignore: [/favicon\.ico/] });
    await press(tab, titleMenu, 'the title menu');
    await press(tab, byText('Switch artifact'), 'Switch artifact');
    await press(tab, `[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.includes('Pages test'))`, 'the other whiteboard');
    const told = async (id, title) => {
      const last = () => tab.evaluate('received.at(-1)');
      await found(async () => ((m) => m?.id === id && m.title === title)(await last()), 15000);
      const { version, protocol, ...said } = await last();
      assert.ok(version && protocol);
      assert.deepEqual(said, { openArtifacts: 'shell_hello', artifact: app + '/a/' + id, id, title, type: 'whiteboard' });
    };
    await told(spare, 'Pages test');
    const go = async by => {
      const { entries, currentIndex } = await tab.cdp('Page.getNavigationHistory');
      await tab.cdp('Page.navigateToHistoryEntry', { entryId: entries[currentIndex + by].id });
    };
    await go(-1);
    await told(board, 'Whiteboard element test');
    await go(1);
    await told(spare, 'Pages test');
    assert.equal(await tab.evaluate('received.length'), 4, 'once for each artifact that loaded');
    assert.ok(await found(async () => (await tab.evaluateAll(DRAWN)).includes(true), 20000));
    await press(tab, titleMenu, 'the title menu');
    await press(tab, byText('Rename'), 'Rename');
    const naming = `(e => e?.matches('input[aria-label="Artifact name"]') && e.selectionEnd > 0)(document.activeElement)`;
    assert.ok(await found(async () => (await tab.evaluateAll(naming)).includes(true), 10000), 'the name field has the focus');
    await new Promise(resolve => setTimeout(resolve, 600)); // the closing menu hands the focus back once
    await tab.type('Team map');
    await tab.press('Enter');
    await told(spare, 'Team map');
    assert.equal(await tab.evaluate('received.length'), 5, 'and once for the new name');
    await tab.close();
  });

  it('says an artifact moved to the trash is there, with the trash a tab away', T, async () => {
    await signIn('owner');
    const tab = await browser.load(allowed + '/spare', { ready: DRAWN, ignore: [/favicon\.ico/] });
    await press(tab, titleMenu, 'the title menu');
    await press(tab, byText('Move to trash'), 'Move to trash');
    await press(tab, `[...document.querySelectorAll('[role=alertdialog] button, [role=dialog] button')].find(e => e.textContent.trim() === 'Move to trash')`, 'the confirmation');
    await press(tab, byText('Open trash'), 'Open trash');
    assert.equal(await opened(tab, '/'), app + '/#settings/trash');
    assert.ok(!tab.problems.some(problem => problem.includes('frame-ancestors')), tab.problems.join('\n'));
    await shots(tab, 'portal-trashed.png');
    await tab.close();
  });

  it('lets a visitor of a public artifact sign in in a new tab', T, async () => {
    await host.catalog.setGeneralAccess(board, 'public');
    const tab = await browser.load(app + '/auth/sign-in', { settle: 0 });
    await tab.cdp('Network.deleteCookies', { name: cookie.name, url: app });
    await tab.close();
    const page = await browser.load(allowed, { ready: DRAWN, ignore: [/favicon\.ico/] });
    await press(page, byText('Sign in'), 'Sign in');
    assert.equal(await opened(page, '/auth/sign-in'), `${app}/auth/sign-in?return_to=${encodeURIComponent('/a/' + board)}`);
    assert.ok((await page.evaluateAll(DRAWN)).includes(true), 'the portal still shows the artifact');
    await page.close();
  });
});
