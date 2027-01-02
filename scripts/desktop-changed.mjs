#!/usr/bin/env node
/**
 * Does the next release need a Desktop release? Compares the app of this commit with the newest `desktop-v*` tag's:
 *
 * - `shell`: everything around the app's code (Electron, the boot code, the signature, Info.plist, icons). A change needs
 *   the whole app.
 * - `codeId`: the app's code without its version and release notes. The same one: nothing in the app changed.
 * - which source files make the difference. Not every changed file does: only what ends up in the app's bundles counts, so
 *   a comment, a type or a function the app never calls is no change. Some are the app's own, the others are shared with
 *   the runtime, which npm updates by itself.
 *
 * Both are built here with the installed packages (`desktop-at.mjs`), in a temporary folder; `out/` is left alone. Only
 * what is committed is compared. Takes some seconds.
 *
 *   node scripts/desktop-changed.mjs                       compare HEAD with the newest Desktop release
 *   node scripts/desktop-changed.mjs --from desktop-v1.2.3 compare with another one
 *   node scripts/desktop-changed.mjs --json                { from, previous, current, shell, code, own, shared, packages,
 *                                                            packaging, recommendation: release | optional | none, reason }
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildDesktopAt, git, newestDesktopTag, versionOf, withBuilds } from './desktop-at.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

/** What the app's people see changes with these. All other packages are the runtime's too. */
const OWN = ['apps/desktop/', 'packages/library-page/', 'packages/harness-kit/', 'packages/ui/'];
export const isOwn = (file) => OWN.some((dir) => file.startsWith(dir));

/** What `build.ts` bundles: every entry, and how it is resolved. One that a commit does not have yet is left out. */
const BUNDLES = [
  { platform: 'node', format: 'esm', entries: ['src/start.ts', 'src/boot.ts'] },
  { platform: 'node', format: 'cjs', entries: ['src/preload.ts', 'src/artifact-preload.ts', 'src/notice-preload.ts'] },
  { platform: 'browser', format: 'iife', entries: ['renderer/src/main.tsx', 'renderer/src/theme.ts', 'renderer/notice/notice.ts', 'renderer/artifact-app/status.ts'] },
];
/** What `build.ts` copies or compiles into `out/` by other ways: the file there, and its sources. */
const COPIED = {
  'renderer/index.html': ['apps/desktop/renderer/index.html'],
  'renderer/app.css': ['apps/desktop/renderer/src/app.css'],
  'renderer/page.css': ['packages/library-page/src/styles.ts'],
  'renderer/ui.css': ['apps/desktop/renderer/src/ui.css', 'packages/ui/src/tab-strip.tsx', 'packages/ui/src/menu.tsx'],
};

/** An unminified bundle cut at the `// <file>` lines esbuild writes above what each of `files` gives it (indented in an `iife`). */
export function partsOf(text, files) {
  const known = new Set(files);
  const parts = new Map();
  let current = null;
  for (const line of text.split('\n')) {
    const file = /^\s*\/\/ (.+)$/.exec(line)?.[1];
    if (file && known.has(file)) current = file;
    else if (current) parts.set(current, `${parts.get(current) ?? ''}${line}\n`);
  }
  return parts;
}

/**
 * The files that make a difference: what they give a bundle changed, and so did their text. Without the second, a name
 * two files share would count: esbuild numbers it anew in all of them.
 */
export function changedFiles(before, after) {
  const changed = new Set();
  for (const [key, part] of [...before.parts, ...after.parts]) {
    const file = key.slice(key.indexOf(':') + 1);
    if ((before.parts.get(key) !== part || after.parts.get(key) !== part) && before.text(file) !== after.text(file)) changed.add(file);
  }
  return [...changed].sort();
}

/** The answer, from what was found. */
export function recommend({ from, shell, code, own, shared, packages, packaging, minDesktop = null }) {
  const previous = versionOf(from);
  const newer = (a, b) => a.split('.').map(Number).reduce((order, part, i) => order || part - Number(b.split('.')[i]), 0) > 0;
  if (shell === 'none') return ['release', `the app of ${from} takes no code packs yet, so nothing of it can be updated alone`];
  if (shell === 'changed') return ['release', 'what is around the code changed, and only the whole app brings that'];
  if (minDesktop && newer(minDesktop, previous)) return ['release', `scripts/release-marks.json asks for Desktop ${minDesktop} (minDesktop), which is not released yet`];
  if (own.length || packages.length) return ['release', `the app's own code changed`];
  if (shared.length) return ['optional', 'only code shared with the runtime changed, which npm brings; leave Desktop out unless the app itself needs one of these changes'];
  if (code === 'changed') return ['optional', 'the code is built another way from the same sources; leave Desktop out unless that matters to the app'];
  if (packaging.length) return ['optional', "the app's code is the same and only its packaging changed; leave Desktop out unless the app needs that"];
  return ['none', `the app is the same as ${from}`];
}

/** The parts every source file gives the app's bundles, and the npm packages in them. `app`: a built `apps/desktop`. */
async function read(app, ref, { codeId, withoutVersion }) {
  const top = resolve(app, '..', '..');
  const { build } = createRequire(join(app, 'package.json'))('esbuild');
  const version = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;
  const parts = new Map();
  const modules = new Set();
  for (const { platform, format, entries } of BUNDLES) {
    const result = await build({
      absWorkingDir: top, entryPoints: entries.map((entry) => join(app, entry)).filter((entry) => existsSync(entry)), outdir: join(top, 'parts'), write: false, metafile: true,
      bundle: true, platform, format, target: 'esnext', jsx: 'automatic', loader: { '.js': 'jsx' }, external: ['electron'], legalComments: 'none', logLevel: 'error',
    });
    const files = Object.keys(result.metafile.inputs);
    for (const output of result.outputFiles) {
      const found = partsOf(output.text, files);
      // Nothing would count as changed then, and a release would leave Desktop out.
      if (!found.size && output.text.trim()) throw new Error(`No source file is named in the bundle ${relative(top, output.path)} of ${ref}`);
      for (const [file, part] of found) {
        if (file.includes('node_modules/')) modules.add(relative(root, resolve(top, file)).replaceAll('\\', '/').replace(/(.*node_modules\/(?:@[^/]+\/)?[^/]+).*/, '$1'));
        else parts.set(`${relative(top, output.path)}:${file}`, withoutVersion(part, version));
      }
    }
  }
  const text = (file) => {
    try {
      return readFileSync(join(top, file), 'utf8');
    } catch {
      return null;
    }
  };
  const out = (file) => text(`apps/desktop/out/${file}`);
  for (const [file, sources] of Object.entries(COPIED)) for (const source of sources) parts.set(`${file}:${source}`, out(file));
  for (const dir of ['notice', 'artifact-app'])
    for (const file of git(root, 'ls-tree', '-r', '--name-only', ref, `apps/desktop/renderer/${dir}/`).split('\n')) if (file && !file.endsWith('.ts')) parts.set(`copied:${file}`, text(file));
  let ids = null;
  try {
    ids = JSON.parse(execFileSync(process.execPath, ['scripts/build-code-pack.ts', '--ids'], { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    // A release from before code packs.
  }
  return { version, codeId: codeId(join(app, 'out'), version), shell: ids?.shell ?? null, parts, modules, text };
}

/** The npm packages in the app's bundles whose locked version differs; `modules`: their folders, from the root. */
export function changedPackages(modules, lockOf) {
  const changed = [];
  for (const path of [...modules].sort()) {
    const desktop = path.startsWith('apps/desktop/');
    const [before, after] = lockOf(desktop ? 'apps/desktop/package-lock.json' : 'package-lock.json');
    const key = desktop ? path.slice('apps/desktop/'.length) : path;
    const [a, b] = [before, after].map((lock) => lock?.packages?.[key]?.version ?? null);
    if (a !== b) changed.push({ name: key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length), from: a, to: b });
  }
  return changed;
}

export async function compare(from, to = 'HEAD') {
  const ids = await import(pathToFileURL(join(root, 'apps', 'desktop', 'scripts', 'build-code-pack.ts')).href);
  return withBuilds('oa-desktop-changed-', async (work) => {
    const before = await read(buildDesktopAt(root, from, join(work, 'a')), from, ids);
    const after = await read(buildDesktopAt(root, to, join(work, 'b')), to, ids);
    const files = changedFiles(before, after);
    const locks = new Map();
    const lockOf = (file) => {
      if (!locks.has(file)) locks.set(file, [from, to].map((ref) => JSON.parse(git(root, 'show', `${ref}:${file}`))));
      return locks.get(file);
    };
    const shell = before.shell === null ? 'none' : before.shell === after.shell ? 'same' : 'changed';
    const found = {
      from,
      previous: { version: before.version, codeId: before.codeId, shell: before.shell },
      current: { version: after.version, codeId: after.codeId, shell: after.shell },
      shell,
      code: before.codeId === after.codeId ? 'same' : 'changed',
      own: files.filter(isOwn),
      shared: files.filter((file) => !isOwn(file)),
      packages: changedPackages(new Set([...before.modules, ...after.modules]), lockOf),
      packaging: git(root, 'diff', '--name-only', from, to, '--', 'apps/desktop/scripts', 'apps/desktop/build', 'apps/desktop/build.ts').split('\n').filter(Boolean),
    };
    const marks = JSON.parse(readFileSync(join(root, 'scripts', 'release-marks.json'), 'utf8'));
    const [recommendation, reason] = recommend({ ...found, minDesktop: marks.minDesktop });
    return { ...found, recommendation, reason };
  });
}

const SAYS = {
  release: 'Release Desktop with this version',
  optional: 'No Desktop release is needed, but look at the list',
  none: 'No Desktop release',
};

export function report(found) {
  const list = (title, lines) => (lines.length ? [`  ${title} (${lines.length})`, ...lines.map((line) => `    ${line}`)] : []);
  return [
    `Desktop since ${found.from}`,
    `  Around the code (shell): ${{ none: `${found.from} takes no code packs`, same: 'the same', changed: 'changed' }[found.shell]}`,
    `  The code (codeId): ${found.code === 'same' ? 'the same' : 'changed'}`,
    ...list("The app's own files", found.own),
    ...list('Files shared with the runtime', found.shared),
    ...list('npm packages in the app', found.packages.map(({ name, from, to }) => `${name} ${from ?? 'new'} → ${to ?? 'gone'}`)),
    ...list('Packaging, which no id covers on Windows', found.packaging),
    '',
    `${SAYS[found.recommendation]}: ${found.reason}.`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const found = await compare(values.from ?? newestDesktopTag(root));
  const dirty = git(root, 'status', '--porcelain', '--', 'apps/desktop', 'packages');
  if (dirty) console.error('Not compared: changes here that are not committed yet.');
  console.log(values.json ? JSON.stringify(found, null, 2) : report(found));
}
