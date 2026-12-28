// A local copy of an artifact shared to the web, open in Chrome: a real daemon (`open-artifacts daemon run`, from source,
// a temporary OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Slides type, against the fake share service
// (`lib/fake-share-server.mjs`): nothing reaches the real one.
//
// The deck is shared the way a person shares it (`open-artifacts account login`, `open-artifacts share <id> --yes`) and
// copied with `open-artifacts import <copy link>`, so the copy is made from what the daemon itself uploaded.
//
//  (d) The copy opens in Chrome: the slide shows in the Shell (skipped without a browser).
//
// The other cases, (a)-(c) and (e) (the copy's files byte for byte, how they are read, `--folder`, `Artifact {action:
// "import"}` over `/mcp`, copies turned off, sharing stopped), need no browser:
// packages/daemon/test/share-copy-cli.test.ts.
//
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const slide = text => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const idOf = url => url.slice('open-artifacts://artifact/'.length);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe('making a local copy of an artifact shared to the web', { skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : skipFor('slides') }, () => {
  const ctx = {};

  before(async () => {
    ctx.fake = await startFakeShareServer({ autoApprove: true });
    const root = tmpDir('share-copy');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
    // The share service is the fake: never the official one.
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ share: { endpoint: ctx.fake.origin } }, null, 2));
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    const call = async args => {
      const response = await fetch(`${ctx.state.url}/api/open-artifacts.tools.call`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.state.token}` }, body: JSON.stringify({ name: 'Artifact', arguments: args, caller: { harness: 'dsh', session: 'copy-1', workspace: ctx.workspace } }) });
      const result = await response.json();
      assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };

    // The deck to share, with a slide of its own.
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Quarterly deck', open: 'never' });
    // Opening it starts the type's server, which writes the deck's first files.
    await call({ action: 'open', url: made.url });
    const deckFile = path.join(made.root, 'project', 'deck.json');
    assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
    const json = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
    await call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide('Quarter in review'), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
    await cli(['account', 'login']);
    await cli(['share', idOf(made.url), '--yes']);
    const [share] = ctx.fake.shares.values();
    ctx.copy = JSON.parse(await cli(['import', `${ctx.fake.meta.share_origin}/a/${share.id}/copy`]));
  });

  after(async () => {
    await ctx.browser?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.fake?.close();
    removeTmp(ctx.root);
  });

  /** The command line, as the person runs it in a terminal of their own: what it printed, once it ended well. */
  const cli = async args => (await promisify(execFile)(process.execPath, [CLI, ...args], { env: ctx.env, cwd: ctx.workspace, timeout: 60000 })).stdout;

  it('(d) the copy opens in the Shell: its slide shows', T, async () => {
    ctx.browser = await launch({ width: 1200, height: 800 });
    const page = await ctx.browser.load(`${ctx.state.url}/a/${ctx.copy.id}`, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    const heading = `document.querySelector('[data-open-artifacts-mode="edit"] h1')?.textContent ?? undefined`;
    let text;
    const shown = await until(async () => (text = (await page.evaluateAll(heading).catch(() => [])).find(v => v)), 20000);
    assert.ok(shown, `the slide did not show: ${await page.evaluate('document.body.innerText')} | ${JSON.stringify(await page.evaluateAll('location.href').catch(() => []))}`);
    assert.equal(text, 'Quarter in review');
  });
});
