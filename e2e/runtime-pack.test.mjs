// End-to-end test of a runtime with some of the built-in types (`open-artifacts runtime pack`), as an app that carries
// Open Artifacts makes one in its own build and starts it on the person's computer: the real package
// (skills/open-artifacts, what @openartifactsai/cli holds), its own command, the kit, Chrome.
//
// Packed with each built-in type alone, every file that type's page has in the whole package is in the copy too. Then an
// app packs three types and starts them in a home of its own: an artifact of each opens with nothing missing, one of a
// type that is not in it says why, in the app's name. The next version of the app adds the other types but motion
// (`--add`) without a new version of Open Artifacts: the daemon that runs makes room, what was made before still opens,
// and so do the new types. The copy of the first list goes once it is an old one.
//
// Needs `npm run build` and `node scripts/build-skill.mjs`; skipped, and says why, otherwise. The first case needs no
// browser. OA_E2E_SHOTS=<folder> saves a picture of each page (runtime-pack-<type>.png).
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { declareHost, ensureDaemon, runtimeFolderName, runtimeInfo, stopDaemon } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { run } from './lib/cli.mjs';
import { postJson, until } from './lib/http.mjs';
import { samplePage } from './lib/sample-pages.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const PACKAGE = path.join(repoRoot, 'skills', 'open-artifacts');
const PAGES = path.join('vendor', 'type-server');
const TYPES = fs.readdirSync(path.join(repoRoot, 'artifact-types')).filter(id => fs.existsSync(path.join(repoRoot, 'artifact-types', id, 'artifact-type.json')));
const shots = screenshots();
const missing = ['scripts/open-artifacts.mjs', 'vendor/open-artifacts.mjs', 'vendor/runtime.json', 'vendor/type-server/files.json'].filter(f => !fs.existsSync(path.join(PACKAGE, f)));
const skip = missing.length ? `the skill folder is not built (npm run build, node scripts/build-skill.mjs): no ${missing.join(', ')}` : false;
if (skip) console.log(`# runtime-pack: skipped: ${skip}`);

const files = (dir, below = '') => fs.readdirSync(path.join(dir, below), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(dir, `${below}${e.name}/`) : [`${below}${e.name}`]));
const pageFiles = runtime => JSON.parse(fs.readFileSync(path.join(runtime, PAGES, 'files.json'), 'utf8'));
/** Every place the page of `type` may ask for in a runtime, each with the file it is answered with. */
const placesOf = (runtime, type) => {
  const list = pageFiles(runtime);
  const own = files(path.join(runtime, PAGES)).filter(f => f.startsWith(`editors/${type}/`));
  const engines = Object.entries(list.types).filter(([, ids]) => ids.includes(type)).map(([name]) => name);
  const moved = Object.entries(list.moved).filter(([place]) => place.startsWith(`editors/${type}/`) || !place.startsWith('editors/'));
  return new Map([...[...own, ...engines, 'support.js'].map(f => [f, f]), ...moved]);
};

/** The command of a runtime folder, in an app's home. */
const command = (runtime, args, env = {}) => run(path.join(runtime, 'scripts', 'open-artifacts.mjs'), args, { cwd: repoRoot, env: { ...process.env, NODE_TEST_CONTEXT: '', ...env } });
async function pack(to, ...args) {
  const made = await command(PACKAGE, ['runtime', 'pack', to, ...args, '--json']);
  assert.equal(made.code, 0, made.stderr);
  return made.json;
}

after(() => removeTmp());

describe('a runtime packed with some types', { skip }, () => {
  it('has every file the page of a type needs, for each type alone', T, async () => {
    const root = tmpDir('runtime-pack-each');
    const whole = files(PACKAGE).reduce((sum, f) => sum + fs.statSync(path.join(PACKAGE, f)).size, 0);
    for (const type of TYPES) {
      const to = path.join(root, type);
      const made = await pack(to, '--types', type);
      assert.ok(made.types.includes(type));
      assert.ok(made.bytes < whole * 0.75, `${type}: ${made.bytes} of ${whole}`);
      for (const id of made.types) {
        const has = placesOf(to, id);
        for (const [place, at] of placesOf(PACKAGE, id)) {
          assert.equal(has.get(place), at, `${type}: ${id} asks for ${place}`);
          assert.ok(fs.existsSync(path.join(to, PAGES, at)), `${type}: ${at} (${place}) is not there`);
        }
        assert.deepEqual(files(path.join(to, 'vendor', 'artifact-types', id)), files(path.join(PACKAGE, 'vendor', 'artifact-types', id)));
      }
      const used = new Set(Object.values(pageFiles(to).moved));
      for (const f of files(path.join(to, PAGES)).filter(f => f.startsWith('shared/'))) assert.ok(used.has(f), `${type}: nobody asks for ${f}`);
      for (const id of made.left) assert.deepEqual(files(path.join(to, 'vendor', 'artifact-types', id)), ['artifact-type.json']);
      fs.rmSync(to, { recursive: true, force: true });
    }
  });
});

const noBrowser = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
/** A sample of each type, in test-artifacts/. */
const SAMPLES = {
  docs: 'docs/review',
  sheets: 'sheets/sales',
  whiteboard: 'whiteboard/pages',
  slides: 'slides/ferry',
  design: 'design/sections',
  'design-system': 'design-system/tidepool',
  data: 'data/crossings',
};

describe('an app that carries a runtime with some types', { skip: skip || noBrowser }, () => {
  const ctx = { made: {} };

  /** Starts the app's runtime as `createHarness` does for one its installer replaces in place. */
  async function start() {
    const { version, types } = runtimeInfo(ctx.runtime);
    const state = await ensureDaemon({ home: ctx.home, own: { dir: ctx.runtime, version, copy: true }, env: ctx.env, timeoutMs: 30000 });
    assert.deepEqual(state.types, types);
    return state;
  }
  async function adopt(type) {
    const folder = path.join(ctx.workspace, type);
    if (type === 'page') {
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'index.html'), samplePage('garden'));
    } else fs.cpSync(path.join(repoRoot, 'test-artifacts', SAMPLES[type]), folder, { recursive: true });
    const said = await command(ctx.runtime, ['artifact', JSON.stringify({ action: 'adopt', folder, type_url: `open-artifacts://type/${type}` })], ctx.env);
    assert.equal(said.code, 0, said.stderr || said.stdout);
    ctx.made[type] = /art_[0-9a-z]+/.exec(said.stdout)?.[0];
    assert.ok(ctx.made[type], said.stdout);
  }
  /** Opens the artifact of `type` in the Shell; its page is drawn, and nothing it asked for was missing. */
  async function opens(type) {
    const page = await ctx.browser.load(`${ctx.daemon.url}/a/${ctx.made[type]}`, { ready: "!!document.querySelector('iframe')" });
    const drawn = "location.pathname !== '/' && window !== top && (() => { const r = document.getElementById('root') ?? document.body; return !!r && r.childElementCount > 0 && r.getBoundingClientRect().height > 100 && document.fonts.status === 'loaded' && [...document.querySelectorAll('*')].length > 40; })()";
    assert.ok(await until(async () => (await page.evaluateFrames(drawn)).values.includes(true), 30000, 200), `${type}: its page is not drawn; ${page.problems.join('\n')}`);
    // What a page asks for after it is drawn (fonts, workers, an engine).
    await new Promise(done => setTimeout(done, 1500));
    await shots(page, `runtime-pack-${type}.png`);
    assert.deepEqual(page.problems, [], type);
    await page.close();
  }

  before(async () => {
    ctx.root = tmpDir('runtime-pack');
    ctx.home = path.join(ctx.root, 'home');
    ctx.workspace = path.join(ctx.root, 'work');
    ctx.runtime = path.join(ctx.root, 'app', 'resources', 'open-artifacts');
    fs.mkdirSync(ctx.workspace, { recursive: true });
    ctx.env = {
      ...process.env,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_PORT: '0',
      OPEN_ARTIFACTS_REGISTRY: 'http://127.0.0.1:9/',
      OPEN_ARTIFACTS_RUNTIME_UPDATE: 'off',
    };
    ctx.browser = await launch();
  }, T);
  after(async () => {
    await ctx.browser?.close();
    // Never without a home: that would be the person's own.
    if (ctx.home) await stopDaemon({ home: ctx.home });
  });

  it('opens an artifact of each type it has, and says why not one of another type', T, async () => {
    await pack(ctx.runtime, '--types', 'docs,sheets,whiteboard');
    declareHost(ctx.home, 'my-app', { title: 'My App' });
    ctx.daemon = await start();
    for (const type of ['docs', 'sheets', 'whiteboard']) {
      await adopt(type);
      await opens(type);
    }
    const said = await command(ctx.runtime, ['artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Deck' })], ctx.env);
    assert.match(`${said.stdout}\n${said.stderr}`, /My App was packaged without slides artifacts/);
    // The catalog an agent chooses from has what there is.
    const catalog = await command(ctx.runtime, ['artifact', JSON.stringify({ action: 'quickstart', intent: 'something about our trip' })], ctx.env);
    assert.equal(catalog.code, 0, catalog.stderr);
    assert.match(catalog.stdout, /whiteboard/);
    for (const id of ['slides', 'motion', 'data']) assert.ok(!new RegExp(`open-artifacts://type/${id}\\b|^\\W*${id}\\b`, 'm').test(catalog.stdout), `${id}: ${catalog.stdout}`);
  });

  it('the next version of the app has more types: the same Open Artifacts starts again with them', T, async () => {
    const before = ctx.daemon;
    await pack(ctx.runtime, '--add', 'slides,design,data,page');
    ctx.daemon = await start();
    assert.notEqual(ctx.daemon.pid, before.pid);
    assert.equal(ctx.daemon.version, before.version);
    await opens('docs');
    for (const type of ['slides', 'design', 'design-system', 'data', 'page']) {
      await adopt(type);
      await opens(type);
    }
    const refused = await postJson(`${ctx.daemon.url}/api/open-artifacts.artifacts.create`, { type: 'motion', title: 'Film' });
    assert.match(await refused.text(), /My App was packaged without motion artifacts/);
    // Each list has a copy of its own, so the first daemon's folder was not replaced under it.
    const names = fs.readdirSync(path.join(ctx.home, 'runtime')).filter(name => !name.startsWith('.'));
    assert.deepEqual(names.sort(), [before, ctx.daemon].map(d => runtimeFolderName(d.version, d.types)).sort());
  });

  it('a later version of the app has fewer types: what was made with the others stays, and its page says why it does not open', T, async () => {
    const deck = path.join(ctx.workspace, 'slides');
    const list = () => files(deck).filter(f => !f.startsWith('_agent/'));
    const had = list();
    await stopDaemon({ home: ctx.home });
    await pack(ctx.runtime, '--types', 'docs');
    ctx.daemon = await start();
    const page = await ctx.browser.load(`${ctx.daemon.url}/a/${ctx.made.slides}`, { ready: "/packaged without/.test(document.body.innerText)" });
    assert.match(await page.evaluate('document.body.innerText'), /My App was packaged without slides artifacts/);
    await shots(page, 'runtime-pack-left-out.png');
    await page.close();
    assert.deepEqual(list(), had);
    await opens('docs');
  });
});
