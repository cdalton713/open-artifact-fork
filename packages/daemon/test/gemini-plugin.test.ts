/**
 * The Gemini app's plugin (`plugins/gemini`): its `plugin.json` carries this build's version; the build writes it whole
 * (a light skill with the launcher bundled, and `mcp.sh`, the line Gemini runs), without its sources or READMEs; and
 * `mcp.sh`, run as Gemini runs it (`/bin/sh`, in the temporary folder), finds Node.js and runs the launcher with the
 * bridge's arguments as harness `gemini`.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import pkg from '../package.json' with { type: 'json' };

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PLUGIN = join(REPO, 'plugins', 'gemini');

test('plugin.json: Open Artifacts at this build’s version', () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, 'plugin.json'), 'utf8')) as { name: string; version: string };
  assert.deepEqual([manifest.name, manifest.version], ['open-artifacts', (pkg as { version: string }).version]);
});

test('the plugin the build writes: mcp.sh and the light skill, no sources; mcp.sh runs the launcher as Gemini would', { skip: process.platform === 'win32' && 'Gemini is a macOS app' }, async () => {
  const { writeWrapper, LEFT_OUT, AGENT_PLUGIN_WRAPPERS, LIGHT_SKILL } = (await import(pathToFileURL(join(REPO, 'scripts', 'plugin-wrappers.mjs')).href)) as {
    writeWrapper: (options: { repo: string; name: string; target: string }) => void;
    LEFT_OUT: Record<string, string[]>;
    AGENT_PLUGIN_WRAPPERS: string[];
    LIGHT_SKILL: Record<string, unknown>;
  };
  assert.ok(AGENT_PLUGIN_WRAPPERS.includes('gemini'), 'the skill carries it for `agents install gemini`');
  assert.ok(LIGHT_SKILL.gemini, 'a light skill: no runtime inside');
  assert.deepEqual(LEFT_OUT.gemini, ['src', 'README.md', 'README.zh-CN.md']);
  const target = join(tempDir('open-artifacts-gemini-build-'), 'open-artifacts');
  writeWrapper({ repo: REPO, name: 'gemini', target });
  assert.deepEqual(readdirSync(target).sort(), ['LICENSE', 'NOTICE', 'mcp.sh', 'plugin.json', 'skills']);
  assert.equal(statSync(join(target, 'mcp.sh')).mode & 0o111, 0o111, 'executable, though Gemini runs it with /bin/sh');
  const skill = join(target, 'skills', 'open-artifacts');
  assert.deepEqual(readdirSync(join(skill, 'scripts')), ['open-artifacts.mjs']);
  assert.equal(existsSync(join(skill, 'vendor')), false, 'no runtime inside: the launcher finds or downloads it');
  const launcher = join(skill, 'scripts', 'open-artifacts.mjs');
  assert.deepEqual([...new Set(readFileSync(launcher, 'utf8').match(/from ["'][^"']+["']/g))].filter((from) => !/["']node:/.test(from)), []);

  // As Gemini runs it: `/bin/sh mcp.sh`, in the temporary folder, with no PATH of a shell but the one node is in. With
  // no runtime here and no registry to reach, the launcher says the download failed: mcp.sh found node and ran it.
  const home = tempDir('open-artifacts-gemini-runtime-home-');
  const env = {
    HOME: tempDir('open-artifacts-gemini-user-'),
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    OPEN_ARTIFACTS_HOME: home,
    OPEN_ARTIFACTS_REGISTRY: 'http://127.0.0.1:9/',
    OPEN_ARTIFACTS_MACHINE_POLICY: join(home, 'no-policy.json'),
  };
  const run = spawnSync('/bin/sh', [join(target, 'mcp.sh')], { cwd: tmpdir(), env, encoding: 'utf8', input: '', timeout: 60_000 });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, new RegExp(`@openartifactsai/cli@${(pkg as { version: string }).version.replace(/\./g, '\\.')}`), 'the launcher, about the version it was built with');
  assert.equal(existsSync(join(home, 'runtime')), false, 'nothing downloaded');
});
