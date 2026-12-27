// End-to-end test of the library's menu after a site was updated: a real daemon linked to the real Node host, whose
// answers the relay makes look like an older site's, one that takes no local copy of a doc.
//
// The doc's menu then says "Only live". Once the site was updated, opening the menu again is enough: the daemon asks the
// site instead of repeating what it heard when it connected, and "Work on a local copy" works.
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

const T = { timeout: 240000 };
const IGNORE = [/favicon\.ico/, /fonts\.g/, /Failed to load resource/, /ERR_/];
const shots = screenshots();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/docs/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

describe('a doc on a site that is updated', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const root = tmpDir('host-site-updated');
    ctx.site = await startSite({ root });
    ctx.site.relay.older(true);
    ctx.owner = await launch({ width: 1280, height: 860 });
    await ctx.site.signIn(ctx.owner);
    ctx.desk = await startComputer({ root: path.join(root, 'desk') });
    await ctx.desk.link(ctx.site, ctx.owner);
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.desk?.stop();
    await ctx.site?.stop();
    removeTmp();
  });

  it('can be worked on as a local copy as soon as its menu is opened again', T, async () => {
    const { desk, owner, site } = ctx;
    const { id } = await desk.adopt(path.join(repoRoot, 'test-artifacts', 'docs', 'review'), 'docs', 'notes');
    await desk.ok(['publish', id]);

    const card = `document.querySelector('[data-artifact="${id}"]')`;
    const ITEM = "document.querySelector('.oa-menu [data-testid=copy-local]')";
    const library = await owner.load(`${desk.url}/`, { ready: `!!${card}`, timeout: 45000, ignore: IGNORE });
    /** Opens the card's menu; what its "Work on a local copy" says once it knows, and whether it can be chosen. */
    const menu = async () => {
      const at = await library.evaluate(`(r => [r.x + r.width / 2, r.y + r.height / 2])(${card}.getBoundingClientRect())`);
      await library.hover(...at);
      await clickOn(library, `${card}.querySelector('.oa-actions .oa-act[aria-haspopup=menu]')`, 'More');
      assert.ok(await library.waitFor(`!!${ITEM}`, 10000), 'the menu has no "Work on a local copy"');
      await sleep(1000);
      return library.evaluate(`({ off: ${ITEM}.getAttribute('aria-disabled') === 'true', value: ${ITEM}.querySelector('.oa-menu-value')?.textContent ?? '' })`);
    };
    const close = async () => {
      await library.press('Escape');
      assert.ok(await library.waitFor("!document.querySelector('.oa-menu')", 5000), 'the menu did not close');
    };

    assert.deepEqual(await menu(), { off: true, value: 'Only live' });
    await shots(library, 'only-live-older-site.png');
    await close();

    // Nothing on this computer starts again, and the page is not loaded again. An answer of the site is good for 15 seconds.
    site.relay.older(false);
    let last = null;
    const usable = await until(async () => {
      last = await menu();
      if (!last.off) return true;
      await close();
      return false;
    }, 40000, 2000);
    assert.ok(usable, `the menu still says ${JSON.stringify(last)}\n${desk.log().slice(-1500)}`);
    assert.equal(last.value, '');
    await shots(library, 'only-live-gone.png');

    await clickOn(library, ITEM, 'Work on a local copy');
    const mode = async () => JSON.parse((await desk.cli(['sync', id, '--json'])).stdout).artifacts[0].status.mode;
    assert.ok(await until(async () => (await mode()) === 'local', 30000, 500), `it is not a local copy: ${await mode()}\n${desk.log().slice(-1500)}`);
    await library.close();
  });
});
