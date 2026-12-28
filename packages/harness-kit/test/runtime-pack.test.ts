/**
 * `packRuntime`: a runtime with some of the built-in types. The source here is a small stand-in of a packaged runtime
 * (one page per type, an engine, files two types share); `e2e/runtime-pack.test.mjs` packs and starts the real one.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';
import { packRuntime, runtimeInfo } from '../src/index.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const TYPES = ['design-system', 'slides', 'sheets', 'docs', 'motion'];
const PAGES = 'vendor/type-server';

function put(root: string, path: string, content: unknown): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
}

/** A folder with a stand-in of `@openartifactsai/cli` in `cli/`. */
function setUp(version = '1.0.0'): { base: string; cli: string; out: string } {
  const base = mkdtempSync(join(tmpdir(), 'oa-pack-'));
  dirs.push(base);
  const cli = join(base, 'cli');
  put(cli, 'package.json', { name: '@openartifactsai/cli', version });
  put(cli, 'LICENSE', 'licence');
  put(cli, 'scripts/open-artifacts.mjs', '// launcher');
  put(cli, 'node_modules/dep/index.js', '// not part of it');
  put(cli, 'vendor/open-artifacts.mjs', '// daemon');
  put(cli, 'vendor/runtime.json', { version, protocols: { min: 1, max: 1 } });
  put(cli, 'vendor/shell/shell.js', '// shell');
  for (const id of TYPES) {
    put(cli, `vendor/artifact-types/${id}/artifact-type.json`, { id, openArtifacts: id === 'slides' || id === 'motion' ? { uses: ['design-system'] } : {} });
    put(cli, `vendor/artifact-types/${id}/SKILL.md`, id);
    put(cli, `vendor/artifact-types/${id}/reference/more.md`, id);
    put(cli, `${PAGES}/editors/${id}/index.html`, id);
  }
  put(cli, `${PAGES}/cli.mjs`, '// type server');
  put(cli, `${PAGES}/support.js`, '// support');
  put(cli, `${PAGES}/sheets.wasm`, 'engine');
  put(cli, `${PAGES}/pdf-cmaps/a.bcmap`, 'map');
  put(cli, `${PAGES}/shared/aa.woff2`, 'font of slides and motion');
  put(cli, `${PAGES}/shared/bb.js`, 'worker of motion and docs');
  put(cli, `${PAGES}/shared/cc.js`, 'player of motion');
  put(cli, `${PAGES}/files.json`, {
    moved: {
      'editors/slides/f.woff2': 'shared/aa.woff2',
      'editors/motion/f.woff2': 'shared/aa.woff2',
      'editors/motion/w.js': 'shared/bb.js',
      'editors/docs/w.js': 'shared/bb.js',
      'editors/motion/p.js': 'shared/cc.js',
      'editors/sheets/sheets.wasm': 'sheets.wasm',
      'editors/motion/support.js': 'support.js',
      'shell/index.html': '../shell/index.html',
    },
    types: { 'sheets.wasm': ['sheets'], 'pdf-cmaps': ['docs'] },
  });
  return { base, cli, out: join(base, 'app', 'runtime') };
}

const pathsIn = (dir: string, below = ''): string[] =>
  readdirSync(join(dir, below), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pathsIn(dir, `${below}${e.name}/`) : [`${below}${e.name}`])).sort();
const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8'));

test('a runtime with the listed types, the ones they use, and nothing else of the others but what says they exist', () => {
  const { cli, out } = setUp();
  const made = packRuntime({ from: cli, to: out, types: ['docs', 'slides'] });
  assert.deepEqual({ ...made, files: 0, bytes: 0, sourceBytes: 0 }, { dir: out, version: '1.0.0', types: ['design-system', 'slides', 'docs'], added: ['design-system'], left: ['sheets', 'motion'], files: 0, bytes: 0, sourceBytes: 0 });
  assert.deepEqual(pathsIn(out), [
    'LICENSE',
    'package.json',
    'scripts/open-artifacts.mjs',
    ...['design-system', 'docs', 'motion', 'sheets', 'slides'].flatMap((id) => (id === 'motion' || id === 'sheets' ? [`vendor/artifact-types/${id}/artifact-type.json`] : ['SKILL.md', 'artifact-type.json', 'reference/more.md'].map((file) => `vendor/artifact-types/${id}/${file}`))),
    'vendor/open-artifacts.mjs',
    'vendor/runtime.json',
    'vendor/shell/shell.js',
    `${PAGES}/cli.mjs`,
    `${PAGES}/editors/design-system/index.html`,
    `${PAGES}/editors/docs/index.html`,
    `${PAGES}/editors/slides/index.html`,
    `${PAGES}/files.json`,
    `${PAGES}/pdf-cmaps/a.bcmap`,
    `${PAGES}/shared/aa.woff2`,
    `${PAGES}/shared/bb.js`,
    `${PAGES}/support.js`,
  ].sort());
  assert.equal(made.files, pathsIn(out).length);
  assert.ok(made.bytes > 0 && made.bytes < made.sourceBytes);
  assert.deepEqual(json(join(out, 'vendor/runtime.json')), { version: '1.0.0', protocols: { min: 1, max: 1 }, packed: true, types: ['design-system', 'slides', 'docs'] });
  assert.deepEqual(json(join(out, PAGES, 'files.json')), {
    moved: { 'editors/slides/f.woff2': 'shared/aa.woff2', 'editors/docs/w.js': 'shared/bb.js', 'shell/index.html': '../shell/index.html' },
    types: { 'pdf-cmaps': ['docs'] },
  });
  assert.deepEqual(runtimeInfo(out)?.types, ['design-system', 'slides', 'docs']);
  assert.deepEqual(readdirSync(dirname(out)), ['runtime'], 'nothing left beside it');
});

test('packed again into the same folder: the new list replaces the old one, --add widens it', () => {
  const { cli, out } = setUp();
  packRuntime({ from: cli, to: out, types: ['docs'] });
  assert.deepEqual(packRuntime({ from: cli, to: out, types: ['sheets'], add: true }).types, ['sheets', 'docs']);
  assert.ok(existsSync(join(out, PAGES, 'sheets.wasm')));
  assert.deepEqual(packRuntime({ from: cli, to: out, types: ['sheets'] }).types, ['sheets']);
  assert.ok(!existsSync(join(out, PAGES, 'editors/docs')));
  assert.deepEqual(readdirSync(dirname(out)), ['runtime']);
});

test('every type makes a whole runtime, which says no types', () => {
  const { cli, out } = setUp();
  assert.deepEqual(packRuntime({ from: cli, to: out, types: TYPES }).left, []);
  assert.equal(runtimeInfo(out)?.types, undefined);
  // And it can be narrowed afterwards.
  assert.deepEqual(packRuntime({ from: cli, to: out, types: ['docs'] }).types, ['docs']);
});

test('a packed runtime can be the source of a narrower one, not of a wider one', () => {
  const { base, cli, out } = setUp();
  packRuntime({ from: cli, to: out, types: ['docs', 'sheets'] });
  const less = join(base, 'less');
  assert.deepEqual(packRuntime({ from: out, to: less, types: ['docs'] }).types, ['docs']);
  assert.throws(() => packRuntime({ from: out, to: less, types: ['motion'] }), /has no motion/);
  assert.deepEqual(runtimeInfo(less)?.types, ['docs'], 'the one there stays');
});

test('what cannot be done is refused before anything is written', () => {
  const { base, cli, out } = setUp();
  const refused = (options: Partial<Parameters<typeof packRuntime>[0]>, why: RegExp): void => assert.throws(() => packRuntime({ from: cli, to: out, types: ['docs'], ...options }), why);
  refused({ types: ['docs', 'slide'] }, /has no slide\./);
  refused({ types: [] }, /no type is listed/);
  refused({ from: base }, /is not the folder of an @openartifactsai\/cli/);
  refused({ to: join(cli, 'out') }, /inside one another/);
  refused({ to: base }, /inside one another/);
  refused({ add: true }, /holds no runtime that runtime pack made/);
  const mine = join(base, 'mine');
  put(mine, 'notes.txt', 'the person\'s');
  refused({ to: mine }, /is not empty/);
  assert.equal(readFileSync(join(mine, 'notes.txt'), 'utf8'), 'the person\'s');
  // The whole package itself is no earlier copy.
  const other = join(base, 'other');
  put(other, 'scripts/open-artifacts.mjs', '');
  put(other, 'vendor/runtime.json', { version: '1.0.0' });
  refused({ to: other }, /is not empty/);
  rmSync(join(cli, PAGES, 'files.json'));
  refused({}, /does not say which of its files belong to which type/);
  assert.ok(!existsSync(dirname(out)));
});
