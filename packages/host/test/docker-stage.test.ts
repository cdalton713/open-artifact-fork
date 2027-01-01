/**
 * The Docker image carries only the workspace packages `deploy/docker/stage.sh` lists (`PACKAGES`). This walks the
 * imports the host runs, from `packages/host/src/node/main.ts` through every workspace package they reach (static
 * `import`/`export … from`, and `import('…')` of a literal), and checks each package reached is in that list, so a new
 * import cannot leave the image unable to start. Type-only imports are erased when Node strips the types, so they are
 * not followed. `@openartifactsai/host-plugin` is listed in any case: a site's plugins import it from the host.
 *
 * The image's build stage has only what the Dockerfile's `COPY` lines name, so the scripts it runs are walked too: a
 * file one of them imports at the top has to be copied, whichever `--only` target is built.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { readMcpTypes } from '../src/node/mcp.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = join(REPO, 'packages/host/src/node/main.ts');

type Exports = string | { [key: string]: Exports } | null;
interface Workspace {
  dir: string;
  folder: string;
  exports: Exports;
}

function workspaces(): Map<string, Workspace> {
  const out = new Map<string, Workspace>();
  for (const folder of readdirSync(join(REPO, 'packages'))) {
    const file = join(REPO, 'packages', folder, 'package.json');
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { name: string; exports?: Exports; main?: string };
    out.set(manifest.name, { dir: join(REPO, 'packages', folder), folder, exports: manifest.exports ?? manifest.main ?? './index.js' });
  }
  return out;
}

/** The file an `exports` entry names for Node (conditions node, import, default), or null. */
function pick(entry: Exports | undefined): string | null {
  if (entry === undefined || entry === null) return null;
  if (typeof entry === 'string') return entry;
  for (const condition of ['node', 'import', 'default']) {
    const found = pick(entry[condition]);
    if (found) return found;
  }
  return null;
}

function exported(ws: Workspace, subpath: string): string | null {
  const { exports } = ws;
  if (typeof exports === 'string') return subpath === '.' ? join(ws.dir, exports) : null;
  if (!exports) return null;
  const keys = Object.keys(exports);
  if (!keys.some((k) => k.startsWith('.'))) return subpath === '.' ? (pick(exports) ? join(ws.dir, pick(exports)!) : null) : null;
  const direct = pick(exports[subpath]);
  if (direct) return join(ws.dir, direct);
  for (const key of keys) {
    if (!key.includes('*')) continue;
    const [head, tail] = key.split('*') as [string, string];
    if (subpath.startsWith(head) && subpath.endsWith(tail)) {
      const target = pick(exports[key]);
      if (target) return join(ws.dir, target.replace('*', subpath.slice(head.length, subpath.length - tail.length)));
    }
  }
  return null;
}

/** The specifiers a module imports at run time; without `lazy`, only those it cannot load without. */
function importsOf(source: string, { lazy = true } = {}): string[] {
  const out: string[] = [];
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const match of text.matchAll(/(?:^|[;\n])\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
    if (match[2]) continue; // `import type … from`, `export type … from`
    out.push(match[4]!);
  }
  for (const match of text.matchAll(/(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g)) out.push(match[1]!);
  if (lazy) for (const match of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(match[1]!);
  return out;
}

function reached(): Set<string> {
  const all = workspaces();
  const seen = new Set<string>();
  const folders = new Set<string>(['host']);
  const queue = [MAIN];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file) || !/\.(ts|tsx|mts|js|mjs)$/.test(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of importsOf(readFileSync(file, 'utf8'))) {
      let target: string | null = null;
      if (spec.startsWith('.')) target = resolve(dirname(file), spec);
      else {
        const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;
        const ws = all.get(name);
        if (!ws) continue; // a dependency from npm (npm ci installs those) or a built-in
        folders.add(ws.folder);
        target = exported(ws, spec === name ? '.' : `.${spec.slice(name.length)}`);
      }
      if (target) queue.push(target);
    }
  }
  return folders;
}

function staged(): Set<string> {
  const script = readFileSync(join(REPO, 'deploy/docker/stage.sh'), 'utf8');
  const list = /^PACKAGES="([^"]*)"/m.exec(script);
  assert.ok(list, 'stage.sh has a PACKAGES list');
  return new Set(list[1]!.split(/\s+/).filter(Boolean));
}

test('stage.sh copies every workspace package the host imports (and host-plugin, which plugins import)', () => {
  const needed = reached();
  const listed = staged();
  assert.ok(needed.size > 10, `the walk found the host's packages (${[...needed].join(' ')})`);
  const missing = [...needed].filter((folder) => !listed.has(folder));
  assert.deepEqual(missing, [], `add to PACKAGES in deploy/docker/stage.sh: ${missing.join(' ')}`);
  assert.ok(listed.has('host-plugin'), 'host-plugin is staged: plugins import it from the host');
  for (const folder of listed) assert.ok(existsSync(join(REPO, 'packages', folder, 'package.json')), `PACKAGES names packages/${folder}, which is not a workspace`);
});

/** The Dockerfile's first stage: the paths it copies from the repository, and the Node scripts its RUN lines start. */
function buildStage(): { copied: string[]; scripts: string[] } {
  const text = readFileSync(join(REPO, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '').replace(/\\\n/g, ' ');
  const lines = text.split(/^FROM /m)[1]!.split('\n');
  const copied = lines.filter((line) => /^COPY (?!--from)/.test(line)).flatMap((line) => line.trim().split(/\s+/).slice(1, -1));
  const scripts = lines.filter((line) => line.startsWith('RUN ')).flatMap((line) => [...line.matchAll(/\bnode (\S+\.mjs)\b/g)].map((match) => match[1]!));
  return { copied, scripts: [...new Set(scripts)] };
}

test('the Dockerfile copies every file its build scripts import, so docker build can start them', () => {
  const { copied, scripts } = buildStage();
  assert.ok(scripts.includes('scripts/build.mjs'), `the walk found the build scripts (${scripts.join(' ')})`);
  const missing: string[] = [];
  const seen = new Set<string>();
  const queue = [...scripts];
  while (queue.length > 0) {
    const file = queue.pop()!; // from the repository's root, with `/`
    if (seen.has(file) || !existsSync(join(REPO, file))) continue; // not there: an import inside a script it writes
    seen.add(file);
    if (!copied.some((path) => path === file || (path.endsWith('/') && file.startsWith(path)))) missing.push(file);
    for (const spec of importsOf(readFileSync(join(REPO, file), 'utf8'), { lazy: false })) {
      if (spec.startsWith('.')) queue.push(posix.join(posix.dirname(file), spec));
    }
  }
  assert.ok(seen.has('scripts/vendor-types.mjs'), 'the walk follows imports');
  assert.deepEqual(missing, [], `COPY in the Dockerfile's build stage, or import where it is used: ${missing.join(' ')}`);
});

test('Dockerfile and stage.sh include the frame client, page assets and type references for remote MCP', () => {
  const dockerfile = readFileSync(join(REPO, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /--only\s+frame\b/, 'Dockerfile must build frame-host client');
  assert.match(dockerfile, /dist\/daemon\/frame-host\/client\/shell\.html/, 'Dockerfile must verify built frame-host client');

  const stage = readFileSync(join(REPO, 'deploy/docker/stage.sh'), 'utf8');
  assert.match(stage, /frame-host\/client/, 'stage.sh must stage dist/daemon/frame-host/client');
  assert.match(stage, /artifact-type/, 'stage.sh must stage artifact-types/<type>/artifact-type');

  if (existsSync(join(REPO, 'dist/server/support.js')) && existsSync(join(REPO, 'dist/daemon/frame-host/client/shell.html'))) {
    const out = mkdtempSync(join(tmpdir(), 'oa-docker-stage-'));
    try {
      execFileSync('sh', ['deploy/docker/stage.sh', out], { cwd: REPO, stdio: 'pipe' });
      for (const file of ['shell.html', 'runtime.js', 'sample.js', 'mcp.js', 'mcp-shell.js', 'media-shell.js', 'imports.js', 'shell.js', 'shell.css', 'comments.js', 'comments.css']) {
        assert.ok(existsSync(join(out, 'dist/daemon/frame-host/client', file)), `missing staged frame-host client file: ${file}`);
      }
      assert.ok(existsSync(join(out, 'artifact-types/page/reference/capabilities.md')), 'missing staged artifact-types/page/reference');
      assert.ok(existsSync(join(out, 'artifact-types/page/reference/article.md')), 'missing staged artifact-types/page/reference/article.md');
      assert.ok(existsSync(join(out, 'artifact-types/page/reference/from-a-page.md')), 'missing staged artifact-types/page/reference/from-a-page.md');

      const source = readMcpTypes(join(REPO, 'artifact-types'), { pages: true });
      const image = readMcpTypes(join(out, 'artifact-types'), { pages: true });
      assert.ok(image.reference!('design', 'reference/canvas.md'), 'remote MCP can read the canvas guide named by Design');
      assert.ok(image.reference!('page', 'reference/from-a-page.md'), 'remote MCP can read the carry-over guide named by Page');
      for (const { id } of source.list()) {
        const paths = source.references!(id);
        assert.deepEqual(image.references!(id), paths, id);
        for (const path of paths) assert.equal(image.reference!(id, path), source.reference!(id, path), `${id} ${path}`);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});
