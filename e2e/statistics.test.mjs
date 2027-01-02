// End-to-end test of the anonymous statistics on the daemon's home page, in Chrome: a real daemon (in this process, from
// source, in a temporary home), the official marketplace on a stand-in for GitHub (lib/fake-github.mjs) and the service
// on a stand-in of this file, which keeps every request word for word. Nothing is asked of the network.
//
// Turned off in the notice, nothing is ever sent. Then, from a new start: before the notice nothing is asked, sent or
// written; the notice shows on the home page once, counting starts when it was on screen, and the official templates'
// cards get their install counts. Install and start says that the install is counted, and the service gets exactly that
// request; the details and a third party's confirmation say it only when it is so. Settings → Statistics shows what is
// sent next and what was sent, word for word. A day later (the files' dates moved, the daemon started again) the day's
// report is sent, once. Off: what was waiting is gone, the counts leave the cards, nothing more is sent, and the record
// stays until it is cleared. With DO_NOT_TRACK the switch is off and says why.
//
// - `OA_E2E_SHOTS=<folder>`: the notice, the cards, the dialog, the details and the settings go there, wide and at
//   375 px, light and dark, in English and Chinese.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { fakeGitHub } from './lib/fake-github.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const BIN = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const OFFICIAL_REPO = 'openartifactsai/open-artifacts-templates';
const IGNORE = [/favicon\.ico/];
const DAY = 24 * 60 * 60 * 1000;
const shots = screenshots();
const testid = (id) => `[data-testid=${id}]`;
const card = (slug) => `[data-gallery-card=${JSON.stringify(`${slug}@open-artifacts`)}]`;
const HOME = "!!document.querySelector('[data-testid=home-templates] [data-testid=template-card]')";
const SETTINGS = "!!document.querySelector('[data-testid=settings-statistics]')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
  return false;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** The statistics service: every request it gets, and the public counts it answers. */
function fakeStatistics() {
  const requests = [];
  const installs = { 'one-pager': 1233, 'weekly-note': 12345, 'talk-brief': 1, letter: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST') return res.writeHead(202).end('{"ok":true,"counted":true}');
      const templates = Object.fromEntries(Object.entries(installs).map(([slug, n]) => [slug, { installs: n, last_30_days: n }]));
      res.writeHead(200).end(JSON.stringify({ schema: 1, since: '2026-12-01', marketplaces: { 'open-artifacts': { templates } } }));
    });
  });
  return {
    requests,
    posts: () => requests.filter((r) => r.method === 'POST'),
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}

function writeTemplate(dir, slug, title, summary) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { slug, uid: randomUUID(), name: title, title, description: summary, summary, version: '1.0.0', skill: 'SKILL.md', base: 'docs', intents: [slug], when: `The person asks for a ${title}.`, engines: { openArtifacts: '>=1' } };
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: >-\n  ${summary}\n---\n\n# ${title}\n\nA template on docs.\n`);
}

describe('the anonymous statistics on the home page', { skip: skip() }, () => {
  const ctx = {};
  const stats = fakeStatistics();
  const statisticsDir = () => path.join(ctx.home, 'statistics');
  const file = (name) => JSON.parse(fs.readFileSync(path.join(statisticsDir(), name), 'utf8'));
  const state = async () => (await fetch(`${ctx.daemon.origin}/api/open-artifacts.statistics`, { headers: { authorization: `Bearer ${ctx.daemon.token}` } })).json();
  const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const texts = (page, selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.textContent)`);
  const has = (page, selector) => page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
  const quiet = (ms = 600) => new Promise((done) => setTimeout(done, ms));
  /** A real click in the middle of the element `selector`, once it has stopped moving. */
  const clickOn = async (page, selector) => {
    assert.ok(await page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 15000), `nothing matches ${selector}`);
    const at = await page.evaluate(`(async () => {
      const e = document.querySelector(${JSON.stringify(selector)});
      e.scrollIntoView({ block: 'center' });
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = null;
      for (let i = 0; i < 20; i++) {
        await frame();
        const r = e.getBoundingClientRect();
        const now = [r.x + r.width / 2, r.y + r.height / 2];
        if (last && last[0] === now[0] && last[1] === now[1]) return now;
        last = now;
      }
      return last;
    })()`);
    await page.click(...at);
  };
  const load = (hash, ready, browser = ctx.browser) => browser.load(`${ctx.daemon.origin}/${hash}`, { ready, ignore: IGNORE, timeout: 40000 });
  /** `name` as the page is, dark, and both again 375 px wide (when the shots are kept). */
  const looks = async (page, name, before = '') => {
    if (!shots.dir) return;
    const size = (width, height) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
    const [w, h] = await page.evaluate('[innerWidth, innerHeight]');
    for (const [suffix, width, height] of [['', w, h], ['-375', 375, 812]]) {
      await size(width, height);
      for (const scheme of ['light', 'dark']) {
        await page.colorScheme(scheme);
        await quiet(400);
        if (before) await page.evaluate(before);
        await shots(page, `${name}${suffix}-${scheme}.png`);
      }
    }
    await page.colorScheme('');
    await page.cdp('Emulation.clearDeviceMetricsOverride');
    await quiet(300);
  };
  /**
   * At 1280 and 375 px, every count on screen is whole: inside its card, and clear of the card's Use (unless the whole
   * card is that button, as in Templates).
   */
  const whole = async (page, widths = [1280, 375]) => {
    for (const width of widths) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await quiet(400);
      const found = await page.evaluate(`[...document.querySelectorAll('${testid('template-installs')}')].map((count) => {
        const card = count.closest('[data-gallery-card]');
        const use = card.querySelector('${testid('template-use')}');
        const box = (el) => el.getBoundingClientRect();
        const [c, k, u, line] = [box(count), box(card), use && box(use), box(count.parentElement)];
        const over = u && !use.contains(count) && c.right > u.left && c.left < u.right && c.bottom > u.top && c.top < u.bottom;
        const cut = c.right > line.right + 1 || c.right > k.right || count.scrollWidth > count.clientWidth + 1;
        return { card: card.dataset.galleryCard.split('@')[0], bad: Boolean(over || cut) };
      })`);
      assert.ok(found.length, `no counts at ${width} px`);
      assert.deepEqual(found.filter((one) => one.bad), [], `cut off at ${width} px`);
    }
    await page.cdp('Emulation.clearDeviceMetricsOverride');
    await quiet(300);
  };
  const start = async () => {
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: Number(process.env.OPEN_ARTIFACTS_PORT), idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
  };

  before(async () => {
    const tmp = tmpDir('statistics');
    Object.assign(ctx, { home: path.join(tmp, 'home'), workspace: path.join(tmp, 'workspace'), official: path.join(tmp, 'official-repo'), team: path.join(tmp, 'team-market') });
    for (const dir of [ctx.home, ctx.workspace]) fs.mkdirSync(dir, { recursive: true });
    const market = (dir, name, title, entries) => {
      for (const [slug, own, line] of entries) writeTemplate(path.join(dir, 'types', slug), slug, own, line);
      fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ schema: 1, name, title, description: `${title}, for the test.`, owner: { name: title }, entries: entries.map(([slug]) => ({ source: `./types/${slug}` })) }, null, 2));
    };
    market(ctx.official, 'open-artifacts', 'Open Artifacts', [
      ['one-pager', 'One-pager', 'One page, said plainly.'],
      ['weekly-note', 'Weekly note', 'What was done, what is next.'],
      ['talk-brief', 'Talk brief', 'From an idea to an outline.'],
      ['letter', 'Letter', 'A letter in your own words.'],
    ]);
    market(ctx.team, 'team', 'Team shelf', [['secret-memo', 'Secret memo', 'Ours alone.']]);
    ctx.settings = JSON.stringify({
      homeWorkspace: path.join(tmp, 'home-workspace'),
      marketplaces: { 'open-artifacts': { source: { source: 'github', repo: OFFICIAL_REPO, ref: 'main' } }, team: { source: { source: 'directory', path: ctx.team } } },
    });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), ctx.settings);
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', 'CLAUDECODE']) delete process.env[name];
    // The suites' environment turns the statistics off; this one sends them, to its own server only.
    for (const name of ['OPEN_ARTIFACTS_STATISTICS', 'DO_NOT_TRACK', 'CI']) delete process.env[name];
    ctx.github = fakeGitHub();
    const github = await ctx.github.listen();
    ctx.service = await stats.listen();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(await freePort()),
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${await freePort()}`,
      OPEN_ARTIFACTS_GITHUB_API: `${github}/api`,
      OPEN_ARTIFACTS_GITHUB_RAW: `${github}/raw`,
      OPEN_ARTIFACTS_STATISTICS_ENDPOINT: ctx.service,
      OPEN_ARTIFACTS_STATISTICS_DELAY_MS: '100',
    });
    ctx.env = { ...process.env };
    for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete ctx.env[name];
    for (const dir of [ctx.official, ctx.team]) await promisify(execFile)(process.execPath, [BIN, 'marketplace', 'build', dir], { cwd: ctx.workspace, env: ctx.env, timeout: 60000 });
    ctx.github.push(OFFICIAL_REPO, ctx.official);
    await start();
    ctx.browser = await launch({ width: 1280, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    await ctx.github?.close();
    await stats.close();
    removeTmp();
  });

  it('Turn off in the notice: nothing was sent or asked for, nothing is, and the notice does not come back', T, async () => {
    const page = await load('', HOME);
    try {
      assert.ok(await page.waitFor(`!!document.querySelector('${testid('statistics-notice')}')`, 10000), 'no notice on the home page');
      await clickOn(page, testid('statistics-notice-off'));
      assert.ok(await page.waitFor(`!document.querySelector('${testid('statistics-notice')}')`, 5000), 'the notice stayed');
      assert.ok(await until(async () => (await state()).reason === 'setting', 5000));
      assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.home, 'settings.json'), 'utf8')).statistics, false);
      assert.equal(fs.existsSync(path.join(statisticsDir(), 'days.json')), false);
      const again = await load('', HOME);
      await quiet();
      assert.equal(await has(again, testid('statistics-notice')), false);
      assert.deepEqual(await texts(again, testid('template-installs')), []);
      await again.close();
      assert.deepEqual(stats.posts(), []);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    // The rest is a computer that starts anew.
    await ctx.daemon.close();
    fs.rmSync(statisticsDir(), { recursive: true, force: true });
    fs.rmSync(path.join(ctx.home, 'marketplaces', 'open-artifacts', 'installs.json'), { force: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), ctx.settings);
    stats.requests.length = 0;
    await start();
  });

  it('nothing before the notice was on screen; from then on the day counts and the cards have their installs', T, async () => {
    // Templates, opened by its address: the notice is the home page's, so the person was not told yet.
    const gallery = await load('#templates', `!!document.querySelector('${testid('gallery')} ${card('letter')}')`);
    await quiet(1500);
    assert.equal(await has(gallery, testid('statistics-notice')), false);
    assert.deepEqual(await texts(gallery, testid('template-installs')), []);
    await gallery.close();
    assert.equal((await state()).reason, 'notice');
    assert.equal(fs.existsSync(statisticsDir()), false, 'something was written before the notice');
    assert.deepEqual(stats.requests, []);

    const page = await load('', HOME);
    try {
      assert.ok(await page.waitFor(`!!document.querySelector('${testid('statistics-notice')}')`, 10000), 'no notice on the home page');
      const said = await text(page, testid('statistics-notice'));
      assert.match(said, /anonymous/i);
      assert.match(said, /tomorrow/i);
      assert.match(said, /See what is sent/);
      assert.ok(await until(async () => (await state()).reason === 'on', 10000), 'the daemon was not told');
      assert.equal(file('state.json').notice.where, 'home');
      // It stays until it is answered, and the counts come to the home page's templates (their tooltips) on their own.
      const hint = (slug) => page.evaluate(`document.querySelector('${testid('home-templates')} ${card(slug)} button').title`);
      assert.ok(await until(async () => (await hint('one-pager')).includes(' · 1,233 installs'), 10000), `the tooltip: ${await hint('one-pager')}`);
      assert.equal((await hint('letter')).includes('install'), false, 'none: nothing is said');
      assert.equal(await has(page, testid('statistics-notice')), true);
      await looks(page, 'notice');
      await page.evaluate(`[...document.querySelectorAll('${testid('statistics-notice')} button')].at(-1).focus()`);
      assert.equal(await page.evaluate('document.activeElement.textContent'), 'OK');
      await page.evaluate('document.activeElement.click()');
      assert.ok(await page.waitFor(`!document.querySelector('${testid('statistics-notice')}')`, 5000));
      await looks(page, 'home');
      // On a narrow page the templates are rows, with their counts in them.
      await whole(page, [375]);
      // In Templates the cards have them in full.
      await clickOn(page, testid('home-templates-all'));
      assert.ok(await page.waitFor(`document.querySelectorAll('${testid('template-installs')}').length === 3`, 10000), `the cards: ${JSON.stringify(await texts(page, testid('template-installs')))}`);
      assert.equal(await text(page, `${card('one-pager')} ${testid('template-installs')}`), '1,233 installs');
      assert.equal(await text(page, `${card('weekly-note')} ${testid('template-installs')}`), '12.3K installs');
      assert.equal(await page.evaluate(`document.querySelector('${card('weekly-note')} ${testid('template-installs')}').title`), '12,345 installs');
      assert.equal(await text(page, `${card('talk-brief')} ${testid('template-installs')}`), '1 install');
      assert.equal(await has(page, `${card('letter')} ${testid('template-installs')}`), false, 'none: nothing is said');
      await whole(page);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    const again = await load('', HOME);
    await quiet();
    assert.equal(await has(again, testid('statistics-notice')), false, 'it is shown once');
    await again.close();
    // Only the counts were asked for, with nothing of this computer's.
    assert.deepEqual(stats.requests.map((r) => [r.method, r.path, r.body]), [['GET', '/api/v1/stats/templates', '']]);
    assert.deepEqual([stats.requests[0].headers.cookie, stats.requests[0].headers.origin, stats.requests[0].headers['user-agent']], [undefined, undefined, 'open-artifacts']);
  });

  it('Install and start says that it is counted, and the service gets exactly that; the card has one more', T, async () => {
    const page = await load('', HOME);
    try {
      await clickOn(page, `${testid('home-templates')} ${card('one-pager')} button`);
      assert.ok(await page.waitFor(`!!document.querySelector('${testid('template-start-install')} ${testid('template-counted')}')`, 10000), 'the dialog does not say that the install is counted');
      assert.equal(await text(page, testid('template-counted')), 'Installing adds one to this template’s public count. Only its name and version are sent. See what is sent');
      assert.match(await page.evaluate(`document.querySelector('${testid('template-counted-what')}').href`), /\/docs\/statistics\.md$/);
      assert.deepEqual(stats.posts(), [], 'opening the dialog sends nothing');
      await looks(page, 'dialog');
      await clickOn(page, testid('template-start-submit'));
      assert.ok(await page.waitFor("location.pathname.startsWith('/a/')", 30000), 'not on the artifact’s page');
      assert.ok(await until(() => stats.posts().length === 1, 10000), 'the install was not sent');
      const [sent] = stats.posts();
      assert.equal(sent.path, '/api/v1/stats/installs');
      assert.equal(sent.body, '{"schema":1,"marketplace":"open-artifacts","template":"one-pager","version":"1.0.0"}');
      for (const name of ['cookie', 'authorization', 'origin', 'referer']) assert.equal(sent.headers[name], undefined, name);
    } finally {
      await page.close();
    }
    const cards = await load('#templates', `!!document.querySelector('${card('one-pager')}')`);
    assert.ok(await cards.waitFor(`document.querySelector('${card('one-pager')} ${testid('template-installs')}')?.textContent === '1,234 installs'`, 10000), `the card: ${await text(cards, card('one-pager'))}`);
    await whole(cards);
    await cards.close();
  });

  it('the details have the count, and the line only while an install would be counted; a third party’s has neither', T, async () => {
    const page = await load('#templates/talk-brief%40open-artifacts', "!!document.querySelector('[data-testid=gallery-detail] [data-step=info]')");
    try {
      assert.equal(await text(page, `${testid('gallery-detail')} ${testid('template-installs')}`), '1 install');
      assert.ok(await page.waitFor(`!!document.querySelector('${testid('gallery-detail')} ${testid('template-counted')}')`, 10000), 'the details do not say that Install is counted');
      await looks(page, 'details');
    } finally {
      await page.close();
    }
    const installed = await load('#templates/one-pager%40open-artifacts', "!!document.querySelector('[data-testid=gallery-detail] [data-step=info]')");
    assert.equal(await text(installed, `${testid('gallery-detail')} ${testid('template-installs')}`), '1,234 installs');
    await quiet();
    assert.equal(await has(installed, testid('template-counted')), false, 'it is installed already');
    await installed.close();
    const team = await load('#templates', `!!document.querySelector('[data-gallery-card="secret-memo@team"]')`);
    try {
      // The official ones' cards say it here too; a third party's never.
      assert.deepEqual((await texts(team, testid('template-installs'))).sort(), ['1 install', '1,234 installs', '12.3K installs']);
      assert.equal(await has(team, `[data-gallery-card="secret-memo@team"] ${testid('template-installs')}`), false);
      await looks(team, 'templates');
      await clickOn(team, `[data-gallery-card="secret-memo@team"] ${testid('template-use')}`);
      assert.ok(await team.waitFor(`document.querySelector('${testid('template-confirm')}')?.dataset.state === 'ready'`, 20000), 'its files were not read');
      assert.equal(await has(team, testid('template-counted')), false);
      await clickOn(team, testid('template-confirm-install'));
      assert.ok(await team.waitFor(`!document.querySelector('${testid('template-confirm')}')`, 20000), 'it was not installed');
      await quiet();
      assert.equal(stats.posts().length, 1, 'a third party’s install was sent');
    } finally {
      await team.close();
    }
  });

  it('Settings → Statistics shows what is sent next and what was sent, word for word', T, async () => {
    const page = await load('#settings/statistics', SETTINGS);
    try {
      assert.equal(await page.evaluate(`document.querySelector('${testid('settings-statistics')}').dataset.reason`), 'on');
      assert.equal(await page.evaluate(`document.querySelector('${testid('statistics-switch')}').getAttribute('aria-checked')`), 'true');
      assert.equal(await has(page, testid('statistics-starts')), true, 'it says when it starts');
      const today = new Date().toISOString().slice(0, 10);
      const [pending] = await texts(page, testid('statistics-pending'));
      const report = JSON.parse(pending);
      assert.equal(report.day, today);
      assert.deepEqual(report.created, { type: { docs: 1 }, agent: { none: 1 }, template: { 'one-pager': 1 } });
      assert.deepEqual(report.first, ['ever', 'month', 'week']);
      ctx.pending = pending;
      assert.deepEqual(await texts(page, `${testid('statistics-sent')} pre`), [stats.posts()[0].body]);
      await looks(page, 'settings');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a day later the day’s report is sent once, as Settings showed it, and Settings shows it as sent', T, async () => {
    await ctx.daemon.close();
    // A day later, as the files have it: the day that was counted is over, and the person was told more than a day ago.
    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const [[, counted]] = Object.entries(file('days.json'));
    fs.writeFileSync(path.join(statisticsDir(), 'days.json'), JSON.stringify({ [yesterday]: counted }));
    const kept = file('state.json');
    fs.writeFileSync(path.join(statisticsDir(), 'state.json'), JSON.stringify({ ...kept, notice: { ...kept.notice, at: new Date(Date.now() - 2 * DAY).toISOString() } }));
    await start();
    assert.ok(await until(() => stats.posts().length === 2, 15000), 'the report was not sent');
    const report = stats.posts()[1];
    assert.equal(report.path, '/api/v1/stats/usage');
    assert.equal(report.body, ctx.pending.replace(/"day":"[^"]*"/, `"day":"${yesterday}"`));
    for (const word of ['secret', 'memo', 'team', ctx.home, 'One-pager']) assert.ok(!report.body.includes(word), word);
    await quiet(1000);
    assert.equal(stats.posts().length, 2, 'it was sent again');
    assert.equal(file('state.json').last, yesterday);
    const page = await load('#settings/statistics', SETTINGS);
    try {
      assert.deepEqual(await texts(page, `${testid('statistics-sent')} pre`), [report.body, stats.posts()[0].body]);
      assert.equal(await page.evaluate(`document.querySelector('${testid('statistics-sent')}').dataset.status`), '202');
      assert.equal(await has(page, testid('statistics-starts')), false);
      await looks(page, 'sent', `document.querySelector('${testid('statistics-log')}').scrollIntoView({ block: 'end' })`);
    } finally {
      await page.close();
    }
  });

  it('off: what was waiting is gone, the counts leave the cards, and nothing more is sent; the record stays until it is cleared', T, async () => {
    const page = await load('#settings/statistics', SETTINGS);
    try {
      assert.ok(await until(async () => (await state()).pending.length === 1, 5000), 'opening the page is a day of use');
      const asked = stats.requests.length;
      await clickOn(page, testid('statistics-switch'));
      assert.ok(await page.waitFor(`document.querySelector('${testid('settings-statistics')}').dataset.reason === 'setting'`, 10000));
      assert.deepEqual(await texts(page, testid('statistics-pending')), []);
      assert.equal(fs.existsSync(path.join(statisticsDir(), 'days.json')), false);
      assert.equal((await texts(page, testid('statistics-sent'))).length, 2);
      const home = await load('', HOME);
      await quiet();
      assert.deepEqual(await texts(home, testid('template-installs')), []);
      assert.equal(await has(home, testid('statistics-notice')), false);
      await clickOn(home, `${testid('home-templates')} ${card('letter')} button`);
      assert.ok(await home.waitFor(`!!document.querySelector('${testid('template-start-install')}')`, 10000));
      await quiet();
      assert.equal(await has(home, testid('template-counted')), false);
      await clickOn(home, testid('template-start-submit'));
      assert.ok(await home.waitFor("location.pathname.startsWith('/a/')", 30000), 'not on the artifact’s page');
      await home.close();
      await quiet(1000);
      assert.equal(stats.requests.length, asked, `asked while off: ${JSON.stringify(stats.requests.slice(asked))}`);
      assert.equal(fs.existsSync(path.join(statisticsDir(), 'days.json')), false);
      await clickOn(page, testid('statistics-clear'));
      assert.ok(await page.waitFor(`!document.querySelector('${testid('statistics-sent')}')`, 10000), 'the record was not cleared');
      assert.deepEqual((await state()).sent, []);
      // On again from here: that is being told, so no notice follows.
      await clickOn(page, testid('statistics-switch'));
      assert.ok(await page.waitFor(`document.querySelector('${testid('settings-statistics')}').dataset.reason === 'on'`, 10000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('with DO_NOT_TRACK the switch is off and says why; in Chinese every word is', T, async () => {
    const zh = await launch({ width: 1280, height: 900, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    try {
      const home = await load('', HOME, zh);
      assert.ok(await home.waitFor(`document.querySelector('${testid('home-templates')} ${card('one-pager')} button').title.includes(' · 1,233 次安装')`, 10000), 'the tooltip has no count in Chinese');
      await looks(home, 'home-zh');
      await clickOn(home, `${testid('home-templates')} ${card('weekly-note')} button`);
      assert.ok(await home.waitFor(`!!document.querySelector('${testid('template-counted')}')`, 10000));
      assert.match(await drawnText(home, testid('template-counted')), /公开安装次数加 1/);
      await looks(home, 'dialog-zh');
      await home.close();
      const settings = await load('#settings/statistics', SETTINGS, zh);
      assert.match(await text(settings, '.oa-set-nav-item[data-section=statistics]'), /匿名统计/);
      await looks(settings, 'settings-zh');
      await settings.close();
      await ctx.daemon.close();
      process.env.DO_NOT_TRACK = '1';
      const asked = stats.requests.length;
      await start();
      const off = await load('#settings/statistics', SETTINGS, zh);
      assert.equal(await off.evaluate(`document.querySelector('${testid('settings-statistics')}').dataset.reason`), 'do_not_track');
      assert.equal(await off.evaluate(`document.querySelector('${testid('statistics-switch')}').getAttribute('aria-checked') + document.querySelector('${testid('statistics-switch')}').disabled`), 'falsetrue');
      assert.match(await text(off, testid('statistics-environment')), /DO_NOT_TRACK/);
      await looks(off, 'settings-off-zh');
      await off.close();
      // The notice in Chinese, for its picture: a computer that was not told.
      await ctx.daemon.close();
      delete process.env.DO_NOT_TRACK;
      assert.equal(stats.requests.length, asked);
      fs.rmSync(statisticsDir(), { recursive: true, force: true });
      await start();
      const notice = await load('', HOME, zh);
      assert.ok(await notice.waitFor(`!!document.querySelector('${testid('statistics-notice')}')`, 10000));
      assert.match(await text(notice, testid('statistics-notice')), /匿名/);
      // Not 关闭 alone, which reads as closing the notice.
      assert.equal(await text(notice, testid('statistics-notice-off')), '关闭统计');
      await looks(notice, 'notice-zh');
      assert.deepEqual(notice.problems, []);
      await notice.close();
    } finally {
      delete process.env.DO_NOT_TRACK;
      await zh.close();
    }
  });

  /** An element's words, asserted to be drawn in full: nothing cut off or scrolled away sideways. */
  async function drawnText(page, selector) {
    assert.equal(await page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e.scrollWidth <= e.clientWidth + 1; })()`), true, `${selector} is cut off`);
    return text(page, selector);
  }
});
