// Making and sharing a template on the home page, in Chrome, against a daemon from source in its own temporary home, with
// a stand-in for GitHub. Templates' "Make your own template" opens Make a template (Copy prompt off until a sentence is
// written; the prompt holds the sentence, `/open-artifacts new-template` and the guide's address; "Set it up myself" opens
// the New type form on a built-in type, whose head line comes back). Settings → Types: Export on the person's own template
// downloads `<id>-<version>.zip` holding its folder, none on a built-in type; one that fails the share check shows what it
// lacks and the prompt that fixes it. Its details in Templates export it too. "Install from a file or GitHub…" installs a
// template from its GitHub folder.
//
// The command line (`types pack`, `types install` of a folder, a zip or a GitHub folder, `types update`) is checked
// without a browser in packages/daemon/test/template-sharing.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { filesIn, nextDownload, zipNames } from './lib/downloads.mjs';
import { fakeGitHub } from './lib/fake-github.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const BIN = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');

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

/** One computer under `root`, its GitHub the stand-in; agent session variables are left out (the person's terminal). */
async function computer(root, github) {
  const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
  const agents = [...agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]).keys()];
  const c = { root, home: path.join(root, 'home'), types: path.join(root, 'user-types'), installed: path.join(root, 'installed-types'), workspace: path.join(root, 'home-workspace'), cwd: path.join(root, 'cwd') };
  for (const dir of [c.home, c.types, c.installed, c.workspace, c.cwd]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(c.home, 'settings.json'), JSON.stringify({ homeWorkspace: c.workspace }));
  c.port = await freePort();
  const env = { ...process.env };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', ...agents]) delete env[name];
  Object.assign(env, {
    OPEN_ARTIFACTS_HOME: c.home,
    OPEN_ARTIFACTS_USER_TYPES: c.types,
    OPEN_ARTIFACTS_INSTALLED_TYPES: c.installed,
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
    OPEN_ARTIFACTS_PORT: String(c.port),
    OPEN_ARTIFACTS_IDLE_MS: '0',
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${await freePort()}`,
    OPEN_ARTIFACTS_GITHUB_API: `${github}/api`,
    OPEN_ARTIFACTS_GITHUB_RAW: `${github}/raw`,
  });
  c.env = env;
  return c;
}

async function startDaemon(c) {
  c.child = spawn(process.execPath, [BIN, 'daemon', 'run', '--port', String(c.port)], { cwd: c.cwd, env: c.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  c.child.stderr.on('data', chunk => (stderr += chunk));
  const end = Date.now() + 30000;
  for (;;) {
    try {
      c.state = JSON.parse(fs.readFileSync(path.join(c.home, 'daemon.json'), 'utf8'));
      const r = await fetch(`${c.state.url}/api/open-artifacts.types`, { headers: { Authorization: `Bearer ${c.state.token}` } });
      if (r.ok) return;
    } catch {}
    if (c.child.exitCode !== null || Date.now() > end) throw new Error(`the daemon of ${c.root} did not start: ${stderr}`);
    await new Promise(done => setTimeout(done, 100));
  }
}

function stopDaemon(c) {
  if (!c?.child || c.child.exitCode !== null) return Promise.resolve();
  return new Promise(done => {
    c.child.once('exit', done);
    c.child.kill('SIGTERM');
    setTimeout(() => (c.child.kill('SIGKILL'), done()), 5000).unref();
  });
}

/** A template on docs at `dir` that passes the share check, with `extra` files. */
function writeTemplate(dir, id, { name, extra = {} }) {
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('artifact-type.json', `${JSON.stringify({ slug: id, uid: randomUUID(), name, title: name, description: 'A weekly note.', version: '0.1.0', skill: 'SKILL.md', base: 'docs', intents: ['weekly note'], when: 'The person asks for a weekly note.', engines: { openArtifacts: '>=1' }, license: 'MIT', author: { name: 'Test' } }, null, 2)}\n`);
  write('SKILL.md', `---\nname: ${id}\ndescription: A weekly note.\n---\n\n# ${name}\n\n## Flow\n\n1. Ask for the week.\n`);
  write('starter/doc.md', '# This week\n\n- \n');
  for (const [file, text] of Object.entries(extra)) write(file, text);
}

describe('templates on the home page', { skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : !fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html')) ? 'the home page is not built (npm run build)' : false }, () => {
  const ctx = {};
  const shots = screenshots();
  // The not-ready export answers 422: expected, and said on the page.
  const IGNORE = [/favicon\.ico/, /HTTP 422: .*open-artifacts\.types\.pack/];
  const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  /** A real click in the middle of the element `selector`, once it is there and has stopped moving. */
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
  const row = id => `[data-type-id=${JSON.stringify(id)}]`;

  before(async () => {
    ctx.gh = fakeGitHub();
    const github = await ctx.gh.listen();
    ctx.c = await computer(tmpDir('template-sharing-page'), github);
    writeTemplate(path.join(ctx.c.types, 'weekly-note'), 'weekly-note', { name: 'Weekly note' });
    writeTemplate(path.join(ctx.c.types, 'script-note'), 'script-note', { name: 'Script note', extra: { 'scripts/run.sh': 'echo hi\n' } });
    const repo = path.join(ctx.c.root, 'repos', 'templates');
    writeTemplate(path.join(repo, 'podcast-digest'), 'podcast-digest', { name: 'Podcast digest' });
    ctx.gh.push('jim/templates', repo);
    // The official marketplace (in the settings by default), with nothing in it.
    const official = path.join(ctx.c.root, 'repos', 'official');
    fs.mkdirSync(official, { recursive: true });
    fs.writeFileSync(path.join(official, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'open-artifacts', title: 'Open Artifacts', entries: [] }));
    ctx.gh.push('openartifactsai/open-artifacts-templates', official);
    await startDaemon(ctx.c);
    ctx.downloads = path.join(ctx.c.root, 'downloads');
    fs.mkdirSync(ctx.downloads, { recursive: true });
    ctx.browser = await launch({ width: 1200, height: 900 });
    await ctx.browser.downloadsTo(ctx.downloads);
  });

  after(async () => {
    await ctx.browser?.close();
    await stopDaemon(ctx.c);
    await ctx.gh.close();
    removeTmp();
  });

  it('Make your own template: a sentence becomes the prompt for the agent; the form is one click away', T, async () => {
    const page = await ctx.browser.load(`${ctx.c.state.url}/#templates`, { ready: "!!document.querySelector('[data-testid=gallery-make-own]')", ignore: IGNORE });
    try {
      await clickOn(page, '[data-testid=gallery-make-own]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=make-template-dialog]')", 5000));
      assert.equal(await page.evaluate("document.querySelector('[data-testid=make-template-copy]').disabled"), true, 'Copy prompt is off before a sentence');
      assert.equal(await page.evaluate("document.activeElement?.dataset.testid"), 'make-template-what', 'the sentence field has the focus');
      await page.type('Turn a podcast transcript into a two-part digest.');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=make-template-copy]').disabled === false", 5000));
      const prompt = await text(page, '[data-testid=make-template-prompt]');
      assert.ok(prompt.startsWith('Make me an Open Artifacts template: Turn a podcast transcript into a two-part digest.'), prompt);
      assert.match(prompt, /\/open-artifacts new-template/);
      assert.match(prompt, /reference\/new-template\.md/);
      assert.match(prompt, /https:\/\/open-artifacts\.ai\/llms\/skills\/open-artifacts\/reference\/new-template\.md/);
      assert.match(prompt, /types check <id> --for-share/);
      if (shots) await shots(page, 'make-template');

      await clickOn(page, '[data-testid=make-template-form]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=new-type-form]') && !document.querySelector('[data-testid=make-template-dialog]')", 5000), 'the form did not open');
      assert.ok(await page.evaluate("!!document.querySelector('[data-testid=new-type-base]')"), 'the form is on a built-in type');
      await clickOn(page, '[data-testid=new-type-describe] button');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=make-template-dialog]')", 5000), 'the head line did not come back to the sentence');
    } finally {
      await page.close();
    }
  });

  it('Settings → Types: Export downloads the template as <id>-<version>.zip; a built-in type has none', T, async () => {
    const page = await ctx.browser.load(`${ctx.c.state.url}/#settings/types`, { ready: `!!document.querySelector('${row('weekly-note')}')`, ignore: IGNORE });
    try {
      assert.ok(await page.evaluate(`!!document.querySelector('${row('weekly-note')} [data-testid=type-export]')`), 'no Export on the template');
      assert.equal(await page.evaluate(`!!document.querySelector('${row('slides')} [data-testid=type-export]')`), false, 'Export on a built-in type');
      const seen = filesIn(ctx.downloads);
      await clickOn(page, `${row('weekly-note')} [data-testid=type-export]`);
      const got = await nextDownload(ctx.downloads, seen, 20000);
      assert.ok(got, 'nothing was downloaded');
      assert.equal(got.name, 'weekly-note-0.1.0.zip');
      assert.ok(zipNames(got.bytes).includes('weekly-note/artifact-type.json'), zipNames(got.bytes).join(', '));
      assert.ok(await page.waitFor("[...document.querySelectorAll('[role=status]')].some(e => e.textContent.includes('weekly-note-0.1.0.zip'))", 5000), 'it does not say what was downloaded');
    } finally {
      await page.close();
    }
  });

  it('Export of a template that fails the share check shows what it lacks and the prompt that fixes it, and downloads nothing', T, async () => {
    const page = await ctx.browser.load(`${ctx.c.state.url}/#settings/types`, { ready: `!!document.querySelector('${row('script-note')}')`, ignore: IGNORE });
    try {
      const seen = filesIn(ctx.downloads);
      await clickOn(page, `${row('script-note')} [data-testid=type-export]`);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=type-export-not-ready]')", 10000), 'no dialog');
      assert.match(await text(page, '[data-testid=type-export-problems]'), /scripts/);
      assert.match(await text(page, '[data-testid=type-export-fix-prompt]'), /open-artifacts types check script-note --for-share/);
      if (shots) await shots(page, 'export-not-ready');
      assert.equal(await nextDownload(ctx.downloads, seen, 2000), null, 'something was downloaded');
    } finally {
      await page.close();
    }
  });

  it('a template’s details in Templates export it too', T, async () => {
    const card = '[data-gallery-card="local:weekly-note"]';
    const page = await ctx.browser.load(`${ctx.c.state.url}/#templates`, { ready: `!!document.querySelector('${card}')`, ignore: IGNORE });
    try {
      await clickOn(page, `${card} .oa-gcard-open`);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=gallery-export]')", 10000), `no Export in the details: ${await text(page, '[data-testid=gallery-detail]')}`);
      const seen = filesIn(ctx.downloads);
      await clickOn(page, '[data-testid=gallery-export]');
      const got = await nextDownload(ctx.downloads, seen, 20000);
      assert.ok(got, 'nothing was downloaded');
      assert.match(got.name, /^weekly-note-0\.1\.0( \(\d+\))?\.zip$/);
    } finally {
      await page.close();
    }
  });

  it('Install from a file or GitHub… installs a template from its GitHub folder', T, async () => {
    const page = await ctx.browser.load(`${ctx.c.state.url}/#templates`, { ready: "!!document.querySelector('[data-testid=gallery-install-file]')", ignore: IGNORE });
    try {
      await clickOn(page, '[data-testid=gallery-install-file]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=install-type-form]')", 5000));
      await clickOn(page, '[data-testid=install-type-form] input[name=url]');
      await page.type('jim/templates/podcast-digest');
      await clickOn(page, '[data-testid=install-type-form] button[type=submit]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=type-install-confirm]')", 20000), `not read: ${await text(page, '[data-testid=install-type-dialog]')}`);
      assert.match(await text(page, '[data-testid=install-type-dialog]'), /github:jim\/templates\/podcast-digest/);
      await clickOn(page, '[data-testid=type-install-confirm]');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=install-type-dialog]')", 20000), `not installed: ${await text(page, '[data-testid=install-type-dialog]')}`);
      assert.ok(fs.existsSync(path.join(ctx.c.installed, 'podcast-digest', 'artifact-type.json')));
      const index = JSON.parse(fs.readFileSync(path.join(ctx.c.home, 'types.json'), 'utf8'));
      assert.equal(index.types['podcast-digest'].source, 'github:jim/templates/podcast-digest');
    } finally {
      await page.close();
    }
  });
});
