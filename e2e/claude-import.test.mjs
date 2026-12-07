// Making a local copy of a design canvas shared on claude.ai, from its link, on a real daemon (`open-artifacts daemon
// run`, from source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Design type, against a
// fake claude.ai (`lib/fake-claude-server.mjs`): nothing reaches the real one.
//
// The canvas is served the way claude.ai serves one shared publicly: its page names a content origin, whose
// `/_f/current/` redirects to the live version and whose `_files.json` lists Claude's own editor beside the `project/`
// files. It has two artboards (one in a folder), an image note, and three uploads named in its files: one whose id is
// not one of this computer's (`upl_Photo-1`, renamed), one whose id is (32 hex digits, kept), and one the content
// origin no longer has (`gone_1`).
//
//  (a) `open-artifacts import <link with a #page-… fragment>`: a design artifact with the `project/` files and the two
//      uploads in `_blobs/`, the renamed one's references rewritten, nothing of Claude's editor (not even read), the
//      missing upload named in `notes`; no token or cookie was sent; the daemon log has the audit line; its page answers.
//  (b) `Artifact {action: "import"}` over `/mcp`, in a session of an app that shows pages (`createHarness` with `open`):
//      a design artifact owned by the session that opens in the app. An artifact that is not shared publicly
//      (`/_f/current/` answers 403): `not_found` with a fix, and no folder is written.
//  (c) The copy opens in Chrome: the Shell frames the design editor, which draws both artboards with their titles from
//      `canvas.json`, and the uploads load in them (skipped without a browser).
//  (d) A slide deck on claude.ai (`project/deck.json`, no `canvas.json`): `unsupported`, from the tool and the command
//      line; none of its files is read and nothing is written.
//  (e) A Claude doc (its share holds only the Claude Docs viewer, whose `SKILL.md` is named `pages`): `unsupported`,
//      saying its text stays in Claude Docs, with a fix to export its tabs as Word or Markdown and import the files
//      into a doc; of its files only `SKILL.md` is read, and nothing is written.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { startFakeClaudeServer } from './lib/fake-claude-server.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
const sha32 = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 32);

// The uploads: a photo under an id of claude.ai's, a mark under one of ours, and one that is gone.
const PHOTO = png([90, 140, 60], { width: 48, height: 32 });
const PHOTO_ID = sha32(PHOTO);
const MARK_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const MARK = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#c2562b"/></svg>');

/** An artboard in the design type's format, `depth` folders under `project/`. */
const artboard = ({ title, depth = 0, w, h, body }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="${depth ? '../'.repeat(depth) : './'}support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{margin:0}
</style>
</helmet>
<div style="width: ${w}px; height: ${h}px; box-sizing: border-box; padding: 40px; display: flex; flex-direction: column; gap: 16px; background: #fbfbf8; font-family: Georgia, serif">
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {}
</script>
</body>
</html>
`;

/** The canvas's `project/` files, as claude.ai serves them. */
const CANVAS = {
  'project/canvas.json': JSON.stringify({
    v: 3,
    createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
    title: 'Spring Menu Poster',
    launch: { view: 'canvas' },
    pages: [],
    boards: {
      'Main.dc.html': { x: 0, y: 0, w: 640, h: 400, title: 'Poster' },
      'flows/Checkout.dc.html': { x: 720, y: 0, w: 360, h: 400, title: 'Checkout' },
    },
    order: ['Main.dc.html', 'flows/Checkout.dc.html'],
    notes: { photo: { kind: 'image', x: 0, y: 480, w: 96, h: 64, src: '/_blob/upl_Photo-1' } },
    designSystems: [],
  }),
  'project/Main.dc.html': artboard({
    title: 'Spring menu poster',
    w: 640,
    h: 400,
    body: [
      '<h1 id="headline" style="margin: 0; font-size: 44px; color: #2f4f2f">Spring menu</h1>',
      '<img id="photo" src="/_blob/upl_Photo-1" alt="Asparagus on a plate" style="width: 192px; height: 128px; object-fit: cover">',
      `<img id="mark" src="/_blob/${MARK_ID}" alt="The restaurant's mark" style="width: 48px; height: 48px">`,
      '<img id="gone" src="/_blob/gone_1" alt="Last year\'s menu" style="width: 48px; height: 48px">',
    ].join('\n'),
  }),
  'project/flows/Checkout.dc.html': artboard({ title: 'Checkout', depth: 1, w: 360, h: 400, body: '<h2 id="pay" style="margin: 0; font-size: 32px">Pay at the counter</h2>' }),
};

const BLOBS = { 'upl_Photo-1': { bytes: PHOTO, type: 'image/png' }, [MARK_ID]: { bytes: MARK, type: 'image/svg+xml' } };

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

/** Every file of a folder, by its path inside it (forward slashes). */
function filesOf(root) {
  const found = new Map();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
    }
  };
  walk(root);
  return found;
}

/** What the folders hold at their top, where a copy's folder would go (the copies' own servers write inside theirs). */
const footprint = dirs => JSON.stringify(dirs.map(dir => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null)));

describe('making a local copy of a design canvas shared on claude.ai', { skip: skipFor('design') }, () => {
  const ctx = { opened: [] };

  before(async () => {
    ctx.claude = await startFakeClaudeServer();
    ctx.canvas = await ctx.claude.add({ files: CANVAS, blobs: BLOBS });
    const root = tmpDir('claude-import');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    // The person's Open Artifacts folder, where a copy goes when nothing names a folder: this suite's own.
    ctx.homeWorkspace = path.join(root, 'open-artifacts');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, ctx.homeWorkspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('design'), path.join(builtin, 'design'), { recursive: true });
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_HOME_WORKSPACE: ctx.homeWorkspace,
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
    // An app that shows pages itself (`host.open`).
    ctx.host = await createHarness({ harness: 'claude-import-e2e', agentName: 'Copier', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued', open: request => void ctx.opened.push(request) });
    await ctx.host.ready();
    ctx.caller = { session: 'claude-copy-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Copy chat', status: 'idle' });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.claude?.close();
    removeTmp(ctx.root);
  });

  /** The command line, as the person runs it in a terminal of their own. */
  const cli = args =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => (stdout += chunk));
      child.stderr.on('data', chunk => (stderr += chunk));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });

  /** `Artifact` over `/mcp`, as an agent app's MCP client sends it for the attached session. */
  const mcp = async args => {
    const response = await fetch(`${ctx.state.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${ctx.state.token}`,
        'X-Open-Artifacts-Harness': 'claude-import-e2e',
        'X-Open-Artifacts-Session': ctx.caller.session,
        'X-Open-Artifacts-Workspace': encodeURIComponent(ctx.workspace),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args } }),
    });
    const reply = await response.json();
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    return { isError: reply.result.isError === true, result: reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text) };
  };

  /** The requests the fake has had for an artifact since `from`. */
  const asked = (artifact, from = 0) => ctx.claude.requests.slice(from).filter(r => r.artifact === artifact.id);

  /** Where a copy's folder goes: the person's Open Artifacts folder, the session's folder in it, the working folder. */
  const places = () => footprint([ctx.homeWorkspace, ctx.workspace, ...(ctx.copy ? [path.dirname(ctx.copy.root)] : [])]);

  /** The daemon log so far. */
  const daemonLog = () => fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8');

  /** Checks a copy's folder: the canvas's `project/` files and its two uploads, renamed where claude.ai's id is not ours. */
  const assertCopy = (root, id) => {
    const got = filesOf(root);
    const own = [...got.keys()].filter(rel => !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore').sort();
    const want = ['.artifact.json', `_blobs/${MARK_ID}.svg`, `_blobs/${PHOTO_ID}.png`, 'project/Main.dc.html', 'project/canvas.json', 'project/flows/Checkout.dc.html'];
    assert.deepEqual(own, want.sort(), 'the project files and the uploads, nothing of Claude’s editor');
    assert.ok(!fs.existsSync(path.join(root, 'artifact-type')) && !fs.existsSync(path.join(root, 'SKILL.md')) && !fs.existsSync(path.join(root, 'index.html')));
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'design');
    assert.equal(marker.id, id);
    assert.ok(got.get(`_blobs/${PHOTO_ID}.png`).equals(PHOTO), 'the photo, byte for byte');
    assert.ok(got.get(`_blobs/${MARK_ID}.svg`).equals(MARK), 'the mark, byte for byte');
    // The photo's references point at its new id; the mark's and the missing one's are kept as they were.
    const main = got.get('project/Main.dc.html').toString('utf8');
    assert.equal(main, CANVAS['project/Main.dc.html'].replace('/_blob/upl_Photo-1', `/_blob/${PHOTO_ID}`));
    assert.doesNotMatch(main, /upl_Photo/);
    const canvas = JSON.parse(got.get('project/canvas.json').toString('utf8'));
    assert.equal(canvas.notes.photo.src, `/_blob/${PHOTO_ID}`);
    assert.deepEqual(canvas.boards, JSON.parse(CANVAS['project/canvas.json']).boards);
    assert.equal(got.get('project/flows/Checkout.dc.html').toString('utf8'), CANVAS['project/flows/Checkout.dc.html'], 'a file naming no upload, as it was');
  };

  it('(a) open-artifacts import <claude.ai link> makes a design artifact of the canvas', T, async () => {
    const from = ctx.claude.requests.length;
    const run = await cli(['import', ctx.canvas.link]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'design');
    assert.equal(made.title, 'Spring Menu Poster');
    assert.equal(made.copied_from, ctx.canvas.pageUrl, 'the page, without its fragment');
    assert.equal(made.files, 5, 'three project files and two uploads');
    assert.equal(made.notes?.length, 1, JSON.stringify(made.notes));
    assert.match(made.notes[0], /no longer on claude\.ai/);
    assert.match(made.notes[0], /\/_blob\/gone_1/);
    assert.ok(made.root.startsWith(ctx.homeWorkspace), `${made.root} is in the person's Open Artifacts folder`);
    assert.equal(path.basename(made.root), 'spring-menu-poster');
    assertCopy(made.root, made.id);
    ctx.cliCopy = made;

    const seen = asked(ctx.canvas, from);
    const paths = seen.map(r => `${r.at} ${r.path}`);
    const folder = `/_f/${ctx.canvas.version}`;
    assert.deepEqual(paths.filter(p => p.startsWith('page ')), [`page /artifact/${ctx.canvas.id}`], 'the page once, without its fragment');
    for (const want of ['/_f/current/', `${folder}/_files.json`, `${folder}/project/canvas.json`, `${folder}/project/Main.dc.html`, `${folder}/project/flows/Checkout.dc.html`, '/_blob/upl_Photo-1', `/_blob/${MARK_ID}`, '/_blob/gone_1']) {
      assert.ok(paths.includes(`content ${want}`), `${want} was read:\n${paths.join('\n')}`);
    }
    assert.deepEqual(paths.filter(p => /\/(index\.html|SKILL\.md|artifact-type\/)/.test(p)), [], 'Claude’s editor is not read');
    assert.deepEqual(seen.filter(r => r.auth || r.cookie || r.method !== 'GET'), [], 'GETs only, with no token and no cookie');

    const page = await fetch(`${ctx.state.url}/a/${made.id}`);
    assert.equal(page.status, 200);
    assert.ok(daemonLog().includes(`audit: imported ${ctx.canvas.pageUrl} (version ${ctx.canvas.version}) as ${made.id} (design)`), 'the daemon log says what was copied');
  });

  it('(b) Artifact import over /mcp: a design of the session’s, open in the app; not shared publicly: not_found', T, async () => {
    const opened = ctx.opened.length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.canvas.link });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'design');
    assert.equal(result.type_url, 'open-artifacts://type/design');
    assert.equal(result.title, 'Spring Menu Poster');
    assert.equal(result.open, 'now');
    assert.equal(result.copied_from, ctx.canvas.pageUrl);
    assert.match(result.note, /^A copy of .+, made on this computer/);
    assert.ok(result.notes?.some(note => /\/_blob\/gone_1/.test(note)), JSON.stringify(result.notes));
    assert.ok(result.root.startsWith(ctx.homeWorkspace) && result.root !== ctx.cliCopy?.root, `${result.root} is a folder of its own in the person's Open Artifacts folder`);
    assertCopy(result.root, idOf(result.url));
    assert.ok(await until(() => ctx.opened.length > opened, 10000), 'the app was asked to show it');
    const shown = ctx.opened.at(-1);
    assert.equal(shown.url, result.url);
    assert.equal(shown.viewUrl, result.view_url);
    const listed = await ctx.host.call('Artifact', { action: 'list' }, ctx.caller);
    const mine = (listed.artifacts ?? []).find(a => a.url === result.url);
    assert.ok(mine, `the session lists the copy: ${JSON.stringify(listed)}`);
    assert.equal(mine.type, 'design');
    ctx.copy = result;

    // An artifact its owner has not shared publicly: its content origin refuses `/_f/current/`.
    const hidden = await ctx.claude.add({ files: CANVAS, blobs: BLOBS, current: 403 });
    const before = places();
    const from = ctx.claude.requests.length;
    const refused = await mcp({ action: 'import', source: hidden.link });
    assert.equal(refused.isError, true);
    const error = refused.result.error ?? refused.result;
    assert.equal(error.code, 'not_found', JSON.stringify(refused.result));
    assert.match(error.message, /Nothing is shared publicly at /);
    assert.ok(error.message.includes(hidden.pageUrl), error.message);
    assert.match(error.fix, /share it with anyone who has the link/);
    assert.deepEqual(asked(hidden, from).map(r => `${r.at} ${r.path}`), [`page /artifact/${hidden.id}`, 'content /_f/current/'], 'nothing past the refusal is read');
    assert.equal(places(), before, 'no folder is written');
    assert.ok(!daemonLog().includes(`imported ${hidden.pageUrl}`), 'nothing was imported');
  });

  it('(c) the copy opens in the Shell: the design editor draws both artboards and their uploads', { ...T, skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false }, async () => {
    assert.ok(ctx.copy, 'a copy was made');
    ctx.browser = await launch({ width: 1400, height: 900 });
    // The upload claude.ai no longer has is missing in the copy too: its 404 is expected.
    const page = await ctx.browser.load(ctx.copy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/, /\/_blob\/gone_1/] });
    try {
      /** The first defined answer of `expression` in any frame, once there is one. */
      const answer = async (expression, ms = 30000) => {
        let value;
        await until(async () => (value = (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null)) !== undefined, ms);
        return value;
      };
      const boards = await answer(`document.querySelector('[data-board-title]') ? [...document.querySelectorAll('[data-board-title]')].map(e => e.getAttribute('data-board-title')).sort().join() : undefined`);
      assert.equal(boards, 'Main.dc.html,flows/Checkout.dc.html', `the editor shows both artboards: ${await page.evaluate('document.body.innerText')}`);
      const titles = await answer(`document.querySelector('[data-board-title]') ? [...document.querySelectorAll('[data-board-title]')].map(e => e.textContent.trim()).join(' | ') : undefined`);
      assert.match(titles, /Poster/, 'the titles canvas.json gives');
      assert.match(titles, /Checkout/);

      // Each artboard runs in a frame of its own, from the copy's files.
      const inBoard = (file, code) => `(() => { const doc = document.querySelector('iframe[data-board="${file}"]')?.contentDocument; return doc && doc.readyState === 'complete' ? ${code} : undefined; })()`;
      assert.equal(await answer(inBoard('Main.dc.html', `doc.getElementById('headline')?.textContent`)), 'Spring menu');
      assert.equal(await answer(inBoard('flows/Checkout.dc.html', `doc.getElementById('pay')?.textContent`)), 'Pay at the counter');
      // The uploads load from the copy's `_blobs/`: the photo under its new id, the mark under its own.
      const loaded = id => inBoard('Main.dc.html', `(() => { const img = doc.getElementById('${id}'); return img && img.complete && img.naturalWidth ? img.naturalWidth + ' ' + new URL(img.src).pathname : undefined; })()`);
      assert.equal(await answer(loaded('photo')), `48 /_blob/${PHOTO_ID}`);
      assert.equal(await answer(loaded('mark')), `24 /_blob/${MARK_ID}`);
      assert.equal(await answer(inBoard('Main.dc.html', `(() => { const img = doc.getElementById('gone'); return img && img.complete ? img.naturalWidth : undefined; })()`)), 0, 'the missing upload does not load');
      assert.ok([...page.urls].some(u => u.endsWith(`/_blob/${PHOTO_ID}`)), 'the photo was asked for under its new id');
      assert.ok(![...page.urls].some(u => u.includes('upl_Photo')), 'nothing asks for the photo under claude.ai’s id');
      assert.ok(![...page.urls].some(u => u.startsWith(ctx.claude.origin) || u.startsWith(ctx.canvas.frame)), 'nothing is read from claude.ai');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(d) a slide deck on claude.ai is unsupported; nothing is read past its listing, nothing is written', T, async () => {
    const deck = await ctx.claude.add({
      files: {
        'project/deck.json': JSON.stringify({ title: 'Quarterly review', order: ['s1'] }),
        'project/slides/s1.html': '<section class="slide"><h1>Quarter in review</h1></section>\n',
      },
    });
    const before = places();
    const from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: deck.link });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'unsupported', JSON.stringify(result));
    assert.match(error.message, /is a slide deck on claude\.ai, not a design canvas/);
    assert.ok(error.fix, 'it says what to do');
    assert.deepEqual(asked(deck, from).map(r => `${r.at} ${r.path}`), [`page /artifact/${deck.id}`, 'content /_f/current/', `content /_f/${deck.version}/_files.json`], 'only the listing is read');

    const run = await cli(['import', deck.link]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /a slide deck on claude\.ai, not a design canvas/);
    assert.equal(places(), before, 'nothing was written');
  });

  it('(e) a Claude doc is unsupported, saying to export its tabs and import the files into a doc; only its SKILL.md is read', T, async () => {
    const doc = await ctx.claude.add({
      editor: false,
      files: {
        'SKILL.md': '---\nname: pages\ndescription: "The shared Claude Docs viewer"\n---\n\n# Claude Docs\n',
        'index.html': '<!doctype html><html lang="en"><head><title>Claude Docs</title></head><body></body></html>\n',
        'artifact-type/app.js': 'document.body.textContent = "viewer";\n',
      },
    });
    const before = places();
    const from = ctx.claude.requests.length;
    const { isError, result } = await mcp({ action: 'import', source: doc.link });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'unsupported', JSON.stringify(result));
    assert.match(error.message, /is a Claude doc: its text stays in Claude Docs/);
    assert.match(error.fix ?? '', /Export menu as Word \(\.docx\) or Markdown \(\.md\).*import each file into a doc here/s);
    assert.deepEqual(
      asked(doc, from).map(r => `${r.at} ${r.path}`),
      [`page /artifact/${doc.id}`, 'content /_f/current/', `content /_f/${doc.version}/_files.json`, `content /_f/${doc.version}/SKILL.md`],
      'only the listing and the viewer\'s SKILL.md are read',
    );

    const run = await cli(['import', doc.link]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /is a Claude doc/);
    assert.match(run.stderr, /Export menu/);
    assert.equal(places(), before, 'nothing was written');
  });
});
