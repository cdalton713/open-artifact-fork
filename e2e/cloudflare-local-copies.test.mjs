// End-to-end test of local copies of published artifacts against the product Worker (`wrangler dev`): two real daemons of
// one person, the Worker behind a relay that counts Link requests, can be cut and can lose an answer. The cases are in
// `lib/local-copies.mjs`; `host-local-copies.test.mjs` runs the same ones against the Node host.
//
import { after, before, describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { findChrome, launch, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { startWorkerSite } from './lib/linked-site.mjs';
import { startIssuer } from './lib/fake-issuer.mjs';
import { localCopyCases, morePeople, startFriend, startTwoComputers } from './lib/local-copies.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';
import { wranglerMissing } from './lib/cloudflare.mjs';

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/editors/slides/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

describe('two computers with copies of published artifacts, and the product Worker', { skip: wranglerMissing() || skip() }, () => {
  const ctx = {};

  before(async () => {
    const root = tmpDir('cloudflare-local-copies');
    ctx.issuer = await startIssuer();
    ctx.site = await startWorkerSite({ root, vars: morePeople(ctx.issuer) });
    ctx.owner = await launch({ width: 1280, height: 860 });
    await ctx.site.signIn(ctx.owner);
    [ctx.desk, ctx.laptop] = await startTwoComputers({ root, site: ctx.site, owner: ctx.owner });
    ctx.friend = await startFriend({ root, site: ctx.site, issuer: ctx.issuer });
  });

  after(async () => {
    await Promise.all([ctx.owner?.close(), ctx.friend?.browser.close()]);
    await Promise.all([ctx.desk?.stop(), ctx.laptop?.stop(), ctx.friend?.computer.stop()]);
    await ctx.site?.stop();
    ctx.issuer?.close();
    removeTmp();
  });

  localCopyCases(it, ctx);
});
