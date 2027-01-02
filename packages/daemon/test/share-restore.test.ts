/**
 * A snapshot the share service took down and then restored, against an in-process daemon, in-process CLI, and the fake
 * share service (`e2e/lib/fake-share-server.mjs`):
 *
 *  (a) Taken down: `share <id> --status` says so with the reason; the Share panel's view (`shares`) has no snapshot on
 *      the site's card and says how it ended.
 *  (b) Restored with its files: `share <id> --status` takes it back at its old link, on the same revision; `--update`
 *      sends a new revision of the same share.
 *  (c) Taken down and restored with its files again, then shared again straight away (`share <id> --yes`): same link,
 *      new revision, still one share.
 *  (d) `share <id> --refresh --site <site>` finds a restore with its files too.
 *  (e) Restored without its files: `--status` says to share it again, and sharing again makes the same link live.
 *  (f) Taken back, then taken down and restored without its files unasked: `--status` says so, and sharing again sends
 *      its files to that share, leaving no second share.
 *  (g)-(i) An artifact of a shared library folder taken down, restored with its files, and re-sent.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import type { DaemonState } from '@openartifactsai/protocol';
import { runCli, type CliRunResult } from '../src/bin/cli-main.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const idOf = (url: string): string => url.slice('open-artifacts://artifact/'.length);
const PAGE_HTML = '<!doctype html><title>Field notes</title><h1>Field notes</h1><p>What we saw this week.</p>\n';
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Rig {
  fake: FakeShareServer;
  daemon: Daemon;
  state: DaemonState;
  host: Harness;
  home: string;
  workspace: string;
  env: Record<string, string | undefined>;
  prevEnv: Record<string, string | undefined>;
  makePage: (title: string, html: string) => Promise<{ url: string; root: string; id: string }>;
  cli: (args: string[]) => Promise<CliRunResult>;
  ok: (args: string[]) => Promise<CliRunResult>;
}

async function startRig(name: string, options: { fake?: Record<string, unknown>; official?: boolean } = {}): Promise<Rig> {
  const fake = await startFakeShareServer({ autoApprove: true, ...(options.fake ?? {}) });
  const root = tempDir(`open-artifacts-${name}-`);
  const home = path.join(root, 'oa-home');
  const workspace = path.join(root, 'work');
  const shellDir = path.join(root, 'shell');
  for (const dir of [workspace, home, shellDir]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(options.official ? {} : { share: { endpoint: fake.origin } }, null, 2));

  const env: Record<string, string | undefined> = {
    OPEN_ARTIFACTS_HOME: home,
    OPEN_ARTIFACTS_USER_TYPES: path.join(root, 'types'),
    OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(root, 'installed-types'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_IDLE_MS: '0',
    OPEN_ARTIFACTS_OFFICIAL_SITE: undefined,
    OPEN_ARTIFACTS_OFFICIAL_SITE_URL: options.official ? fake.origin : 'http://127.0.0.1:9',
    OPEN_ARTIFACTS_DEFAULT_SITE: undefined,
  };
  const prevEnv: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    prevEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  const daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
  const state = (await readDaemon(home))!;
  const host = await createHarness({ harness: `${name}-e2e`, agentName: 'Maker', home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
  await host.ready();
  const caller = { session: 'maker-1', workspace };
  await host.attach({ ...caller, title: 'Maker chat', status: 'idle' });
  const call = async (args: Record<string, unknown>) => {
    const result = (await host.call('Artifact', args, caller)) as Record<string, any>;
    assert.equal(result.error, undefined, `${String(args.action)}: ${JSON.stringify(result.error)}`);
    return result;
  };
  const makePage = async (title: string, html: string) => {
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' });
    await call({ action: 'publish', url: made.url, files: { 'index.html': html } });
    return { url: String(made.url), root: String(made.root), id: idOf(String(made.url)) };
  };
  const cli = (args: string[]) => runCli(args, { env, cwd: workspace });
  const ok = async (args: string[]) => {
    const run = await cli(args);
    assert.equal(run.code, 0, `${args.join(' ')}: ${run.stderr}${run.stdout}`);
    return run;
  };

  return { fake, daemon, state, host, home, workspace, env, prevEnv, makePage, cli, ok };
}

async function stopRig(rig: Rig | undefined): Promise<void> {
  if (!rig) return;
  rig.host.close();
  rig.daemon.close();
  await rig.daemon.drained();
  await rig.fake.close();
  for (const [k, v] of Object.entries(rig.prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe('a snapshot the share service took down and restored', () => {
  let rig: Rig;
  let page: { url: string; root: string; id: string };
  let site: string;
  let shareRef: { id: string; url: string; content: string };

  before(async () => {
    rig = await startRig('share-restore');
    page = await rig.makePage('Field notes', PAGE_HTML);
  });

  after(() => stopRig(rig));

  const ok = (args: string[]) => rig.ok(args);
  const panel = async (): Promise<Record<string, any>> => {
    const response = await fetch(`${rig.state.url}/api/open-artifacts.shares?id=${encodeURIComponent(page.id)}`, { headers: { Authorization: `Bearer ${rig.state.token}` } });
    assert.equal(response.status, 200);
    return (await response.json()) as Record<string, any>;
  };
  const card = (view: Record<string, any>) => view.sites.find((c: { site: { id: string } }) => c.site.id === site);
  const sharesAtService = () => [...rig.fake.shares.values()].filter((s) => s.title === 'Field notes');

  it('shares the page the way a person does', async () => {
    await ok(['account', 'login']);
    await ok(['share', page.id, '--yes']);
    const [share] = sharesAtService();
    assert.equal(share?.status, 'live');
    shareRef = { id: share.id, url: `${rig.fake.meta.share_origin}/a/${share.id}`, content: share.live!.id };
    assert.equal((await fetch(shareRef.url)).status, 200);
    const sites = JSON.parse((await ok(['site', 'list', '--json'])).stdout) as { sites: Array<{ id: string; url?: string }> };
    site = sites.sites.find((s) => s.url === rig.fake.origin)!.id;
    assert.ok(site, 'the fake is a site of its own');
    assert.equal(card(await panel())?.target?.url, shareRef.url);
  });

  it('(a) taken down: --status says so with the reason, and the panel has no snapshot on the card', async () => {
    assert.ok(shareRef, 'the page is shared');
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported in a test.'));
    assert.equal((await fetch(shareRef.url)).status, 410);
    const status = await ok(['share', page.id, '--status']);
    assert.equal(status.stdout.trim(), `${page.id} is not shared to the web.\nIts link ${shareRef.url} was taken down by the share service: Reported in a test.`);
    const view = await panel();
    assert.equal(card(view)?.target ?? null, null);
    assert.equal(view.ended?.[site]?.status, 'removed');
    assert.equal(view.ended?.[site]?.url, shareRef.url);
  });

  it('(b) restored with its files: --status takes it back at its old link, and --update keeps that link', async () => {
    assert.ok(rig.fake.restore(shareRef.id, { kept: true }));
    assert.equal((await fetch(shareRef.url)).status, 200, 'its link answers again');
    const json = JSON.parse((await ok(['share', page.id, '--status', '--json'])).stdout);
    assert.equal(json.share?.id, shareRef.id);
    assert.equal(json.share?.url, shareRef.url);
    assert.equal(json.share?.content_id, shareRef.content, 'the same revision');
    assert.equal(json.ended, null);
    assert.equal(json.remote?.status, 'live');
    assert.equal(json.behind, false);
    const text = await ok(['share', page.id, '--status']);
    assert.match(text.stdout, new RegExp(`^${escape(page.id)} is shared: ${escape(shareRef.url)}$`, 'm'));
    assert.doesNotMatch(text.stdout, /taken down|not shared/);
    const view = await panel();
    assert.equal(card(view)?.target?.url, shareRef.url);
    assert.equal(view.ended, undefined);
    const log = fs.readFileSync(path.join(rig.home, 'logs', 'daemon.log'), 'utf8');
    assert.ok(log.includes(`share: ${page.id} is shared again at ${shareRef.url}: the share service restored it`), 'the daemon log says so');
    fs.writeFileSync(path.join(page.root, 'index.html'), PAGE_HTML.replace('this week', 'this month'));
    await ok(['share', page.id, '--update']);
    const [share, ...more] = sharesAtService();
    assert.equal(more.length, 0, 'no second share');
    assert.notEqual(share.live!.id, shareRef.content, 'a new revision');
    assert.equal(JSON.parse((await ok(['share', page.id, '--status', '--json'])).stdout).share?.url, shareRef.url);
    shareRef.content = share.live!.id;
  });

  it('(c) restored with its files again, then shared again straight away: the same link, a new revision of it', async () => {
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported again.'));
    assert.match((await ok(['share', page.id, '--status'])).stdout, /was taken down by the share service: Reported again\./);
    assert.ok(rig.fake.restore(shareRef.id, { kept: true }));
    const shared = await ok(['share', page.id, '--yes']);
    assert.match(shared.stdout, new RegExp(`^${escape(page.id)} is shared: ${escape(shareRef.url)}$`, 'm'));
    const [share, ...more] = sharesAtService();
    assert.equal(more.length, 0, 'no second share');
    assert.equal(share.id, shareRef.id);
    assert.equal(share.status, 'live');
    assert.notEqual(share.live!.id, shareRef.content, 'a new revision');
    assert.equal(card(await panel())?.target?.url, shareRef.url);
    shareRef.content = share.live!.id;
  });

  it('(d) the sites’ way: share --refresh --site finds a restore with its files', async () => {
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported a third time.'));
    const down = await ok(['share', page.id, '--refresh', '--site', site]);
    assert.match(down.stdout, new RegExp(`${escape(site)}\\tended \\(removed\\)\\t${escape(shareRef.url)}`));
    assert.ok(rig.fake.restore(shareRef.id, { kept: true }));
    const back = await ok(['share', page.id, '--refresh', '--site', site]);
    assert.match(back.stdout, new RegExp(`${escape(site)}\\tsnapshot\\tshared\\t${escape(shareRef.url)}`));
    assert.doesNotMatch(back.stdout, /ended/);
    assert.equal(sharesAtService().length, 1);
  });

  it('(e) restored without its files: shared again, the same link goes live', async () => {
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported once more.'));
    await ok(['share', page.id, '--status']);
    assert.ok(rig.fake.restore(shareRef.id));
    const status = await ok(['share', page.id, '--status']);
    assert.match(status.stdout, new RegExp(`The share service has restored it: share it again \\(open-artifacts share ${escape(page.id)}\\) to make the same link live\\.`));
    assert.equal((await fetch(shareRef.url)).status, 404, 'pending: nothing to show yet');
    await ok(['share', page.id, '--yes']);
    const [share, ...more] = sharesAtService();
    assert.equal(more.length, 0, 'no second share');
    assert.equal(share.status, 'live');
    assert.equal((await fetch(shareRef.url)).status, 200);
  });

  it('(f) taken back, then taken down and restored without its files unasked: --status says so, and shared again the same link goes live', async () => {
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported a fifth time.'));
    await ok(['share', page.id, '--status']);
    assert.ok(rig.fake.restore(shareRef.id, { kept: true }));
    assert.equal(JSON.parse((await ok(['share', page.id, '--status', '--json'])).stdout).share?.id, shareRef.id, 'taken back');
    assert.ok(rig.fake.takeDown(shareRef.id, 'Reported a sixth time.'));
    assert.ok(rig.fake.restore(shareRef.id));
    assert.equal((await fetch(shareRef.url)).status, 404, 'pending: nothing to show yet');
    const json = JSON.parse((await ok(['share', page.id, '--status', '--json'])).stdout);
    assert.equal(json.share, null);
    assert.equal(json.ended?.status, 'removed');
    assert.equal(json.ended?.url, shareRef.url);
    assert.equal(json.remote?.status, 'pending');
    assert.equal(json.remote?.id, shareRef.id);
    const status = await ok(['share', page.id, '--status']);
    assert.match(status.stdout, new RegExp(`^${escape(page.id)} is not shared to the web\\.$`, 'm'));
    assert.match(status.stdout, new RegExp(`Its link ${escape(shareRef.url)} was taken down by the share service\\.`));
    assert.match(status.stdout, new RegExp(`The share service has restored it: share it again \\(open-artifacts share ${escape(page.id)}\\) to make the same link live\\.`));
    assert.doesNotMatch(status.stdout, /is shared:/);
    const view = await panel();
    assert.equal(card(view)?.target ?? null, null);
    assert.equal(view.ended?.[site]?.status, 'removed');
    const log = fs.readFileSync(path.join(rig.home, 'logs', 'daemon.log'), 'utf8');
    assert.ok(log.includes(`share: ${page.id} is no longer shared at ${rig.fake.origin} (removed, and restored without its files`), 'the daemon log says so');
    const again = JSON.parse((await ok(['share', page.id, '--yes', '--json'])).stdout);
    assert.equal(again.share?.id, shareRef.id, 'the same share');
    assert.equal(again.share?.url, shareRef.url, 'the same link');
    const [share, ...more] = sharesAtService();
    assert.equal(more.length, 0, 'no second share');
    assert.equal(share.status, 'live');
    assert.equal(share.live?.id, again.share?.content_id);
    assert.equal([...rig.fake.shares.values()].filter((s) => s.status === 'pending').length, 0, 'no pending share left behind');
    assert.equal((await fetch(shareRef.url)).status, 200);
  });
});

describe('an artifact of a shared folder the share service took down and restored', () => {
  let rig: Rig;
  let tide: { url: string; root: string; id: string };
  let light: { url: string; root: string; id: string };
  let folderId: string;
  let tideShare: string;
  let lightShare: string;

  const ok = (args: string[]) => rig.ok(args);

  before(async () => {
    rig = await startRig('share-restore-folders', {
      official: true,
      fake: {
        folders: true,
        discovery: (origin: string) => ({
          open_artifacts: 1,
          site: { name: 'Open Artifacts', account_url: `${origin}/account` },
          snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, folders: { max: 50 } },
        }),
      },
    });
    tide = await rig.makePage('Tide chart', '<!doctype html><title>Tide chart</title><h1>Tide chart</h1><p>High water at noon.</p>\n');
    light = await rig.makePage('Lighthouse', '<!doctype html><title>Lighthouse</title><h1>Lighthouse</h1><p>Open on Sundays.</p>\n');
  });

  after(() => stopRig(rig));

  const fakeAny = () => rig.fake as FakeShareServer & { folders: Map<string, any>; visibility: Map<string, string>; folderCalls: Array<{ method: string; path: string }> };
  const atService = () => {
    const folder = [...fakeAny().folders.values()].find((f) => f.status === 'live' && f.title === 'Harbour guide');
    return {
      folder,
      tree: (folder?.items ?? []).map((i: { share: string }) => i.share),
      live: (folder?.items ?? []).filter((i: { share: string }) => rig.fake.shares.get(i.share)?.status === 'live').map((i: { share: string }) => i.share),
    };
  };
  const shareOf = (title: string) => [...rig.fake.shares.values()].find((s) => s.title === title);
  const sends = () => fakeAny().folderCalls.filter((c) => c.method === 'PUT' && c.path.endsWith('/items')).length;

  it('shares the folder, its artifacts shared through it', async () => {
    await ok(['account', 'login']);
    const made = JSON.parse((await ok(['folder', 'create', 'Harbour guide', tide.id, light.id, '--json'])).stdout);
    folderId = made.folder.id;
    const shared = await ok(['folder', 'share', folderId, '--yes']);
    assert.match(shared.stdout, /^Shared on official: /m);
    tideShare = shareOf('Tide chart')!.id;
    lightShare = shareOf('Lighthouse')!.id;
    assert.ok(tideShare && lightShare, 'both went up');
    assert.equal(fakeAny().visibility.get(tideShare), 'folder', 'shared through the folder');
    assert.deepEqual(atService().live.sort(), [tideShare, lightShare].sort());
  });

  it('(g) taken down: the folder leaves it out, and the service shows only the other artifact', async () => {
    assert.ok(rig.fake.takeDown(tideShare, 'Reported in a test.'));
    assert.match((await ok(['share', tide.id, '--status'])).stdout, /was taken down by the share service: Reported in a test\./);
    const status = await ok(['folder', 'share', folderId, '--status']);
    assert.match(status.stdout, new RegExp(`; left out: ${escape(tide.id)}$`, 'm'));
    assert.deepEqual(atService().live, [lightShare]);
  });

  it('(h) restored with its files: the folder takes it again and sends its tree with it, at the same share', async () => {
    const beforeCount = sends();
    assert.ok(rig.fake.restore(tideShare, { kept: true }));
    const back = JSON.parse((await ok(['share', tide.id, '--status', '--json'])).stdout);
    assert.equal(back.share?.id, tideShare);
    assert.equal(back.ended, null);
    await until(() => sends() > beforeCount && atService().live.includes(tideShare), 20_000);
    assert.deepEqual(atService().live.sort(), [tideShare, lightShare].sort());
    assert.equal(fakeAny().visibility.get(tideShare), 'folder', 'still shared through the folder');
    assert.equal(rig.fake.shares.get(tideShare)?.status, 'live');
    assert.equal(shareOf('Tide chart')!.id, tideShare, 'no second share');
    const status = await ok(['folder', 'share', folderId, '--status']);
    assert.doesNotMatch(status.stdout, /left out/);
    const log = fs.readFileSync(path.join(rig.home, 'logs', 'daemon.log'), 'utf8');
    assert.ok(log.includes(`folders: ${folderId} on official takes ${tide.id} again: the share service restored it`), 'the daemon log says so');
  });

  it('(i) taken down, the folder sent without it, restored, then sent again: the send asks first and keeps it live', async () => {
    assert.ok(rig.fake.takeDown(tideShare, 'Reported again.'));
    await ok(['share', tide.id, '--status']);
    fs.writeFileSync(path.join(light.root, 'index.html'), '<!doctype html><title>Lighthouse</title><h1>Lighthouse</h1><p>Open every day.</p>\n');
    await ok(['folder', 'share', folderId, '--update', '--yes']);
    assert.deepEqual(atService().tree, [lightShare]);
    assert.ok(rig.fake.restore(tideShare, { kept: true }));
    await ok(['folder', 'share', folderId, '--update', '--yes']);
    assert.equal(rig.fake.shares.get(tideShare)?.status, 'live', 'a tree without it would have ended it');
    await until(() => atService().live.includes(tideShare), 20_000);
    assert.deepEqual(atService().live.sort(), [tideShare, lightShare].sort());
    const json = JSON.parse((await ok(['share', tide.id, '--status', '--json'])).stdout);
    assert.equal(json.share?.id, tideShare);
    assert.equal(json.ended, null);
    assert.doesNotMatch((await ok(['folder', 'share', folderId, '--status'])).stdout, /left out/);
  });
});
