/**
 * `scripts/vendor-types.mjs`: completeness checks for `dist/server/` and `skills/open-artifacts/vendor/`.
 *
 * Run: node --test scripts/vendor-types.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertSkillVendorComplete,
  keepOnce,
  missingSkillVendorFiles,
  missingTypeServerFiles,
  readBuiltinTypeIds,
  requiredTypeServerEntries,
  serverTypeIds,
  vendorTypes,
} from './vendor-types.mjs';
import { requiredAgentPluginEntries } from './plugin-wrappers.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function touch(file, text = '') {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Creates a minimal fake repo layout with `artifact-types/`, `packages/protocol/src/type-authoring.ts` and `dist/server/`. */
function makeFakeRepo({ builtEditors = ['design', 'whiteboard', 'motion'] } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'oa-vendor-types-'));
  dirs.push(repo);
  const types = ['design', 'whiteboard', 'motion', 'page'];
  touch(
    join(repo, 'packages', 'protocol', 'src', 'type-authoring.ts'),
    `export const BUILTIN_TYPE_IDS: readonly string[] = Object.freeze(${JSON.stringify(types)});\n`,
  );
  for (const type of types) {
    const manifest = type === 'page' ? { openArtifacts: { style: 'page' } } : { openArtifacts: { style: 'db' } };
    touch(join(repo, 'artifact-types', type, 'artifact-type.json'), JSON.stringify(manifest));
  }
  const server = join(repo, 'dist', 'server');
  for (const entry of requiredTypeServerEntries(builtEditors)) {
    if (entry.kind === 'dir') mkdirSync(join(server, entry.path), { recursive: true });
    else touch(join(server, entry.path), 'ok');
  }
  return { repo, types, server };
}

describe('vendor-types completeness checks', () => {
  it('reads all built-in types from protocol and derives every server-backed type', () => {
    const all = readBuiltinTypeIds(REPO);
    const serverTypes = serverTypeIds(REPO, all);
    assert.ok(all.includes('page'));
    assert.ok(!serverTypes.includes('page'));
    for (const id of ['design', 'design-system', 'whiteboard', 'slides', 'data', 'sheets', 'docs', 'motion']) {
      assert.ok(serverTypes.includes(id), `missing server type ${id}`);
    }
  });

  it('refuses a partial dist/server/ missing any built-in editor (e.g. interrupted build)', () => {
    const { repo, types } = makeFakeRepo({ builtEditors: ['design', 'whiteboard'] });
    const vendor = join(repo, 'skills', 'open-artifacts', 'vendor');
    assert.deepEqual(missingTypeServerFiles(join(repo, 'dist', 'server'), ['design', 'whiteboard', 'motion']), ['editors/motion/index.html']);
    assert.throws(
      () => vendorTypes({ repo, vendor, types }),
      /incomplete \(missing editors\/motion\/index\.html\)/,
    );
    assert.equal(existsSync(join(vendor, 'type-server')), false);
  });

  it('vendors a complete dist/server/ and creates shims for server-backed types only', () => {
    const { repo, types } = makeFakeRepo({ builtEditors: ['design', 'whiteboard', 'motion'] });
    const skill = join(repo, 'skills', 'open-artifacts');
    const vendor = join(skill, 'vendor');
    vendorTypes({ repo, vendor, types });
    assert.equal(existsSync(join(vendor, 'type-server', 'editors', 'motion', 'index.html')), true);
    assert.equal(existsSync(join(vendor, 'artifact-types', 'motion', 'scripts', 'cli.mjs')), true);
    assert.equal(existsSync(join(vendor, 'artifact-types', 'page', 'scripts', 'cli.mjs')), false);

    // Populate the rest of the skill vendor files and confirm completeness check passes.
    touch(join(skill, 'scripts', 'open-artifacts.mjs'));
    touch(join(vendor, 'open-artifacts.mjs'));
    touch(join(vendor, 'runtime.json'), '{}');
    touch(join(vendor, 'CHANGELOG.md'), '# Changelog\n');
    touch(join(vendor, 'shell', 'index.html'));
    touch(join(vendor, 'home', 'index.html'));
    touch(join(vendor, 'frame-host', 'frame-host.mjs'));
    mkdirSync(join(vendor, 'harnesses'), { recursive: true });
    // The agent apps' plugins without the skill (scripts/plugin-wrappers.mjs), which the `agents` command assembles.
    for (const path of requiredAgentPluginEntries()) mkdirSync(join(skill, path), { recursive: true });
    // The old entry and bundle (scripts/legacy-runtime.mjs) are part of a whole runtime folder.
    assert.deepEqual(missingSkillVendorFiles(skill, { repo, types }), ['scripts/open-artifact.mjs', 'vendor/open-artifact.mjs']);
    touch(join(skill, 'scripts', 'open-artifact.mjs'));
    touch(join(vendor, 'open-artifact.mjs'));
    assert.deepEqual(missingSkillVendorFiles(skill, { repo, types }), []);
    assert.doesNotThrow(() => assertSkillVendorComplete(skill, { repo, types, label: 'test' }));

    // Removing one editor page must fail the downstream packaging check.
    rmSync(join(vendor, 'type-server', 'editors', 'motion', 'index.html'));
    assert.throws(
      () => assertSkillVendorComplete(skill, { repo, types, label: 'plugins build' }),
      /plugins build:.*missing vendor\/type-server\/editors\/motion\/index\.html/,
    );
  });
});

describe('each file of the vendored type server once', () => {
  const filesOf = (dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .sort();

  /** A server with what editors have in common, beside a daemon with the same Shell but for one file. */
  function makeServer() {
    const root = mkdtempSync(join(tmpdir(), 'oa-keep-once-'));
    dirs.push(root);
    const vendor = join(root, 'vendor');
    const server = join(vendor, 'type-server');
    const files = {
      'cli.mjs': 'cli',
      'support.js': 'support',
      'sheets.wasm': 'engine',
      'shell/index.html': 'shell page',
      'shell/assets/index-a.js': 'shell code',
      'shell/assets/old.js': 'built at another time',
      'editors/sheets/index.html': 'same page',
      'editors/sheets/assets/engine-x1.wasm': 'engine',
      'editors/sheets/assets/inter.woff2': 'font',
      'editors/sheets/assets/sheets.js': 'sheets',
      'editors/docs/index.html': 'same page',
      'editors/docs/draw.html': 'draw',
      'editors/docs/assets/inter.woff2': 'font',
      'editors/docs/assets/nested/copy.woff2': 'font',
      'editors/docs/assets/theme.css': 'shell css',
      'editors/slides/index.html': 'slides',
      'editors/slides/assets/inter.woff2': 'font of another build',
    };
    for (const [path, text] of Object.entries(files)) touch(join(server, path), text);
    touch(join(vendor, 'shell', 'index.html'), 'shell page');
    touch(join(vendor, 'shell', 'assets', 'index-a.js'), 'shell code');
    touch(join(vendor, 'shell', 'assets', 'old.js'), 'built now');
    touch(join(vendor, 'shell', 'assets', 'index-a.css'), 'shell css');
    return { vendor, server, files };
  }

  it('finds every file by its place with its own bytes, and keeps no two that are the same', () => {
    const { vendor, server, files } = makeServer();
    const { moved, types } = keepOnce(server, vendor);
    for (const [path, text] of Object.entries(files)) {
      const at = existsSync(join(server, path)) ? path : moved[path];
      assert.ok(at, `${path} is nowhere`);
      assert.equal(readFileSync(join(server, at), 'utf8'), text, path);
    }
    assert.deepEqual(moved['shell/index.html'], '../shell/index.html');
    assert.deepEqual(moved['editors/sheets/assets/engine-x1.wasm'], 'sheets.wasm');
    assert.deepEqual(moved['editors/docs/assets/theme.css'], '../shell/assets/index-a.css');
    assert.equal(new Set([moved['editors/docs/assets/inter.woff2'], moved['editors/docs/assets/nested/copy.woff2'], moved['editors/sheets/assets/inter.woff2']]).size, 1);
    assert.match(moved['editors/docs/assets/inter.woff2'], /^shared\/[0-9a-f]{16}\.woff2$/);
    // Not the same bytes, or an editor's own page: it stays where it is.
    for (const path of ['shell/assets/old.js', 'editors/slides/assets/inter.woff2', 'editors/sheets/index.html', 'editors/docs/index.html']) assert.ok(existsSync(join(server, path)), path);
    assert.equal(filesOf(server).filter((path) => readFileSync(join(server, path), 'utf8') === 'font').length, 1);
    assert.equal(existsSync(join(server, 'editors/docs/assets')), false, 'a folder left empty goes');
    assert.deepEqual(JSON.parse(readFileSync(join(server, 'files.json'), 'utf8')), { moved, types });
    assert.deepEqual(types['sheets.wasm'], ['sheets']);
  });

  it('knows a moved file from a missing one', () => {
    const { vendor, server } = makeServer();
    keepOnce(server, vendor);
    assert.ok(!missingTypeServerFiles(server, ['sheets', 'docs']).includes('shell/index.html'));
    rmSync(join(vendor, 'shell', 'index.html'));
    assert.ok(missingTypeServerFiles(server, ['sheets', 'docs']).includes('shell/index.html'));
  });

  it('keeps the Shell of a server that is vendored without a daemon beside it', () => {
    const { vendor, server } = makeServer();
    rmSync(join(vendor, 'shell'), { recursive: true });
    const { moved } = keepOnce(server, vendor);
    assert.equal(moved['shell/index.html'], undefined);
    assert.ok(existsSync(join(server, 'shell/index.html')));
  });
});
