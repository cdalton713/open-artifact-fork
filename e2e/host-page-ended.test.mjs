// End-to-end test of a site's page that was open for longer than its address holds (12 hours; here
// `OA_TEST_PAGE_TTL_SECONDS`), in Chrome, against the real Node host behind a relay that can cut its connections.
//
// Once the address ended, an event stream that is cut never opens again. The page says so and offers Reload, asks the
// site nothing more, and shows the latest after Reload: a doc (its editor asks through the Shell) and a `page` artifact
// (its inner shell has a stream of its own). A cut while the address holds is healed without a word.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { startComputer, startSite } from './lib/linked-site.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const TTL_S = 25;
const T = { timeout: 240000 };
const IGNORE = [/favicon\.ico/, /fonts\.g/, /Failed to load resource/, /ERR_/, /WebSocket/, /HTTP 40[134]/, /not_granted|forbidden/i];
const shots = screenshots();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NOTICE = "document.querySelector('[data-page-ended]')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/server/editors/docs/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

/** Whether every one of `words` is in what the framed pages of a tab hold, within half a minute. */
const shows = (page, ...words) =>
  until(async () => {
    const text = (await page.evaluateAll('window !== top ? document.documentElement.textContent : undefined').catch(() => [])).filter(Boolean).join('\n');
    return words.every(word => text.includes(word));
  }, 30000, 300);

describe('a page of a site that was open for longer than its address holds', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const root = tmpDir('host-page-ended');
    ctx.site = await startSite({ root, env: { OA_TEST_PAGE_TTL_SECONDS: String(TTL_S) } });
    ctx.owner = await launch({ width: 1280, height: 860 });
    await ctx.site.signIn(ctx.owner);
    ctx.desk = await startComputer({ root: path.join(root, 'desk'), env: { OPEN_ARTIFACTS_LINK_RESCAN_MS: '250' } });
    await ctx.desk.link(ctx.site, ctx.owner);
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.desk?.stop();
    await ctx.site?.stop();
    removeTmp();
  });

  it('says that it ended and stops asking; Reload shows the latest and follows again', T, async () => {
    const { desk, owner, site } = ctx;
    const doc = await desk.adopt(path.join(repoRoot, 'test-artifacts', 'docs', 'review'), 'docs', 'notes');
    const made = await desk.tool('artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Notice board', open: 'never' });
    const board = { id: /art_[0-9a-z]+/.exec(made.url)?.[0], folder: made.root };
    const write = words => fs.writeFileSync(path.join(board.folder, 'index.html'), `<!doctype html><title>Notice board</title><p>${words}</p>`);
    write('First notice');
    for (const { id } of [doc, board]) {
      await desk.ok(['publish', id]);
      await desk.ok(['sync', id, '--live']);
    }

    /** The event streams the pages of `id` asked for, by the page's own path. */
    const streamsOf = id => {
      const type = id === doc.id ? 'docs' : 'page';
      return site.relay.paths.filter(at => at.startsWith(`/${type}/`) && at.endsWith('/events')).length;
    };
    const open = async id => {
      const page = await owner.load(`${site.app}/a/${id}`, { ready: "document.querySelector('iframe')", timeout: 45000, ignore: IGNORE });
      return { id, page, since: Date.now() };
    };
    const [docTab, boardTab] = [await open(doc.id), await open(board.id)];
    const tabs = [docTab, boardTab];
    const words = { [doc.id]: 'at the station on Friday', [board.id]: 'First notice' };
    for (const { id, page } of tabs) assert.ok(await shows(page, words[id]), `${id} does not open\n${site.log().slice(-1500)}`);
    for (const { id } of tabs) assert.ok(await until(() => streamsOf(id) > 0, 15000), `${id} opened no event stream`);

    // Its time is up. Nothing is said while the stream still runs.
    await sleep(Math.max(0, docTab.since + (TTL_S + 2) * 1000 - Date.now(), boardTab.since + (TTL_S + 2) * 1000 - Date.now()));
    for (const { id, page } of tabs) assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${id} says that it ended while its stream runs`);

    site.relay.cut();
    await sleep(1500);
    for (const { id, page } of tabs) assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${id} says that it ended while the site is away`);
    site.relay.mend();
    for (const { id, page } of tabs) assert.ok(await page.waitFor(`!!${NOTICE}`, 30000), `${id} does not say that it ended`);
    await shots(docTab.page, 'page-ended-doc.png');
    await shots(boardTab.page, 'page-ended-page.png');
    for (const { id, page } of tabs) assert.ok(await shows(page, words[id]), `${id} no longer shows what it had`);

    // Before, each asked for its stream again every few seconds, for as long as the tab was open.
    await sleep(1000);
    const had = tabs.map(({ id }) => streamsOf(id));
    await sleep(12000);
    assert.deepEqual(tabs.map(({ id }) => streamsOf(id)), had, 'a page that ended goes on asking for its event stream');

    write('Second notice');
    words[board.id] = 'Second notice';
    for (const { id, page } of tabs) {
      const before = streamsOf(id);
      await clickOn(page, "document.querySelector('[data-page-ended-reload]')", 'Reload');
      assert.ok(await page.waitFor(`document.querySelector('iframe') && !${NOTICE}`, 30000), `${id} was not loaded again`);
      assert.ok(await shows(page, words[id]), `${id} does not show the latest after Reload`);
      assert.ok(await until(() => streamsOf(id) > before, 15000), `${id} does not follow the site after Reload`);
      // A cut while the new address holds: it connects again and says nothing.
      const now = streamsOf(id);
      site.relay.cut();
      site.relay.mend();
      assert.ok(await until(() => streamsOf(id) > now, 15000), `${id} did not connect again`);
      assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${id} says that it ended after a short cut`);
      await page.close();
    }
  });
});
