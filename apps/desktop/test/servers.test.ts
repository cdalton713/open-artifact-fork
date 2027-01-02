import type { Harness } from '@openartifactsai/harness-kit';
import { createHarness } from '@openartifactsai/harness-kit';
import { REPLICA_ROUTES, type DaemonState, type SitesView } from '@openartifactsai/protocol';
import type { TabInfo } from '../src/contracts.ts';
import type { ServersView } from '../src/servers.ts';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present, replyValue } from './lib/assertions.ts';
import type { FrameMatch } from './lib/cdp.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The site switcher and Settings → Sharing, against two real Open Artifacts sites (`packages/host`) on loopback ports
 * of this computer: the switcher's rows (the daemon's sites that are on, in its order), adding a site from the
 * switcher's "Add a site…" (its address, what it offers, a name, "Make this the default site", then the site's code and
 * the approval), choosing the default site in the switcher (only the default: automatic publishing as it was, new
 * artifacts stay here) and "Only on this computer" (no default), "Manage sites…" opening Settings → Sharing, automatic
 * publishing (the app's new artifacts and an agent's go up to the site, their tabs stay here on the local copy; off,
 * nothing goes up), an artifact worked on live and on a local copy again (its tab goes to the site's page and back),
 * changes made on the command line showing in the app, a site that stops (the tab of an artifact worked on live shows the
 * working copy, which can be edited),
 * the sites' pages in a partition of their own (no preload, no daemon token, cookies of their own), "Open site"
 * (`desktop.sites.open`, by the site's id: a tab of its page; this network, an unknown id and an address refused), and
 * removing a site in Settings → Sharing (asked first).
 *
 * Throwaway profile, free ports that are not 4800; the sites listen on 127.0.0.1 only, their data in the profile, and
 * are stopped by their pids; the daemon by the pid its own daemon.json names. The approval is made as the person's
 * click on the site's page would be (its owner-key sign-in and its form), never in a browser.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { TYPES } from './lib/editing.ts';
import { RUNTIME, cleanEnv, daemonState, electronBinary, freePort, leftovers, makeProfile, sleep, stopDaemon, until } from './lib/env.ts';
import { startHost } from './lib/host.ts';

const T = { timeout: 240_000 };
const js = (value: unknown) => JSON.stringify(value);
const SERVER_PARTITION = 'persist:open-artifacts-servers';
const LOCAL_PARTITION = 'persist:open-artifacts-pages';
const inDocs = (url: string) => /\/docs\/[0-9a-f]+\//.test(url);

describe('the site switcher, with two sites on this computer', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let alpha: Awaited<ReturnType<typeof startHost>>;
  let beta: Awaited<ReturnType<typeof startHost>>;
  let state: DaemonState | null;
  let agent: Harness;
  /** The doc made with automatic publishing on, then worked on live: its tab shows it on alpha. */
  let published: string;

  const by = (testid: string) => `document.querySelector('[data-testid=${js(testid)}]')`;
  const click = (testid: string) => app.chrome.clickOn(by(testid));
  const has = (testid: string) => app.chrome.evaluate<boolean>(`!!${by(testid)}`);
  /** Types into a field as an input method commits text. */
  const fill = async (testid: string, text: string) => {
    await app.chrome.evaluate<boolean>(`${by(testid)}.focus(), ${by(testid)}.select?.(), true`);
    await app.chrome.type(text);
  };
  const view = () => app.chrome.evaluate<ServersView>('desktop.servers.get(true)');
  const daemonLog = () => readFileSync(join(profile.oaHome, 'logs', 'daemon.log'), 'utf8');
  /** The command line of the runtime the app carries, in the profile (`remote …`), with its JSON answer. */
  const cli = (...args: string[]) => {
    const run = spawnSync(electronBinary(), [join(RUNTIME, 'scripts', 'open-artifacts.mjs'), ...args], {
      env: cleanEnv(profile, port, { ELECTRON_RUN_AS_NODE: '1' }),
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(run.status, 0, `open-artifacts ${args.join(' ')}: ${run.stderr}${run.stdout}`);
    return run.stdout;
  };
  const status = () => JSON.parse(cli('remote', 'status', '--json')) as import('../src/library.ts').RemotesResponse;
  const tab = async (id: string) => (await app.state()).tabs.find((t) => t.id === id);
  const tabInfo = (id: string) => app.chrome.evaluate<TabInfo | null>(`desktop.test.tabInfo(${js(id)})`);
  const record = (id: string) => library(daemonState(profile), `artifact?id=${encodeURIComponent(id)}`);
  /** A device sign-in made without the switcher (the second site), approved on the site. */
  const addDirect = async (host: Awaited<ReturnType<typeof startHost>>) => {
    // The daemon's routes of the command line's `remote add` (the app no longer calls them).
    const started = (await library(state, 'remotes.add', { name: host.name, host: host.origin, browse: false })) as { user_code?: string };
    assert.ok(started.user_code, js(started));
    await host.approve(started.user_code);
    const done = (await library(state, 'remotes.add.wait', { name: host.name, ms: 20_000 })) as { status?: string };
    assert.equal(done.status, 'done', js(done));
  };
  /** The page of a tab's view, attached (`match(url)` tells it from the other views). */
  const pageOf = async (match: FrameMatch) => {
    const target = await app.cdp.waitTarget((t) => t.type === 'page' && match(t.url));
    const page = await app.cdp.attach(target.targetId);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    return page;
  };
  const closePanel = async () => {
    if (await has('server-panel')) await app.chrome.clickOn(`${by('server-panel')}.querySelector('.service-head .icon-button')`);
    await app.chrome.waitFor(`!${by('server-panel')}`, 5000);
  };
  /** The daemon's Link default and automatic publishing (`cloud.settings`), as the command line's `remote` sets them. */
  const cloudSettings = (body: { default?: string; publish?: 'auto' | 'manual' }) => library(state, 'cloud.settings', body);
  /** "Open site" (`desktop.sites.open`), as the bridge gives it to this page. */
  const openSite = (id: string) => app.chrome.evaluate<{ ok: boolean; error?: string }>(`desktop.sites.open(${js(id)})`);
  /** Where a published artifact is worked on, chosen as the library's page chooses it (`desktop.library.copies.mode`). */
  const workOn = async (id: string, mode: 'live' | 'local') => {
    const reply = await app.chrome.evaluate<{ ok: boolean }>(`desktop.library.copies.mode(${js(id)}, ${js(mode)})`);
    assert.equal(reply.ok, true, js(reply));
  };
  /** The daemon's sites (`GET sites`), as the switcher reads them. */
  const sitesView = () => library(state, 'sites') as unknown as Promise<SitesView>;
  /** The switcher's button: the default site it names (`''`: none), and `site` or `local`. */
  const button = () => app.chrome.evaluate<{ site: string; place: string; text: string }>(`(() => { const b = ${by('server-button')}; return { site: b.dataset.site, place: b.dataset.place, text: b.textContent }; })()`);
  /** A site's row in the switcher's panel. */
  const switcherRow = (site: string) => `document.querySelector('[data-testid=server-row][data-site=${js(site)}]')`;
  /** The switcher's rows, by site, in order. */
  const switcherRows = () => app.chrome.evaluate<string[]>(`[...document.querySelectorAll('[data-testid=server-row]')].map((r) => r.dataset.site)`);
  /** A site's row in Settings → Sharing. */
  const siteRow = (site: string) => `document.querySelector('.oa-set-site[data-site=${js(site)}]')`;
  const openPanel = async () => {
    // The switcher is in the home page's heading.
    await app.chrome.evaluate<boolean>("desktop.select('home')");
    if (!(await has('server-panel'))) await click('server-button');
    assert.ok(await app.chrome.waitFor(`!!${by('server-panel')}`, 5000), 'the switcher did not open');
  };

  before(async () => {
    profile = makeProfile('oa-desktop-servers-');
    port = await freePort();
    alpha = await startHost(profile, 'alpha');
    beta = await startHost(profile, 'beta');
    app = await launchApp(profile, port);
    await app.line(/\[desktop\] ready /);
    await app.connect();
    state = daemonState(profile);
    assert.ok(state?.url, 'no daemon');
    assert.ok(
      await app.chrome.waitFor(`!!document.querySelector('[data-testid=server-button]') && desktop.servers.get(false).then((v) => v.read)`, 20_000),
      'the switcher did not come up',
    );
  });

  after(async () => {
    try {
      agent?.close(); // the kit's close() returns nothing
    } catch {}
    await app?.quit({ force: true }).catch(() => {});
    await stopDaemon(profile);
    await alpha?.stop();
    await beta?.stop();
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it("the switcher lists the sites; its Add a site… adds one: its address, what it offers, a name, the default, the code and the wait", T, async () => {
    const empty = await view();
    assert.equal(empty.remotes.length, 0);
    assert.equal(present(status().cloud).publish, 'manual');
    const before = await sitesView();
    // The button names the default site, or none.
    assert.ok(
      await app.chrome.waitFor(`${by('server-button')}.dataset.site === ${js(before.defaultSite ?? '')}`, 10_000),
      `the button does not name the default (${before.defaultSite}): ${js(await button())}`,
    );
    assert.equal((await button()).place, before.defaultSite ? 'site' : 'local');

    await openPanel();
    // Every site that is on, in the daemon's order, this network first: it has no Open, and it is checked when there is no default.
    const on = before.sites.filter((site) => site.enabled).map((site) => site.id);
    assert.ok(await app.chrome.waitFor(`document.querySelectorAll('[data-testid=server-row]').length === ${on.length}`, 10_000), 'the sites are not listed');
    assert.deepEqual(await switcherRows(), on);
    assert.equal(on[0], 'local');
    assert.equal(await app.chrome.evaluate<boolean>(`!!${switcherRow('local')}.querySelector('[data-testid=site-open]')`), false);
    assert.equal(await app.chrome.evaluate<string>(`${switcherRow('local')}.dataset.default`), String(before.defaultSite === null));
    // No automatic publishing switch in the switcher: that is Settings → Sharing's.
    assert.equal(await has('auto-publish'), false);

    await click('site-add-open');
    assert.ok(await app.chrome.waitFor(`!${by('server-panel')} && !!${by('site-add-dialog')}`, 5000), 'the add dialog did not open');
    await fill('site-address', alpha.origin);
    await click('site-probe');
    assert.ok(await app.chrome.waitFor(`!!${by('site-add-review')}`, 15_000), 'what the site offers was not shown');
    assert.match(await app.chrome.evaluate<string>(`${by('site-add-offers')}.textContent`), /Collaboration/);
    assert.equal(await app.chrome.evaluate<string>(`${by('site-add-review')}.dataset.case`), 'new');
    // "Make this the default site": checked when there is no default; checked here either way.
    assert.equal(await app.chrome.evaluate<boolean>(`${by('site-add-default')}.checked`), before.defaultSite === null);
    if (!(await app.chrome.evaluate<boolean>(`${by('site-add-default')}.checked`))) await click('site-add-default');
    await fill('site-name', 'alpha');
    await click('site-add-submit');
    const code = await app.chrome.waitFor<string>(`${by('site-add-dialog')}?.querySelector('[data-testid=site-signin-code]')?.textContent.trim()`, 15_000);
    assert.ok(code, 'no code shown');
    await alpha.approve(code);
    assert.ok(await app.chrome.waitFor(`!${by('site-add-dialog')}`, 30_000), 'the sign-in did not finish');

    assert.ok(await until(async () => (await sitesView()).defaultSite === 'alpha', 10_000), 'alpha is not the default site');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.site === 'alpha'`, 10_000), js(await button()));
    const after = await until(async () => {
      const got = await view();
      return got.remotes.length === 1 ? got : null;
    }, 15_000);
    assert.deepEqual(
      [present(after).remotes[0].name, present(after).remotes[0].host, present(after).remotes[0].signedIn, present(after).remotes[0].reachable],
      ['alpha', alpha.origin, true, true],
    );
    const cli1 = status();
    assert.deepEqual([present(cli1.cloud).default, present(cli1.cloud).publish], ['alpha', 'manual'], 'the default is alpha, automatic publishing as it was');

    // In the panel: alpha, checked, with its badge and Open.
    await openPanel();
    assert.ok(await app.chrome.waitFor(`${switcherRow('alpha')}?.dataset.default === 'true'`, 10_000), 'alpha is not checked');
    assert.equal(await app.chrome.evaluate<string>(`${switcherRow('alpha')}.querySelector('.site-badge').dataset.offers`), 'live');
    assert.equal(await app.chrome.evaluate<boolean>(`!!${switcherRow('alpha')}.querySelector('[data-testid=site-open]')`), true);
    // Manage sites… is Settings → Sharing, where alpha is listed too.
    await click('server-manage');
    assert.ok(await app.chrome.waitFor(`!${by('server-panel')} && ${by('settings-view')}?.dataset.section === 'sharing'`, 10_000), 'Settings → Sharing did not open');
    assert.ok(await app.chrome.waitFor(`!!${siteRow('alpha')}`, 15_000), 'alpha is not listed in Settings → Sharing');
    await click('tab-artifacts');
    assert.ok(await app.chrome.waitFor(`!${by('settings-view')}`, 5000), 'Settings did not close');
  });

  it('Settings, Artifacts: the default site is named, and its button opens Settings → Sharing', T, async () => {
    await app.chrome.evaluate<boolean>("desktop.select('home')");
    await closePanel();
    await click('nav-settings');
    assert.ok(await app.chrome.waitFor(`${by('settings-view')}?.dataset.section === 'general'`, 10_000), 'Settings did not open at General');
    await app.chrome.clickOn(`document.querySelector('.oa-set-nav-item[data-section=artifacts]')`);
    assert.ok(await app.chrome.waitFor(`!!${by('server-line')}`, 10_000), 'no default server row in Settings → Artifacts');
    const line = await app.chrome.evaluate<string>(`${by('server-line')}.textContent`);
    const alphaName = present((await sitesView()).sites.find((site) => site.id === 'alpha')).name;
    assert.ok(line.includes(alphaName) && line.includes(new URL(alpha.origin).host), line);
    await click('settings-servers');
    assert.ok(await app.chrome.waitFor(`${by('settings-view')}?.dataset.section === 'sharing'`, 5000), 'Settings → Sharing did not open from Artifacts');
    assert.equal(await has('server-panel'), false);
    // The Artifacts tab leaves the settings view for the library.
    await click('tab-artifacts');
    assert.ok(await app.chrome.waitFor(`!${by('settings-view')}`, 5000), 'Settings did not close');
  });

  it('choosing a site in the switcher sets only the default; automatic publishing stays off and new artifacts stay here', T, async () => {
    await addDirect(beta);
    await openPanel();
    assert.ok(await app.chrome.waitFor(`!!${switcherRow('beta')}`, 10_000), 'the second site is not listed');
    assert.equal(await app.chrome.evaluate<string>(`${switcherRow('beta')}.dataset.pick`), 'default');
    await app.chrome.clickOn(`${switcherRow('beta')}.querySelector('[data-testid=site-pick]')`);
    assert.ok(await until(async () => (await sitesView()).defaultSite === 'beta', 10_000), 'beta is not the default');
    assert.ok(await until(async () => present(status().cloud).default === 'beta', 10_000), 'beta is not the default of the command line');
    assert.equal(present(status().cloud).publish, 'manual', 'automatic publishing was not changed');
    assert.ok(await app.chrome.waitFor(`${switcherRow('beta')}?.dataset.default === 'true' && ${by('server-button')}.dataset.site === 'beta'`, 10_000), js(await button()));

    // Only on this computer: no default site.
    await app.chrome.clickOn(`${switcherRow('local')}.querySelector('[data-testid=site-pick]')`);
    assert.ok(await until(async () => (await sitesView()).defaultSite === null, 10_000), 'the default was not cleared');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.place === 'local'`, 10_000), js(await button()));
    // And beta again.
    await app.chrome.clickOn(`${switcherRow('beta')}.querySelector('[data-testid=site-pick]')`);
    assert.ok(await until(async () => (await sitesView()).defaultSite === 'beta', 10_000), 'beta is not the default again');
    await closePanel();
    assert.equal(present(status().cloud).publish, 'manual');

    const made = await app.command('new:docs');
    const id = replyValue(made).id;
    await sleep(2500);
    assert.equal((await record(id)).remote ?? null, null, 'a new artifact was published with automatic publishing off');
    assert.equal((await tab(id))?.kind, 'local');
    assert.equal(present(await tabInfo(id)).partition, LOCAL_PARTITION);
  });

  it("automatic publishing on: the app's new artifacts and an agent's go up to the default site, their tabs stay here until one is worked on live; off, nothing goes up", T, async () => {
    await cloudSettings({ default: 'alpha' });
    assert.ok(await until(async () => present(status().cloud).default === 'alpha', 10_000));
    await cloudSettings({ publish: 'auto' });
    assert.ok(await until(async () => present(status().cloud).publish === 'auto', 10_000), 'automatic publishing is not on');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.site === 'alpha'`, 10_000), js(await button()));

    // The app's new artifact: published to alpha, and worked on here, in a local copy.
    const made = await app.command('new:docs');
    published = replyValue(made).id;
    assert.ok(await until(async () => (await record(published)).remote?.name === 'alpha', 30_000), 'the new doc was not published');
    assert.equal((await record(published)).remote?.mode, 'local');
    assert.equal((await tab(published))?.kind, 'local', 'the tab of a local copy left this computer');
    // Worked on live: its tab goes to alpha's page (a view of the servers' partition).
    await workOn(published, 'live');
    assert.ok(await until(async () => (await tab(published))?.kind === 'server', 30_000), `the tab is not on the site: ${js(await tab(published))}`);
    const info = await until(async () => {
      const got = await tabInfo(published);
      return got?.url ? got : null;
    }, 15_000);
    assert.equal(new URL(present(info).url).origin, alpha.origin);
    assert.equal(present(info).partition, SERVER_PARTITION);
    assert.equal(present(info).preload, null);
    assert.deepEqual(present(info).preloads, []);
    assert.equal(present(info).sandbox, true);
    assert.equal(present(info).ticket, null, 'a site page gets no view ticket');
    assert.equal(present(await tab(published)).saved, null, "no saved state from the site's Shell");

    // Sign in on the site in that view (its own page and form), to see the artifact's page there.
    const page = await pageOf((url: string) => url.startsWith(`${alpha.origin}/`));
    await page.waitFor("!!document.querySelector('#key')", 15_000);
    await page.evaluate<boolean>(`(() => { const k = document.querySelector('#key'); k.value = ${js(alpha.key)}; k.form.submit(); return true; })()`);
    assert.ok(
      await until(async () => !/\/auth\//.test(present(await tabInfo(published)).url), 20_000),
      `still signing in: ${present(await tabInfo(published)).url}`,
    );
    // The site's page cannot reach the app: no preload bridge, no daemon token anywhere it can read.
    assert.equal(
      await page.evaluate<'string' | 'number' | 'bigint' | 'boolean' | 'symbol' | 'undefined' | 'object' | 'function'>('typeof window.desktop'),
      'undefined',
    );
    const html = await page.evaluate<string>('document.documentElement.outerHTML + location.href + document.cookie');
    assert.equal(html.includes(present(state).token), false, "the daemon token reached the site's page");
    // Cookies of its own: the site's session is in the servers' partition, not in a local view's.
    const serverCookies = (await page.send('Network.getCookies', { urls: [alpha.origin] })).cookies.map((c) => c.name);
    assert.ok(serverCookies.includes('oa_session'), js(serverCookies));
    const local = (await app.state()).tabs.find((t) => t.kind === 'local');
    assert.ok(local, 'a local tab');
    const localPage = await pageOf((url: string) => url.startsWith(present(state).url) && url.includes(`/a/${local.id}`));
    const localCookies = (await localPage.send('Network.getCookies', { urls: [alpha.origin] })).cookies;
    assert.deepEqual(localCookies, [], "the site's session reached the local partition");
    assert.equal(present(await tabInfo(local.id)).partition, LOCAL_PARTITION);

    // On a local copy again its tab comes back here; live once more, it is on the site (as the tests below need it).
    // From another place, the tab in front stays under the person's eyes until another one is in front.
    await workOn(published, 'local');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal((await tab(published))?.kind, 'server', 'the tab changed while the person was looking at it');
    await app.chrome.evaluate("desktop.select('home')");
    assert.ok(await until(async () => (await tab(published))?.kind === 'local', 30_000), `the tab stayed on the site: ${js(await tab(published))}`);
    assert.ok(await until(async () => (await tab(published))?.status === 'ready', 30_000), 'the local copy did not load');
    assert.equal(present(await tabInfo(published)).partition, LOCAL_PARTITION);
    await workOn(published, 'live');
    assert.ok(await until(async () => (await tab(published))?.kind === 'server', 30_000), `the tab did not go back: ${js(await tab(published))}`);
    // Its tab says so. The tab's menu makes it a local copy again, in the tab, on the daemon's page for that.
    assert.ok(await app.chrome.waitFor(`!!document.querySelector('[data-tab=${js(published)}] [data-testid=tab-live]')`, 10_000), 'the tab does not say that it is live');
    assert.equal(await app.chrome.evaluate(`desktop.workLocal(${js(published)})`), true);
    assert.ok(await until(async () => (await record(published)).remote?.mode === 'local', 30_000), 'it is still live');
    assert.ok(await until(async () => { const now = await tab(published); return now?.kind === 'local' && now.status === 'ready'; }, 30_000), `the tab does not show the local copy: ${js(await tab(published))}`);
    assert.doesNotMatch(present(await tabInfo(published)).url, /open_artifacts_work/);
    assert.equal(await app.chrome.evaluate(`!!document.querySelector('[data-tab=${js(published)}] [data-testid=tab-live]')`), false);
    // Made live from elsewhere while its page here is still saving: it goes to the site once that is done.
    // (Its Shell says first that all is saved, on a slow computer some time after the page is ready: not over the test's word.)
    assert.ok(await until(async () => (await tab(published))?.saved === 'saved', 30_000), `the page did not say that it is saved: ${js(await tab(published))}`);
    const setSaved = (state: 'saving' | 'saved') => app.chrome.evaluate(`desktop.test.saved(${js(published)}, ${js({ state, leaveLosesWork: false })})`);
    await setSaved('saving');
    await library(state, REPLICA_ROUTES.mode, { id: published, mode: 'live' });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal((await tab(published))?.kind, 'local', 'the tab left a page that was still saving');
    await setSaved('saved');
    assert.ok(await until(async () => (await tab(published))?.kind === 'server', 30_000), `the tab did not go back: ${js(await tab(published))}`);

    // An agent's new artifact (an agent app that shows no pages, through the kit): published to alpha too.
    agent = await createHarness({ harness: 'claude-code', home: profile.oaHome, autoStart: false, reconnect: { minMs: 200, maxMs: 1000 }, log: () => {} });
    await agent.ready();
    await agent.attach({ session: 'servers-agent', workspace: profile.artifacts });
    const board = await agent.call(
      'Artifact',
      { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Agent board' },
      { session: 'servers-agent', workspace: profile.artifacts },
    );
    const boardId = String(board.url).replace('open-artifacts://artifact/', '');
    assert.ok(boardId.startsWith('art_'), js(board));
    assert.ok(await until(async () => (await record(boardId)).remote?.name === 'alpha', 30_000), "the agent's artifact was not published");

    // Off again: new ones stay here.
    await cloudSettings({ publish: 'manual' });
    assert.ok(await until(async () => present(status().cloud).publish === 'manual', 10_000));
    const local2 = replyValue(await app.command('new:docs')).id;
    const board2 = await agent.call(
      'Artifact',
      { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Agent board 2' },
      { session: 'servers-agent', workspace: profile.artifacts },
    );
    await sleep(2500);
    assert.equal((await record(local2)).remote ?? null, null);
    assert.equal((await record(String(board2.url).replace('open-artifacts://artifact/', ''))).remote ?? null, null);
    assert.equal((await tab(local2))?.kind, 'local');
  });

  it('changes made on the command line show in the app (the default, automatic publishing)', T, async () => {
    cli('remote', 'default', 'beta');
    const t0 = Date.now();
    assert.ok(await until(async () => present(status().cloud).default === 'beta', 10_000));
    // No event of the daemon's for these: the app reads the sites every few seconds.
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.site === 'beta'`, 15_000), 'the button did not follow the default');
    await openPanel();
    assert.ok(await app.chrome.waitFor(`${switcherRow('beta')}?.dataset.default === 'true'`, 10_000), 'the switcher did not follow the default');
    await closePanel();
    cli('remote', 'auto', 'on');
    assert.ok(await until(async () => (await sitesView()).autoShare === 'auto', 10_000));
    // Automatic sharing does not change what the button names: the default site.
    assert.equal((await button()).site, 'beta');
    cli('remote', 'auto', 'off');
    cli('remote', 'default', 'alpha');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.site === 'alpha'`, 15_000), 'the button did not follow');
    assert.ok(await until(async () => present(status().cloud).default === 'alpha', 10_000));
    assert.ok(Date.now() - t0 < 40_000);
  });

  it("a local tab's frame that the daemon redirects to the site is stopped at the redirect", T, async () => {
    // The daemon answers the Shell address of a published artifact with a 302 to its site: allowed where it starts
    // (the daemon's origin), not where it ends. A frame of a local view stops there; only a whole tab follows it.
    const remote = present((await record(published)).remote) as { url: string };
    const id = replyValue(await app.command('new:docs')).id;
    assert.ok(await until(async () => (await tab(id))?.status === 'ready', 30_000), `the new doc did not load: ${js(await tab(id))}`);
    assert.equal((await tab(id))?.kind, 'local');
    const page = await pageOf((url: string) => url.startsWith(present(state).url) && url.includes(`/a/${id}`));
    await page.evaluate<boolean>(
      `(() => { const f = document.createElement('iframe'); f.id = 'hop'; f.src = '/a/${published}'; document.body.append(f); return true; })()`,
    );
    assert.ok(
      await until(() => app.lines.some((line) => line.includes(`[desktop] blocked frame navigation to ${remote.url}`)), 10_000),
      app.lines.filter((line) => line.includes('frame')).join('\n'),
    );
    const site = new URL(remote.url).origin;
    const frames = await page.frames();
    assert.equal(
      frames.some((frame) => frame.url.startsWith(site)),
      false,
      js(frames.map((frame) => frame.url)),
    );
    assert.equal((await tab(id))?.kind, 'local', 'the tab stayed here');
    assert.equal((await tab(published))?.kind, 'server');
    await app.chrome.evaluate(`desktop.close(${js(id)})`);
  });

  it("a site that stops: the published artifact's tab shows the working copy here, and it can be edited", T, async () => {
    assert.equal((await tab(published))?.kind, 'server');
    await alpha.stop();
    assert.ok(await until(async () => (await tab(published))?.kind === 'local', 30_000), `the tab stayed on the site: ${js(await tab(published))}`);
    assert.ok(await until(async () => (await tab(published))?.status === 'ready', 30_000), 'the working copy did not load');
    const info = await tabInfo(published);
    assert.equal(present(info).partition, LOCAL_PARTITION);
    assert.equal(new URL(present(info).url).origin, new URL(present(state).url).origin);
    const page = await pageOf((url: string) => url.startsWith(present(state).url) && url.includes(`/a/${published}`));
    assert.ok(await page.waitInFrame(inDocs, TYPES.docs.drawn, 30_000), 'the doc editor did not draw');
    await TYPES.docs.edit(page, inDocs);
    const root = (await record(published)).root;
    assert.ok(await until(() => TYPES.docs.onDisk(root), 20_000), 'the edit did not reach the folder');
  });

  it("Open site: a live site's page opens in a tab of the servers' partition and closes without asking; the page names a site, never an address", T, async () => {
    // Refused: this network (no page of its own), an id the daemon's list does not have, an address.
    for (const id of ['local', 'nobody', beta.origin]) {
      const refused = await openSite(id);
      assert.equal(refused.ok, false, `${id}: ${js(refused)}`);
    }
    // The switcher's acts of the older remotes list are gone from the main process.
    for (const act of ['add', 'default', 'publish', 'answer-ask', 'remove', 'home', 'approve-page', 'cancel', 'dismiss']) {
      const gone = await app.chrome.evaluate<{ ok: boolean }>(`desktop.servers.do(${js(act)}, { name: 'beta', host: ${js(beta.origin)}, on: true })`);
      assert.equal(gone.ok, false, act);
    }
    const opened = await openSite('beta');
    assert.equal(opened.ok, true, js(opened));
    assert.ok(await until(async () => (await tab('site:beta'))?.kind === 'site', 10_000));
    const info = await until(async () => {
      const got = await tabInfo('site:beta');
      return got?.url ? got : null;
    }, 15_000);
    assert.equal(new URL(present(info).url).origin, beta.origin);
    assert.equal(present(info).partition, SERVER_PARTITION);
    assert.equal(present(info).preload, null);
    const page = await pageOf((url: string) => url.startsWith(`${beta.origin}/`));
    assert.equal(
      await page.evaluate<'string' | 'number' | 'bigint' | 'boolean' | 'symbol' | 'undefined' | 'object' | 'function'>('typeof window.desktop'),
      'undefined',
    );
    assert.equal(await app.chrome.evaluate<boolean>("desktop.close('site:beta')"), true);
    assert.equal((await app.state()).ask, null, 'nothing asked');
    assert.equal(await tab('site:beta'), undefined);
  });

  it('removing a site in Settings → Sharing asks first', T, async () => {
    await closePanel();
    await app.chrome.evaluate<boolean>("desktop.select('home')");
    await openPanel();
    await click('server-manage');
    assert.ok(await app.chrome.waitFor(`${by('settings-view')}?.dataset.section === 'sharing' && !!${siteRow('beta')}`, 15_000), 'beta is not listed in Settings → Sharing');
    const remove = async () => {
      await app.chrome.clickOn(`${siteRow('beta')}.querySelector('[data-site-menu]')`);
      await app.chrome.clickOn(`document.querySelector('[role=menu] [data-site-action=remove]')`);
      assert.ok(await app.chrome.waitFor(`!!${by('site-remove-dialog')}`, 5000), 'removing did not ask');
    };
    await remove();
    await app.chrome.clickOn(`[...${by('site-remove-dialog')}.querySelectorAll('button')].find((b) => !b.dataset.testid)`);
    assert.ok(await app.chrome.waitFor(`!${by('site-remove-dialog')}`, 5000));
    assert.ok(
      status().remotes.some((r) => r.name === 'beta'),
      'removed without the yes',
    );
    await remove();
    await click('site-remove-confirm');
    assert.ok(await until(async () => !status().remotes.some((r) => r.name === 'beta'), 10_000), 'beta was not removed');
    assert.ok(await app.chrome.waitFor(`!${siteRow('beta')}`, 10_000));
    await openPanel();
    assert.ok(await app.chrome.waitFor(`!${switcherRow('beta')}`, 10_000), 'the switcher still lists beta');
    await closePanel();
    const servers = await app.chrome.evaluate<{ view: import('../src/servers').ServersView; servers: string[] }>('desktop.test.servers()');
    assert.ok(servers.servers.includes(alpha.origin), js(servers.servers));
    assert.equal(servers.servers.includes(beta.origin), false, 'the removed site is still let in');
    assert.equal((await openSite('beta')).ok, false, 'a removed site opened');
  });
});
