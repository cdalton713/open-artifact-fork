#!/usr/bin/env node
/**
 * Builds dsh-open-artifacts. DSH links a plugin folder in place and installs none of its dependencies, so everything
 * the plugin runs is in these files:
 *
 *   lib/index.js   the server half (src/server/index.ts), one Node ESM file with the protocol and @openartifactsai/harness-kit in it
 *   lib/client.js  the browser half (src/client/index.tsx), CommonJS in the app's `window.__ModuleLoader__.load`
 *                  wrapper, with React and the app's platform modules left to the loader
 *   vendor/        the daemon (`open-artifacts.mjs`), the built Shell and home pages, frame-host (the type server from dist/daemon/frame-host), the harness profiles, the type server (type-server/) and the built-in types that run it;
 *                  missing or incomplete build outputs fail the build (pass `--no-vendor` to skip vendoring); and `runtime.json`, the daemon's version and protocols
 *   scripts/open-artifacts.mjs  the open-artifacts skill's launcher (skills/open-artifacts/scripts/open-artifacts.mjs), so this
 *                  folder is a runtime folder: the daemon records it from the plugin's `hello`, and another harness on
 *                  this computer can start it
 *   scripts/open-artifact.mjs, vendor/open-artifact.mjs  the entry's and the bundle's names before the rename, shims
 *                  that run the two above, so the harness-kit and daemon of 0.22 take the folder for a runtime too
 *                  (scripts/legacy-runtime.mjs)
 *   LICENSE, NOTICE the repository's license files, copied here so the npm package carries them
 *   CHANGELOG.md   the repository's release notes: the page's version badge and changelog (src/server/changelog.ts)
 *   skills/open-artifacts/SKILL.md  the skill from the protocol's template, the file the skill candidate's `path` names
 *
 * The page is @openartifactsai/library-page, bundled into lib/client.js. Its CSS is plain CSS on the page's own
 * `--oa-page-*` tokens, with every class prefixed; src/client/styles.ts maps those tokens onto the app's design tokens.
 *
 *   node plugins/dsh/scripts/build.mjs
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { PROTOCOL_MAX, PROTOCOL_MIN } from '../../../packages/protocol/src/harness.ts';
import { LEGACY_RUNTIME_FILES, writeLegacyBundle } from '../../../scripts/legacy-runtime.mjs';
import { readBuiltinTypeIds, vendorTypes } from '../../../scripts/vendor-types.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(root, '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** The modules the app's loader provides to a client bundle; nothing else may stay a `require`. */
const PLATFORM_MODULES = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'];

const warn = (message) => console.warn(`dsh-open-artifacts build: ${message}`);
// The built-in types: the protocol's list (BUILTIN_TYPE_IDS), which the daemon and a site share.
const BUILTIN_TYPES = readBuiltinTypeIds(repo);
const log = (message) => console.log(`dsh-open-artifacts build: ${message}`);

// ---------------------------------------------------------------- bundles

function buildServer() {
  buildSync({
    entryPoints: [join(root, 'src', 'server', 'index.ts')],
    outfile: join(root, 'lib', 'index.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'warning',
    banner: { js: `// ${pkg.name} ${pkg.version}: the DSH plugin (server half). Built by scripts/build.mjs; do not edit.` },
  });
}

/** The client bundle in the app's module loader wrapper. */
function buildClient() {
  const result = buildSync({
    entryPoints: [join(root, 'src', 'client', 'index.tsx')],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    jsx: 'automatic',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'warning',
    external: PLATFORM_MODULES,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const body = result.outputFiles[0].text
    .split('\n')
    .filter((line) => !/^\/\/ (src|scripts|\.\.\/|node_modules)\//.test(line))
    .map((line) => (line ? `\t\t${line}` : line))
    .join('\n');
  const out = [
    `// ${pkg.name} ${pkg.version}: the DSH plugin (browser half). Built by scripts/build.mjs; do not edit.`,
    'window.__ModuleLoader__.load({',
    `\tid: ${JSON.stringify(pkg.name)},`,
    '\tfactory: (require) => {',
    '\t\tvar module = { exports: {} };',
    '\t\tvar exports = module.exports;',
    body,
    '\t\treturn module.exports;',
    '\t},',
    '});',
    '',
  ].join('\n');
  const stray = [...out.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]).filter((id) => !PLATFORM_MODULES.includes(id));
  if (stray.length > 0) throw new Error(`lib/client.js requires modules the app does not provide: ${[...new Set(stray)].join(', ')}`);
  writeFileSync(join(root, 'lib', 'client.js'), out);
}

// ---------------------------------------------------------------- vendor

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

/** Copies a folder into vendor/, leaving out node_modules; fails when a required build output is missing. */
function vendorCopy(from, to, what) {
  if (!isDir(from)) throw new Error(`dsh-open-artifacts build: ${what} (${relative(repo, from)}) is missing; run npm run build first.`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, filter: (path) => basename(path) !== 'node_modules' });
}

function buildVendor() {
  const vendor = join(root, 'vendor');
  mkdirSync(vendor, { recursive: true });
  const entry = join(repo, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
  if (!existsSync(entry)) throw new Error(`dsh-open-artifacts build: the daemon (${relative(repo, entry)}) is missing.`);
  // The plugin starts this file: without it the plugin has no daemon of its own, so a failed bundle fails the build.
  try {
    buildSync({
      entryPoints: [entry],
      outfile: join(vendor, 'open-artifacts.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      charset: 'utf8',
      legalComments: 'none',
      logLevel: 'silent',
      // Bundled ESM still meets CommonJS dependencies that call require().
      banner: { js: "import { createRequire as __openArtifactsCreateRequire } from 'node:module'; const require = __openArtifactsCreateRequire(import.meta.url);" },
    });
  } catch (error) {
    rmSync(join(vendor, 'open-artifacts.mjs'), { force: true });
    throw new Error(`dsh-open-artifacts build: the daemon did not bundle into vendor/open-artifacts.mjs: ${error.message.split('\n')[0]}`, { cause: error });
  }
  vendorCopy(join(repo, 'dist', 'daemon', 'shell'), join(vendor, 'shell'), 'the Shell');
  vendorCopy(join(repo, 'dist', 'daemon', 'home'), join(vendor, 'home'), 'the home page');
  // The daemon looks for it next to itself: vendor/frame-host/frame-host.mjs.
  vendorCopy(join(repo, 'dist', 'daemon', 'frame-host'), join(vendor, 'frame-host'), 'frame-host');
  vendorCopy(join(repo, 'packages', 'daemon', 'harnesses'), join(vendor, 'harnesses'), 'the harness profiles');
  // The built-in types, with one type server for them all, not a copy in each (scripts/vendor-types.mjs).
  vendorTypes({ repo, vendor, types: BUILTIN_TYPES, warn });
  buildRuntimeFolder(vendor);
}

/**
 * What makes the plugin folder a runtime folder (harness-kit `runtimeInfo`): `scripts/open-artifacts.mjs`, the skill's
 * launcher, which runs `vendor/open-artifacts.mjs` with the vendored folders, and `vendor/runtime.json`, the version
 * and the protocol range of the daemon just bundled.
 */
function buildRuntimeFolder(vendor) {
  const launcher = join(repo, 'skills', 'open-artifacts', 'scripts', 'open-artifacts.mjs');
  if (!existsSync(join(vendor, 'open-artifacts.mjs'))) return;
  if (!existsSync(launcher)) return warn('the launcher: skills/open-artifacts/scripts/open-artifacts.mjs is not there; scripts/open-artifacts.mjs skipped.');
  cpSync(launcher, join(root, 'scripts', 'open-artifacts.mjs'));
  // The 0.22 entry beside it (the skill's tracked shim) and the 0.22 bundle name beside the daemon.
  const [legacyEntry] = LEGACY_RUNTIME_FILES;
  cpSync(join(repo, 'skills', 'open-artifacts', legacyEntry), join(root, legacyEntry));
  writeLegacyBundle(vendor);
  writeFileSync(join(vendor, 'runtime.json'), `${JSON.stringify({ version: pkg.version, protocols: { min: PROTOCOL_MIN, max: PROTOCOL_MAX } }, null, 2)}\n`);
  cpSync(join(repo, 'CHANGELOG.md'), join(vendor, 'CHANGELOG.md'));
}

// ---------------------------------------------------------------- main

/**
 * skills/open-artifacts/SKILL.md: the protocol's template as the kit renders it without a daemon (no installed types),
 * so the skill candidate's `path` names a real file. DSH's registry reads the skill through the provider's `get`,
 * which renders it fresh each time (src/server/skill.ts).
 */
export async function writeSkill(into = root) {
  const { localSkill } = await import('../../../packages/harness-kit/src/skill.ts');
  const { renderedSkillFile } = await import('../../../packages/protocol/src/skill.ts');
  const { SKILL_RENDER, skillFile } = await import('../src/server/skill.ts');
  const file = skillFile(into);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderedSkillFile(localSkill({ ...SKILL_RENDER, agentName: 'Agent' })));
  return file;
}

/** The whole build; `--no-vendor` leaves vendor/ as it is. */
async function main() {
  mkdirSync(join(root, 'lib'), { recursive: true });
  for (const file of ['LICENSE', 'NOTICE', 'CHANGELOG.md']) cpSync(join(repo, file), join(root, file));
  buildServer();
  log('lib/index.js');
  buildClient();
  log('lib/client.js');
  await writeSkill();
  log('skills/open-artifacts/SKILL.md');
  if (process.argv.includes('--no-vendor')) log('vendor/ skipped (--no-vendor)');
  else {
    buildVendor();
    log('vendor/');
  }
}

// Run as a script; imported (to check the CSS scoping), it only exports.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
