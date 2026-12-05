import type { Harness } from '@openartifactsai/harness-kit';
import { createHarness } from '@openartifactsai/harness-kit';
import type { DaemonState } from '@openartifactsai/protocol';
import type { TabInfo } from '../src/contracts.ts';
import type { ServersView } from '../src/servers.ts';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present, replyValue } from './lib/assertions.ts';
import type { FrameMatch } from './lib/cdp.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The servers switcher and Settings → Sharing, against two real Open Artifacts sites (`packages/host`) on loopback
 * ports of this computer: the switcher's "Manage sites…" opening Settings → Sharing, adding a site there (its address,
 * what it offers, a name, then the site's code and the approval), choosing the default (only the default: automatic
 * publishing as it was, new artifacts stay here), automatic publishing (the app's new artifacts and an agent's go up to
 * the site and open there; off, they stay here), changes made on the command line showing in the app, a site that
 * stops (the tab shows the working copy, which can be edited), the sites' pages in a partition of their own (no
 * preload, no daemon token, cookies of their own), a server's home page in a tab from the switcher, and removing a site
 * in Settings → Sharing (asked first).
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

describe('the servers switcher, with two sites on this computer', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let alpha: Awaited<ReturnType<typeof startHost>>;
  let beta: Awaited<ReturnType<typeof startHost>>;
  let state: DaemonState | null;
  let agent: Harness;
  /** The doc made with automatic publishing on: its tab shows it on alpha. */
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
    const started = await library(state, 'remotes.add', { name: host.name, host: host.origin, browse: false });
    assert.ok(started.user_code, js(started));
    await host.approve(started.user_code);
    const done = await library(state, 'remotes.add.wait', { name: host.name, ms: 20_000 });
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
  /** A main-process action of the switcher's (`desktop.servers.do`), as the bridge gives it to this page. */
  const serversDo = (act: string, arg?: unknown) => app.chrome.evaluate(`desktop.servers.do(${js(act)}, ${js(arg ?? null)}).then((r) => { if (r && r.ok === false) throw new Error(JSON.stringify(r)); return true; })`);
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

  it("the switcher's Manage sites opens Settings → Sharing, where a site is added: its address, what it offers, a name, the code and the wait", T, async () => {
    const empty = await view();
    assert.deepEqual([empty.remotes.length, empty.publish], [0, 'manual']);
    assert.equal(await app.chrome.evaluate<string | undefined>(`${by('server-button')}.dataset.place`), 'local');

    await openPanel();
    // The panel only lists the servers and opens their home pages: managing them is Settings → Sharing.
    for (const gone of ['server-add-open', 'auto-publish', 'server-local']) assert.equal(await has(gone), false, gone);
    await click('server-manage');
    assert.ok(await app.chrome.waitFor(`!${by('server-panel')} && ${by('settings-view')}?.dataset.section === 'sharing'`, 10_000), 'Settings → Sharing did not open');
    assert.ok(await app.chrome.waitFor(`!!${siteRow('official')}`, 15_000), 'the sites are not listed');

    await click('site-add');
    await fill('site-address', alpha.origin);
    await click('site-probe');
    assert.ok(await app.chrome.waitFor(`!!${by('site-add-review')}`, 15_000), 'what the site offers was not shown');
    assert.match(await app.chrome.evaluate<string>(`${by('site-add-offers')}.textContent`), /Collaboration/);
    await fill('site-name', 'alpha');
    await click('site-add-submit');
    const code = await app.chrome.waitFor<string>(`${by('site-add-dialog')}?.querySelector('[data-testid=site-signin-code]')?.textContent.trim()`, 15_000);
    assert.ok(code, 'no code shown');
    await alpha.approve(code);
    assert.ok(await app.chrome.waitFor(`!${by('site-add-dialog')}`, 30_000), 'the sign-in did not finish');
    assert.ok(await app.chrome.waitFor(`!!${siteRow('alpha')}`, 10_000), 'alpha is not listed');

    const after = await until(async () => {
      const got = await view();
      return got.remotes.length === 1 ? got : null;
    }, 15_000);
    assert.deepEqual(
      [present(after).remotes[0].name, present(after).remotes[0].host, present(after).remotes[0].isDefault, present(after).remotes[0].signedIn, present(after).remotes[0].reachable],
      ['alpha', alpha.origin, true, true, true],
    );
    const cli1 = status();
    assert.deepEqual([present(cli1.cloud).default, present(cli1.cloud).publish], ['alpha', 'manual'], 'the default is alpha, automatic publishing as it was');
    await click('tab-artifacts');
    assert.ok(await app.chrome.waitFor(`!${by('settings-view')}`, 5000), 'Settings did not close');
  });

  it('Settings, Artifacts: the default server is named, and its button opens Settings → Sharing', T, async () => {
    await app.chrome.evaluate<boolean>("desktop.select('home')");
    await closePanel();
    await click('nav-settings');
    assert.ok(await app.chrome.waitFor(`${by('settings-view')}?.dataset.section === 'general'`, 10_000), 'Settings did not open at General');
    await app.chrome.clickOn(`document.querySelector('.oa-set-nav-item[data-section=artifacts]')`);
    assert.ok(await app.chrome.waitFor(`!!${by('server-line')}`, 10_000), 'no default server row in Settings → Artifacts');
    const line = await app.chrome.evaluate<string>(`${by('server-line')}.textContent`);
    assert.ok(line.includes('alpha') && line.includes(alpha.origin), line);
    await click('settings-servers');
    assert.ok(await app.chrome.waitFor(`${by('settings-view')}?.dataset.section === 'sharing'`, 5000), 'Settings → Sharing did not open from Artifacts');
    assert.equal(await has('server-panel'), false);
    // The Artifacts tab leaves the settings view for the library.
    await click('tab-artifacts');
    assert.ok(await app.chrome.waitFor(`!${by('settings-view')}`, 5000), 'Settings did not close');
  });

  it('choosing a server sets only the default; automatic publishing stays off and new artifacts stay here', T, async () => {
    await addDirect(beta);
    await openPanel();
    assert.ok(await app.chrome.waitFor(`document.querySelectorAll('[data-testid=server-row]').length === 2`, 10_000), 'the second server is not listed');
    await closePanel();
    await serversDo('default', { name: 'beta' });
    assert.ok(await until(async () => present(status().cloud).default === 'beta', 10_000), 'beta is not the default');
    assert.equal(present(status().cloud).publish, 'manual', 'automatic publishing was not changed');
    assert.equal(await app.chrome.evaluate<string | undefined>(`${by('server-button')}.dataset.place`), 'local');

    const made = await app.command('new:docs');
    const id = replyValue(made).id;
    await sleep(2500);
    assert.equal((await record(id)).remote ?? null, null, 'a new artifact was published with automatic publishing off');
    assert.equal((await tab(id))?.kind, 'local');
    assert.equal(present(await tabInfo(id)).partition, LOCAL_PARTITION);
  });

  it("automatic publishing on: the app's new artifacts and an agent's go up to the default site and open there; off, they stay here", T, async () => {
    await serversDo('default', { name: 'alpha' });
    assert.ok(await until(async () => present(status().cloud).default === 'alpha', 10_000));
    await serversDo('publish', { on: true });
    assert.ok(await until(async () => present(status().cloud).publish === 'auto', 10_000), 'automatic publishing is not on');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.place === 'server' && ${by('server-button')}.textContent.includes('alpha')`, 5000));

    // The app's new artifact: published to alpha, its tab on alpha's page (a view of the servers' partition).
    const made = await app.command('new:docs');
    published = replyValue(made).id;
    assert.ok(await until(async () => (await record(published)).remote?.name === 'alpha', 30_000), 'the new doc was not published');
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
    await serversDo('publish', { on: false });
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
    assert.ok(await until(async () => (await view()).defaultName === 'beta', 10_000));
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.place === 'local'`, 10_000));
    await openPanel();
    assert.ok(
      await app.chrome.waitFor(`document.querySelector('[data-testid=server-row][data-name=beta]')?.dataset.default === 'true'`, 10_000),
      'the switcher did not follow the default',
    );
    await closePanel();
    cli('remote', 'auto', 'on');
    // No event of the daemon's for these: the app reads the list every few seconds.
    assert.ok(
      await app.chrome.waitFor(`${by('server-button')}.dataset.place === 'server' && ${by('server-button')}.textContent.includes('beta')`, 10_000),
      'the button did not follow',
    );
    cli('remote', 'auto', 'off');
    cli('remote', 'default', 'alpha');
    assert.ok(await app.chrome.waitFor(`${by('server-button')}.dataset.place === 'local'`, 10_000));
    assert.ok(await until(async () => (await view()).defaultName === 'alpha', 10_000));
    assert.ok(Date.now() - t0 < 30_000);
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

  it("a server's home page opens in a tab of the servers' partition; it closes without asking", T, async () => {
    await openPanel();
    await app.chrome.clickOn(`document.querySelector('[data-testid=server-row][data-name=beta] [data-testid=server-home]')`);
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
    assert.ok(await app.chrome.waitFor(`!document.querySelector('[data-testid=server-row][data-name=beta]')`, 10_000), 'the switcher still lists beta');
    await closePanel();
    const servers = await app.chrome.evaluate<{ view: import('../src/servers').ServersView; servers: string[] }>('desktop.test.servers()');
    assert.deepEqual(servers.servers, [alpha.origin], 'only the remaining site is let in');
  });
});
