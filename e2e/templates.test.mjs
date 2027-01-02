// What someone else's templates make, in Chrome: a daemon from source (its own process, with its own temporary home, types
// folders, home workspace and port) with two templates installed from their folders. An artifact made with the one on
// Slides opens in the slides editor with the starter's slides. A page made with the one on Page, which declares one
// origin, runs restricted: Chrome stops it (Content-Security-Policy) from reaching another origin; once `open-artifacts
// unrestrict` has lifted that, the page reaches out as the person's own pages do.
//
// The command line (`types new --base`, `check --for-share`, `pack`, `install`, `unrestrict`), and what the artifact's
// record, folder and instructions say of the template, are checked without a browser in
// packages/daemon/test/templates-cli.test.ts.
//
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const BIN = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const DECK = path.join(repoRoot, 'test-artifacts', 'slides', 'locks');
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";
const DECLARED = 'https://declared.invalid';
const UNDECLARED = 'https://undeclared.invalid';

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  for (const ui of ['shell', 'home']) {
    if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', ui, 'index.html'))) return `the ${ui} page is not built (npm run build)`;
  }
  if (!fs.existsSync(path.join(repoRoot, 'artifact-types', 'slides', 'scripts', 'cli.mjs'))) return 'the slides type is not built (npm run build)';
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

/** The environment of one computer: everything it writes is under `root`. Agent session variables are left out (this is the person's terminal). */
async function computer(root, agentVariables) {
  const c = { root, home: path.join(root, 'home'), types: path.join(root, 'user-types'), installed: path.join(root, 'installed-types'), workspace: path.join(root, 'home-workspace'), cwd: path.join(root, 'cwd') };
  for (const dir of [c.home, c.types, c.installed, c.workspace, c.cwd]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(c.home, 'settings.json'), JSON.stringify({ homeWorkspace: c.workspace }));
  c.port = await freePort();
  const env = { ...process.env };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', ...agentVariables]) delete env[name];
  Object.assign(env, {
    OPEN_ARTIFACTS_HOME: c.home,
    OPEN_ARTIFACTS_USER_TYPES: c.types,
    OPEN_ARTIFACTS_INSTALLED_TYPES: c.installed,
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
    OPEN_ARTIFACTS_PORT: String(c.port),
    OPEN_ARTIFACTS_IDLE_MS: '0',
    OPEN_ARTIFACTS_BROWSER: 'none',
  });
  c.env = env;
  return c;
}

/** Starts `c`'s daemon (`open-artifacts daemon run`) and waits for its daemon.json. */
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

/** `open-artifacts …` from source as the person of `c`; it has to work. */
const cli = (c, ...args) => promisify(execFile)(process.execPath, [BIN, ...args], { cwd: c.cwd, env: c.env, timeout: 90000 });
const call = async (c, name, body) => {
  const r = await fetch(`${c.state.url}/api/open-artifacts.${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.state.token}` }, body: JSON.stringify(body) });
  return r.json();
};
const tool = async (c, args) => {
  const out = await call(c, 'tools.call', { name: 'Artifact', arguments: args, caller: { harness: 'dsh', session: 'e2e-templates', workspace: c.workspace } });
  assert.equal(out.error, undefined, JSON.stringify(out.error));
  return out;
};

/** A template at `dir`: its manifest, its SKILL.md and an empty starter/. */
function writeTemplate(dir, { slug, name, base, ...extra }) {
  fs.mkdirSync(path.join(dir, 'starter'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), JSON.stringify({ slug, uid: randomUUID(), name, title: name, description: `${name}, a template.`, version: '0.1.0', skill: 'SKILL.md', base, intents: [slug], engines: { openArtifacts: '>=1' }, ...extra }));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: ${name}, a template.\n---\n\n# ${name}\n`);
}

/** The page's probe: which of the two origins its policy stopped (`securitypolicyviolation`, connect-src). */
const PROBE = `new Promise(resolve => {
  const seen = [];
  document.addEventListener('securitypolicyviolation', e => seen.push({ uri: e.blockedURI, directive: e.effectiveDirective }));
  Promise.allSettled([fetch(${JSON.stringify(`${UNDECLARED}/x`)}), fetch(${JSON.stringify(`${DECLARED}/x`)})]).then(() => setTimeout(() => resolve(seen), 300));
})`;

describe("what someone else's templates make", { skip: skip() }, () => {
  const ctx = {};
  const idOf = url => url.split('/').pop();
  const inPage = async (page, expression) => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);

  before(async () => {
    const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
    const agents = [...agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]).keys()];
    ctx.c = await computer(tmpDir('templates'), agents);
    // Someone else's templates: a deck as the starter of one, a page of the other.
    const shared = path.join(ctx.c.root, 'shared');
    writeTemplate(path.join(shared, 'deck-kit'), { slug: 'deck-kit', name: 'Deck kit', base: 'slides' });
    // Opening the fixture locally can leave editor history and a library marker beside the deck.
    fs.cpSync(path.join(DECK, 'project'), path.join(shared, 'deck-kit', 'starter', 'project'), { recursive: true });
    writeTemplate(path.join(shared, 'page-kit'), { slug: 'page-kit', name: 'Page kit', base: 'page', openArtifacts: { network: [DECLARED], capabilities: ['db'] } });
    fs.writeFileSync(path.join(shared, 'page-kit', 'starter', 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Kit page</title></head><body><p id="kit">kit</p></body></html>\n');
    await startDaemon(ctx.c);
    for (const id of ['deck-kit', 'page-kit']) await cli(ctx.c, 'types', 'install', path.join(shared, id), '--yes');
    ctx.browser = await launch({ width: 1200, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    await stopDaemon(ctx.c);
    removeTmp();
  });

  it("quickstart for a template names what its base type can be asked, not that it has no actions", T, async () => {
    // A template has no page of its own: what its artifacts are checked and looked at with is its base type's.
    const deck = String((await tool(ctx.c, { action: 'quickstart', type: 'deck-kit', intent: 'a review deck' })).steps);
    assert.match(deck, /name: "check"/);
    assert.match(deck, /name: "snapshot"/);
    const page = String((await tool(ctx.c, { action: 'quickstart', type: 'page-kit', intent: 'a kit page' })).steps);
    assert.match(page, /has no `check` action/);
    assert.match(page, /name: "snapshot"/);
    for (const steps of [deck, page]) assert.doesNotMatch(steps, /has no actions/);
  });

  it("an artifact made with the template on Slides opens in the slides editor with the starter's slides", T, async () => {
    const made = await tool(ctx.c, { action: 'publish', type_url: 'open-artifacts://type/deck-kit', title: 'Q3 review', open: 'never' });
    // The Shell opens it in the slides editor, with the starter's two slides.
    const rail = '[data-open-artifacts-thumbs] [data-slide-index]';
    const page = await ctx.browser.load(`${ctx.c.state.url}/a/${idOf(made.url)}`, { ready: `document.querySelectorAll('${rail}').length === 2`, timeout: 45000, ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      assert.ok(await page.waitFor(`document.querySelector('[data-open-artifacts-mode="edit"][data-open-artifacts-slide="elements"]')`, 10000), 'the first slide on the stage');
    } finally {
      await page.close();
    }
  });

  it("a page made with someone else's page template reaches only its origin until the person lifts it", T, async () => {
    const made = await tool(ctx.c, { action: 'publish', type_url: 'open-artifacts://type/page-kit', title: 'Kit page', open: 'never' });
    const id = idOf(made.url);

    const probe = async () => {
      const page = await ctx.browser.load(`${ctx.c.state.url}/a/${id}`, { ready: `${IN_PAGE} && !!document.getElementById('kit')`, ignore: [/favicon\.ico/, /Content Security Policy|Refused to connect|ERR_NAME_NOT_RESOLVED|Failed to fetch/i] });
      try {
        assert.deepEqual(page.problems, []);
        const seen = await inPage(page, PROBE);
        assert.ok(Array.isArray(seen), 'the probe ran in the page');
        return seen;
      } finally {
        await page.close();
      }
    };
    const restricted = await probe();
    assert.ok(restricted.some(v => v.uri.startsWith(UNDECLARED) && v.directive === 'connect-src'), `the undeclared origin was not blocked: ${JSON.stringify(restricted)}`);
    assert.equal(restricted.some(v => v.uri.startsWith(DECLARED)), false, `the declared origin was blocked: ${JSON.stringify(restricted)}`);

    await cli(ctx.c, 'unrestrict', id);
    const open = await probe();
    assert.equal(open.some(v => v.uri.startsWith(UNDECLARED)), false, `still blocked after it was lifted: ${JSON.stringify(open)}`);
  });
});
