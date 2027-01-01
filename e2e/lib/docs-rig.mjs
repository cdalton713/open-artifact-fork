// What the suites that take a doc elsewhere share (docs-copy-html, docs-send): a doc with one picture of each kind, and
// a daemon from source in folders of its own whose command line a test runs as the person does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { png, until } from './http.mjs';
import { repoRoot } from './target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');

/** The link in the doc, as it is written there. */
export const DOC_LINK = 'https://example.com/guide?a=1&b=2';

/** A port of this computer that nothing uses. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Makes the doc "Pictures" in `root`: a paragraph with a link, a photo, a crop of it, an SVG upload, a chart, and the blocks of `more`. */
export async function makePictureDoc(root, more = []) {
  const { putDocBlob } = await import('../../packages/type-server/src/docs/blobs.ts');
  const { birth, runCall } = await import('../../packages/type-server/src/docs/calls.ts');
  const { DocStore, docDirOf } = await import('../../packages/type-server/src/docs/store.ts');
  const { runDocAction } = await import('../../packages/type-server/src/docs/actions.ts');
  const owner = { id: 'owner', name: 'Owner' };
  const done = answer => (assert.equal(answer.status, 200, JSON.stringify(answer.body)), answer.body);
  fs.mkdirSync(root, { recursive: true });
  done(birth(docDirOf(root), { name: 'Pictures', doc: { markdown: `# Pictures\n\nRead the [guide](${DOC_LINK}) first.\n` } }, owner));
  const store = () => DocStore.open(docDirOf(root));
  const photo = putDocBlob(root, png([194, 86, 43], { width: 200, height: 200 }));
  const drawing = putDocBlob(root, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect width="300" height="120" fill="#e8f0ff"/></svg>'));
  const visual = { svg: '<svg viewBox="0 0 400 160" aria-label="Sales"><rect x="20" y="20" width="60" height="120" fill="#4a7"/></svg>' };
  const chart = done(await runDocAction('create', { call: { object: 'node', engine: 'widget', payload: { parent: { object: 'file', id: store().tabIds()[0] }, visual } } }, { root, owner }));
  const media = attrs => ({ type: 'paragraph', content: [{ type: 'media', attrs }] });
  const content = [
    media({ blob: photo, dims: { w: 200, h: 200 }, alt: 'Photo > "drawing"' }),
    media({ blob: photo, dims: { w: 200, h: 200 }, alt: 'Part', crop: { x: 0.5, y: 0, w: 0.5, h: 0.5 } }),
    media({ blob: drawing, dims: { w: 300, h: 120 }, alt: 'Drawn' }),
    { type: 'embed', attrs: { ref: `node/${chart.minted}`, caption: 'Sales by month' } },
    ...more,
  ];
  done(runCall(store(), { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content } } }] } }, owner));
}

/** Starts a program of ours, run by `program` (this Node by default); what it says is in `child.log`, and it goes when this process does. */
export function startNode(args, env, cwd = repoRoot, program = process.execPath) {
  const child = spawn(program, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', chunk => (child.log += chunk));
  child.stderr.on('data', chunk => (child.log += chunk));
  child.kept = () => child.exitCode === null && child.kill('SIGKILL');
  process.on('exit', child.kept);
  child.once('exit', () => process.off('exit', child.kept));
  /** Asks it to end, and ends it when it does not. */
  child.end = async () => {
    if (child.exitCode !== null) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGTERM');
    const late = setTimeout(child.kept, 10000);
    await exited;
    clearTimeout(late);
  };
  return child;
}

/**
 * A daemon from source with its homes in `root`, working in `work`, with these `settings` and environment. `command`
 * runs the command line as the person does (what `input` says goes to its standard input) and answers what it printed;
 * one that fails is an error, unless it is `refused`: then one that works is. `adopt` puts a folder in its library and answers the artifact's id.
 */
export async function startDocsDaemon({ root, work, settings = {}, env: more = {} }) {
  const at = name => path.join(root, name);
  for (const name of ['home', 'user-home', 'types', 'installed-types', 'servers']) fs.mkdirSync(at(name), { recursive: true });
  fs.writeFileSync(path.join(at('home'), 'settings.json'), JSON.stringify(settings));
  const env = {
    ...process.env,
    HOME: at('user-home'),
    USERPROFILE: at('user-home'),
    OPEN_ARTIFACTS_HOME: at('home'),
    OPEN_ARTIFACTS_USER_TYPES: at('types'),
    OPEN_ARTIFACTS_INSTALLED_TYPES: at('installed-types'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: at('servers'),
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_IDLE_MS: '0',
  };
  for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN', 'OPEN_ARTIFACTS_OFFICIAL_SITE', 'OPEN_ARTIFACTS_OFFICIAL_SITE_URL', 'OPEN_ARTIFACTS_DEFAULT_SITE', 'OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY']) delete env[key];
  // The person's own terminal: a run started by an agent would otherwise be told to leave the targets to them.
  for (const key of Object.keys(env)) if (/^(?:CLAUDECODE$|CLAUDE_CODE_|CODEX_)/.test(key)) delete env[key];
  Object.assign(env, more);
  const daemon = startNode([CLI, 'daemon', 'run', '--port', String(await freePort())], env, work);
  assert.ok(await until(() => fs.existsSync(path.join(at('home'), 'daemon.json')), 30000), `the daemon did not start:\n${daemon.log}`);
  const command = async (args, input, { refused = false } = {}) => {
    const child = startNode([CLI, ...args], env, work);
    child.stdin.end(input ?? '');
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.equal(code === 0, !refused, `${args.join(' ')}: ${child.log}`);
    return child.log;
  };
  return {
    home: at('home'),
    log: () => daemon.log,
    command,
    async adopt(folder, type = 'docs') {
      const said = await command(['artifact', JSON.stringify({ action: 'adopt', folder, type_url: `open-artifacts://type/${type}` })]);
      const id = /art_[0-9a-z]+/.exec(said)?.[0];
      assert.ok(id, said);
      return id;
    },
    stop: () => daemon.end(),
  };
}
