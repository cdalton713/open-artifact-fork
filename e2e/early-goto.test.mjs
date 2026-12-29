// End-to-end test of a place an app asks for early, in Chrome: a real daemon (in this process, from source, in a
// temporary home) with one artifact of each type, shown by a page of an app on another origin (harness-kit's embed
// module). An app that keeps the place a person was at sends it with `goto` as soon as it can: in `onReady`, or right
// after `embedArtifact`. The editor in the frame is still loading then. Before, most types never heard it and stayed at
// their first page.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
// The sample dashboard also asks a connector this computer has not linked.
const IGNORE = [/favicon\.ico|\/_api\/mcp\/call/];

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** One artifact of each type: a place in it that it does not open at, and how a frame shows that it is there. */
const PLACES = [
  { type: 'slides', sample: 'slides/ferry', hash: '#slide-~timetable' },
  { type: 'docs', sample: 'docs/browser-qa', hash: '#1fce64a1-6d19' },
  { type: 'sheets', sample: 'sheets/sales', hash: '#page=sht_jafkckmbkm.0' },
  { type: 'design', sample: 'design/sections', hash: '#page=print' },
  { type: 'whiteboard', sample: 'whiteboard/pages', hash: '#page-p8', there: `document.querySelector('[data-wb-pages-button]')?.getAttribute('aria-label').includes('Risks')` },
  { type: 'motion', sample: 'motion/bakery', hash: '#t2', there: `Number(document.querySelector('[aria-label="Playhead"]')?.getAttribute('aria-valuenow')) === 2` },
  { type: 'data', sample: 'data/sales-and-signups', hash: '#signups-chart', there: `document.querySelector('#signups-chart')?.getClientRects().length > 0` },
  { type: 'page', hash: '#later', there: `document.querySelector('#later') && scrollY > 500` },
];
const PAGE = '<!doctype html><title>Notes</title><h1>Notes</h1><p style="height:3000px">First</p><h2 id="later">Later</h2><p style="height:3000px">Last</p>';

describe('a place asked for while the artifact loads', { skip: skip(), concurrency: 3 }, () => {
  const ctx = {};

  before(async () => {
    const tmp = tmpDir('early-goto');
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [], builtinTypesDir: path.dirname(typePath('slides')) });
    ctx.ids = {};
    for (const { type, sample } of PLACES) {
      const root = path.join(tmp, type);
      if (sample) fs.cpSync(path.join(repoRoot, 'test-artifacts', sample), root, { recursive: true });
      else {
        fs.mkdirSync(root);
        fs.writeFileSync(path.join(root, 'index.html'), PAGE);
      }
      ctx.ids[type] = ctx.daemon.store.create({ root, type, title: type }).id;
    }
    const kit = buildSync({ stdin: { contents: "export * from '@openartifactsai/harness-kit/embed';", resolveDir: repoRoot, loader: 'js' }, bundle: true, format: 'iife', globalName: 'kit', write: false }).outputFiles[0].text;
    // The app's page: `?id=&hash=&when=` say what it shows, where, and when it asks for the place.
    ctx.app = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>app</title><body style="margin:0"><iframe id="f" style="display:block;width:100vw;height:100vh;border:0"></iframe><script>${kit}</script><script>
      const asked = new URLSearchParams(location.search);
      const go = () => view.goto(asked.get('hash'));
      window.places = [];
      window.view = kit.embedArtifact(document.getElementById('f'), {
        url: ${JSON.stringify(ctx.daemon.origin)} + '/a/' + asked.get('id'), toolbar: true,
        onPlace: place => places.push(place.hash), onReady: () => { window.ready = true; if (asked.get('when') === 'ready') go(); },
      });
      if (asked.get('when') === 'now') go();
    </script>`));
    await new Promise(done => ctx.app.listen(0, '127.0.0.1', done));
    ctx.browser = await launch({ width: 1200, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.app?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  for (const { type, hash, there } of PLACES) {
    it(`${type}: opens there, asked in onReady or before the Shell answered`, T, async () => {
      for (const when of ['ready', 'now']) {
        const query = new URLSearchParams({ id: ctx.ids[type], hash, when });
        const app = await ctx.browser.load(`http://127.0.0.1:${ctx.app.address().port}/?${query}`, { ready: 'window.ready === true', ignore: IGNORE });
        const arrived = await app.waitFor(there ?? `window.places?.at(-1) === ${JSON.stringify(hash)}`, 15000);
        assert.ok(arrived, `asked ${when}: the ${type} is at ${JSON.stringify(await app.evaluate('places'))}, not at ${hash}`);
        assert.deepEqual(app.problems, []);
        await app.close();
      }
    });
  }
});
