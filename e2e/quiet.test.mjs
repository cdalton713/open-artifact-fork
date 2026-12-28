// The suites open nothing on the screen of the person who runs them, and neither does the product when it is told not
// to (OPEN_ARTIFACTS_BROWSER=none). Every path that opens a page in the computer's browser is run with the system's
// opener stood in for (lib/opener/, first on PATH), which writes down what it was asked to open. No browser. Not on
// Windows, whose opener is part of cmd. Needs `npm run build`; skipped, and says why, otherwise.
//
//  (a) With the variable unset, each of the three asks the opener for exactly its page: `Artifact {action: "open"}` for
//      an app whose profile opens the browser (claude-code), the launcher's `open <url> --browser` for one with no
//      profile (as Grok Bot's rules tell it to), and a type's own `cli.mjs open <folder> --browser`.
//  (b) With `none`, the same three open nothing and give the link instead: `opened: false`, the view_url, and what to
//      do with it.
//  (c) A suite whose code opens something all the same fails as it ends, although its cases passed, and names the link.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cli, run } from './lib/cli.mjs';
import { alive, until } from './lib/http.mjs';
import { OPENER_DIR, openedLinks } from './lib/no-browser.mjs';
import { writeNoteType } from './lib/sample-pages.mjs';
import { e2eRoot, install, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const LAUNCHER = path.join(repoRoot, 'skills', 'open-artifacts', 'scripts', 'open-artifacts.mjs');
const OPENER = process.platform === 'darwin' ? 'open' : 'xdg-open';
const T = { timeout: 120000 };
const skip = process.platform === 'win32' ? 'nothing can stand in for the opener of Windows' : skipFor('docs');

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

describe('nothing opens on the person\u2019s screen', { skip }, () => {
  const ctx = { homes: [] };

  before(() => {
    ctx.root = tmpDir('quiet');
    ctx.types = path.join(ctx.root, 'types');
    writeNoteType(ctx.types, 'trip');
    ctx.docs = install(typePath('docs'), 'quiet-docs');
  });

  after(async () => {
    for (const home of ctx.homes) {
      try {
        const { pid } = JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8'));
        if (pid && alive(pid)) {
          process.kill(pid, 'SIGTERM');
          await until(() => !alive(pid), 10000);
        }
      } catch {}
    }
    removeTmp();
  });

  /**
   * Opens a page by each of the three, on a daemon of its own with OPEN_ARTIFACTS_BROWSER set to `browser`: what each
   * answered, the page each was for, and `opened`, what the opener is asked for from then on.
   */
  async function openAll(name, browser) {
    const root = path.join(ctx.root, name);
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'work');
    const log = path.join(root, 'opened.log');
    fs.mkdirSync(workspace, { recursive: true });
    ctx.homes.push(home);
    const env = {
      ...process.env,
      // A screen, on Linux, where a computer without one opens nothing anyway.
      DISPLAY: ':0',
      HOME: root,
      OPEN_ARTIFACTS_HOME: home,
      OPEN_ARTIFACTS_USER_TYPES: ctx.types,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_PORT: String(await freePort()),
      OPEN_ARTIFACTS_IDLE_MS: '0',
      OPEN_ARTIFACTS_BROWSER: browser,
      OA_E2E_OPENED: log,
    };
    const as = (harness, args) => run(LAUNCHER, args, { cwd: workspace, env: { ...env, OPEN_ARTIFACTS_HARNESS: harness, OPEN_ARTIFACTS_SESSION: 'quiet-1' }, timeout: 60000 });
    const answer = async (harness, args) => {
      const r = await as(harness, args);
      assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr || r.stdout}`);
      return r.json;
    };
    const make = (harness, title) => answer(harness, ['artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/note', title, open: 'never' })]);
    const byTool = await make('claude-code', 'Opened by the tool');
    const byFlag = await make('my-app', 'Opened by the flag');
    assert.deepEqual(openedLinks(log), [], 'making them opened nothing');
    const tool = await answer('claude-code', ['artifact', JSON.stringify({ action: 'open', url: byTool.url })]);
    const flag = await answer('my-app', ['open', byFlag.url, '--browser']);
    const type = await cli(ctx.docs.dir, { HOME: root, OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'), OPEN_ARTIFACTS_BROWSER: browser }).run(['open', path.join(root, 'doc'), '--type', 'docs', '--browser'], { env: { DISPLAY: ':0', OA_E2E_OPENED: log } });
    assert.equal(type.code, 0, type.stderr);
    return { tool, flag, link: type.stdout.trim(), views: [byTool.view_url, byFlag.view_url], env, opened: () => openedLinks(log) };
  }

  it('(a) asked to, each opens its page', T, async () => {
    const { tool, flag, link, views, opened } = await openAll('on', '');
    assert.deepEqual(tool, { opened: true, view_url: views[0], opened_in: 'browser' });
    assert.deepEqual(flag, { opened: true, view_url: views[1], opened_in: 'system browser' });
    assert.match(link, /^http:\/\//);
    assert.ok(await until(() => opened().length >= 3, 10000), `the opener was asked for ${JSON.stringify(opened())}`);
    assert.deepEqual(opened().sort(), [...views, link].sort());
  });

  it('(b) with OPEN_ARTIFACTS_BROWSER=none none does, and each gives the link', T, async () => {
    const { tool, flag, link, views, env, opened } = await openAll('off', 'none');
    const next = 'Give the person this link to open it in a browser.';
    assert.deepEqual(tool, { opened: false, view_url: views[0], next });
    assert.deepEqual(flag, { opened: false, view_url: views[1], next });
    assert.match(link, /^http:\/\//);
    // One more, from here: once it is written down, an earlier one would be too.
    spawn(OPENER, ['last'], { env, stdio: 'ignore' });
    assert.ok(await until(() => opened().includes('last'), 10000), `${OPENER} is not the stand-in of ${OPENER_DIR}`);
    assert.deepEqual(opened(), ['last']);
  });

  it('(c) a suite that opens something fails and names it', T, () => {
    const suite = path.join(ctx.root, 'opens.test.mjs');
    const lib = name => JSON.stringify(new URL(`lib/${name}`, `file://${e2eRoot}/`).href);
    const write = link => fs.writeFileSync(suite, `
      import assert from 'node:assert/strict';
      import { spawnSync } from 'node:child_process';
      import { it } from 'node:test';
      import ${lib('target.mjs')};
      it('passes', () => {
        assert.deepEqual([process.env.OPEN_ARTIFACTS_BROWSER, process.env.OPEN_ARTIFACTS_DESKTOP_LAUNCH], ['none', 'off']);
        ${link ? `assert.equal(spawnSync(${JSON.stringify(OPENER)}, [${JSON.stringify(link)}]).status, 0);` : ''}
      });
    `);
    const env = { ...process.env, OPEN_ARTIFACTS_BROWSER: '', OPEN_ARTIFACTS_DESKTOP_LAUNCH: '' };
    for (const name of ['OA_E2E_OPENED', 'NODE_TEST_CONTEXT']) delete env[name];
    const start = () => spawnSync(process.execPath, [suite], { env, encoding: 'utf8', timeout: 60000 });
    write(null);
    const quiet = start();
    assert.equal(quiet.status, 0, quiet.stdout + quiet.stderr);
    write('http://127.0.0.1:9/a/art_example');
    const loud = start();
    assert.equal(loud.status, 1, loud.stdout + loud.stderr);
    assert.match(loud.stdout, /pass 1\b/, 'its case passed');
    assert.ok(loud.stderr.includes('would have opened on the screen of the person running it:\n  http://127.0.0.1:9/a/art_example\n'), loud.stderr);
  });
});
