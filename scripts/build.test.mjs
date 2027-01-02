import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPTS_DIR, '..');
const BUILD_SCRIPT = resolve(SCRIPTS_DIR, 'build.mjs');

test('build.mjs does not statically import plugins/opencode so Docker builds without plugins/opencode succeed', () => {
  const source = readFileSync(BUILD_SCRIPT, 'utf8');
  assert.doesNotMatch(
    source,
    /^\s*import\s+.*plugins\/opencode/m,
    'scripts/build.mjs must load plugins/opencode checks lazily inside the opencode target',
  );

  // Reproduce the Dockerfile build stage layout where scripts/ and packages/ are copied without plugins/opencode/.
  const sandbox = mkdtempSync(join(tmpdir(), 'oa-build-docker-layout-'));
  try {
    mkdirSync(join(sandbox, 'node_modules', 'esbuild'), { recursive: true });
    cpSync(SCRIPTS_DIR, join(sandbox, 'scripts'), { recursive: true });
    cpSync(join(REPO_ROOT, 'packages', 'harness-kit'), join(sandbox, 'packages', 'harness-kit'), { recursive: true });
    writeFileSync(
      join(sandbox, 'node_modules', 'esbuild', 'package.json'),
      JSON.stringify({ name: 'esbuild', type: 'module', main: 'index.mjs' }),
    );
    writeFileSync(
      join(sandbox, 'node_modules', 'esbuild', 'index.mjs'),
      'export async function build() {}\n',
    );

    const output = execFileSync(process.execPath, [join(sandbox, 'scripts', 'build.mjs'), '--only', 'noop'], {
      cwd: sandbox,
      encoding: 'utf8',
    });
    assert.match(output, /built noop in /);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
