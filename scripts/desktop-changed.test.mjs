import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { linkFolder, newestDesktopTag, newestOf, withBuilds } from './desktop-at.mjs';
import { changedFiles, changedPackages, isOwn, partsOf, recommend, report } from './desktop-changed.mjs';
import { olderRuntime } from './desktop-compat.mjs';

const scratch = (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'oa-desktop-changed-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
};

test('the newest Desktop release is the highest version, whatever the order and whatever else is tagged', () => {
  assert.equal(newestOf(['desktop-v0.9.9', 'desktop-v0.10.0', 'v0.11.0', 'desktop-v0.12.0-rc.1', 'desktop-v0.9.10']), 'desktop-v0.10.0');
  assert.equal(newestOf(['v1.0.0']), null);
});

test('it is found in a full and in a shallow checkout, and the commit being released can be left out', (t) => {
  const dir = scratch(t);
  const origin = join(dir, 'origin');
  mkdirSync(origin);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'none'), GIT_CONFIG_SYSTEM: join(dir, 'none') };
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(origin, 'init', '-q', '-b', 'main');
  for (const version of ['0.9.0', '0.10.0']) {
    writeFileSync(join(origin, 'version'), version);
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', version);
    // One of each kind: an annotated tag names a tag object, not the commit.
    git(origin, 'tag', ...(version === '0.9.0' ? ['-a', '-m', version] : []), `desktop-v${version}`);
  }
  assert.equal(newestDesktopTag(origin), 'desktop-v0.10.0');
  assert.equal(newestDesktopTag(origin, { before: 'HEAD' }), 'desktop-v0.9.0');
  const shallow = join(dir, 'shallow');
  git(dir, 'clone', '-q', '--depth', '1', '--no-tags', pathToFileURL(origin).href, shallow);
  assert.throws(() => newestDesktopTag(shallow));
  assert.equal(newestDesktopTag(shallow, { fetch: true, before: 'HEAD' }), 'desktop-v0.9.0');
  assert.equal(git(shallow, 'show', 'desktop-v0.9.0:version'), '0.9.0');
  const full = join(dir, 'full');
  git(dir, 'clone', '-q', '--no-tags', pathToFileURL(origin).href, full);
  assert.equal(newestDesktopTag(full, { fetch: true }), 'desktop-v0.10.0');
  assert.equal(git(full, 'rev-parse', '--is-shallow-repository').trim(), 'false');
  assert.equal(git(full, 'rev-list', '--count', 'HEAD').trim(), '2');
});

test('a temporary build is removed without following its links', async (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'installed'));
  writeFileSync(join(dir, 'installed', 'kept'), '');
  let work;
  await assert.rejects(
    withBuilds('oa-desktop-changed-test-', async (folder) => {
      work = folder;
      mkdirSync(join(folder, 'a', 'node_modules'), { recursive: true });
      linkFolder(join(dir, 'installed'), join(folder, 'a', 'node_modules', 'installed'));
      throw new Error('the build failed');
    }),
    /the build failed/,
  );
  assert.throws(() => realpathSync(work), /ENOENT/);
  assert.ok(realpathSync(join(dir, 'installed', 'kept')));
});

test('a file counts when its text and what it gives a bundle both changed', () => {
  const files = ['packages/a/src/x.ts', 'packages/a/src/y.ts', 'packages/a/src/z.ts', 'packages/a/src/unused.ts'];
  const side = (bundle, texts) => ({ parts: new Map([...partsOf(bundle, files)].map(([file, part]) => [`main.js:${file}`, part])), text: (file) => texts[file] ?? null });
  const before = side(`"use strict";\n// packages/a/src/x.ts\nvar name = 1;\n// not a file\n// packages/a/src/y.ts\nvar name2 = 2;\n`, {
    'packages/a/src/x.ts': 'x', 'packages/a/src/y.ts': 'y', 'packages/a/src/unused.ts': 'u',
  });
  assert.equal(before.parts.get('main.js:packages/a/src/x.ts'), 'var name = 1;\n// not a file\n');
  // z.ts is new and took the name, so y.ts got another one; x.ts gained a comment; unused.ts is in no bundle.
  const after = side(`"use strict";\n// packages/a/src/x.ts\nvar name = 1;\n// not a file\n// packages/a/src/z.ts\nvar name2 = 3;\n// packages/a/src/y.ts\nvar name3 = 2;\n`, {
    'packages/a/src/x.ts': '// why\nx', 'packages/a/src/y.ts': 'y', 'packages/a/src/z.ts': 'z', 'packages/a/src/unused.ts': 'u2',
  });
  assert.deepEqual(changedFiles(before, after), ['packages/a/src/z.ts']);
  assert.deepEqual(changedFiles(after, before), ['packages/a/src/z.ts']);
  assert.deepEqual(changedFiles(before, before), []);
});

test('every format the app is bundled in names its files: the page is an indented one', async (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'page.ts'), "import { word } from './words.ts';\ndocument.title = word;\n");
  writeFileSync(join(dir, 'words.ts'), "export const word = 'one';\n");
  for (const format of ['esm', 'cjs', 'iife']) {
    const { outputFiles, metafile } = await build({ absWorkingDir: dir, entryPoints: [join(dir, 'page.ts')], outdir: join(dir, 'out'), write: false, metafile: true, bundle: true, format, logLevel: 'error' });
    const parts = partsOf(outputFiles[0].text, Object.keys(metafile.inputs));
    assert.deepEqual([...parts.keys()].sort(), ['page.ts', 'words.ts'], format);
    assert.match(parts.get('words.ts'), /"one"/);
  }
});

test("the app's own sources are told from those shared with the runtime", () => {
  for (const file of ['apps/desktop/src/main.ts', 'packages/library-page/src/styles.ts', 'packages/harness-kit/src/index.ts', 'packages/ui/src/menu.tsx']) assert.ok(isOwn(file), file);
  for (const file of ['packages/protocol/src/index.ts', 'packages/ui-extra/src/a.ts']) assert.ok(!isOwn(file), file);
});

test('an npm package in the app counts when its locked version differs, in the lockfile it is installed from', () => {
  const lock = (versions) => ({ packages: Object.fromEntries(Object.entries(versions).map(([path, version]) => [path, { version }])) });
  const locks = {
    'package-lock.json': [lock({ 'node_modules/@base-ui/react': '1.0.0', 'node_modules/zustand': '5.0.0' }), lock({ 'node_modules/@base-ui/react': '1.1.0', 'node_modules/zustand': '5.0.0' })],
    'apps/desktop/package-lock.json': [lock({ 'node_modules/react': '19.2.3' }), lock({ 'node_modules/react': '19.2.4', 'node_modules/new': '1.0.0' })],
  };
  assert.deepEqual(changedPackages(new Set(['node_modules/zustand', 'node_modules/@base-ui/react', 'apps/desktop/node_modules/react', 'apps/desktop/node_modules/new']), (file) => locks[file]), [
    { name: 'new', from: null, to: '1.0.0' },
    { name: 'react', from: '19.2.3', to: '19.2.4' },
    { name: '@base-ui/react', from: '1.0.0', to: '1.1.0' },
  ]);
});

test('the answer: the whole app or its own code changed, release; only shared code, as the maintainer likes; nothing, no', () => {
  const same = { from: 'desktop-v1.2.3', shell: 'same', code: 'same', own: [], shared: [], packages: [], packaging: [] };
  const answer = (found) => recommend({ ...same, ...found })[0];
  assert.equal(answer({}), 'none');
  assert.equal(answer({ shell: 'none' }), 'release');
  assert.equal(answer({ shell: 'changed' }), 'release');
  assert.equal(answer({ code: 'changed', own: ['apps/desktop/src/main.ts'], shared: ['packages/protocol/src/index.ts'] }), 'release');
  assert.equal(answer({ packages: [{ name: 'react', from: '1.0.0', to: '1.0.1' }] }), 'release');
  assert.equal(answer({ code: 'changed', shared: ['packages/protocol/src/index.ts'] }), 'optional');
  assert.equal(answer({ code: 'changed' }), 'optional');
  assert.equal(answer({ packaging: ['apps/desktop/scripts/package.ts'] }), 'optional');
  // A runtime that asks for a newer app than there is.
  assert.equal(answer({ minDesktop: '1.10.0' }), 'release');
  assert.equal(answer({ minDesktop: '1.2.3' }), 'none');
  const [recommendation, reason] = recommend({ ...same, shared: ['packages/protocol/src/index.ts'] });
  const text = report({ ...same, code: 'changed', shared: ['packages/protocol/src/index.ts'], recommendation, reason });
  assert.match(text, /Files shared with the runtime \(1\)\n {4}packages\/protocol\/src\/index\.ts\n\nNo Desktop release is needed/);
});

test('an older runtime is tried only when the app names one', () => {
  assert.equal(olderRuntime({ version: '1.2.3' }), null);
  assert.equal(olderRuntime({ version: '1.2.3', minRuntime: '1.2.3' }), null);
  assert.equal(olderRuntime({ version: '1.2.3', minRuntime: '1.2.0' }), '1.2.0');
  assert.throws(() => olderRuntime({ version: '1.2.3', minRuntime: '1.2.0 --registry=x' }), /no version/);
});
