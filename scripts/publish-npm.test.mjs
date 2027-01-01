/**
 * `scripts/publish-npm.mjs`: in which order a release goes to npm, and what becomes of its deltas. An `npm` that only
 * writes down what it is asked stands in for the real one, so nothing is published and no registry is asked.
 *
 * Run: node --test scripts/publish-npm.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const DELTA = '@openartifactsai/cli-delta';
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for npm: `view` knows the packages in known.json (`name`, `name@version`), `publish` fails for those in failing.json. */
const FAKE_NPM = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const here = __dirname, args = process.argv.slice(2), read = (name) => JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));
if (args[0] === 'view') {
  if (!read('known.json').includes(args[1])) process.exit(1);
  console.log(args[2] === 'version' ? args[1].slice(args[1].lastIndexOf('@') + 1) : args[1]);
} else {
  const pkg = args[0] === 'publish' ? JSON.parse(fs.readFileSync('package.json', 'utf8')) : null;
  fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ args, package: pkg && pkg.name + '@' + pkg.version }) + '\\n');
  if (pkg && read('failing.json').includes(pkg.name + '@' + pkg.version)) process.exit(1);
}
`;

/** Runs publish-npm.mjs on two staged packages and the deltas `from` those versions. */
function run({ args = [], known = [], failing = [], from = ['98.1.0', '98.0.10', '98.0.2'], ci = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oa-publish-')));
  dirs.push(root);
  const stage = (dir, pkg) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  };
  stage(join(root, 'npm', 'cli'), { name: '@openartifactsai/cli', version: '98.2.0', dependencies: { '@openartifactsai/protocol': '98.2.0' } });
  stage(join(root, 'npm', 'protocol'), { name: '@openartifactsai/protocol', version: '98.2.0' });
  for (const version of from) stage(join(root, 'npm-deltas', version), { name: DELTA, version: `98.2.0-from.${version}` });
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), FAKE_NPM);
  chmodSync(join(bin, 'npm'), 0o755);
  writeFileSync(join(bin, 'known.json'), JSON.stringify(known));
  writeFileSync(join(bin, 'failing.json'), JSON.stringify(failing));
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, GITHUB_ACTIONS: ci ? 'true' : '' };
  const done = spawnSync(process.execPath, [join(SCRIPTS, 'publish-npm.mjs'), ...args, '--out', join(root, 'npm')], { env, encoding: 'utf8' });
  const calls = existsSync(join(bin, 'calls.jsonl')) ? readFileSync(join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { code: done.status, out: done.stdout + done.stderr, calls, published: calls.filter((call) => call.package).map((call) => call.package) };
}

const delta = (version) => `${DELTA}@98.2.0-from.${version}`;

// The stand-in is a script with a `#!` line, which Windows does not run; the release runs on Linux.
describe('publishing a release', { skip: process.platform === 'win32' && 'the stand-in for npm is a POSIX script' }, () => {
  it('the packages, dependencies first, then the deltas under their own dist-tag', () => {
    const { code, out, calls, published } = run({ known: [DELTA] });
    assert.equal(code, 0, out);
    assert.deepEqual(published, ['@openartifactsai/protocol@98.2.0', '@openartifactsai/cli@98.2.0', delta('98.1.0'), delta('98.0.10'), delta('98.0.2')]);
    for (const { args, package: name } of calls) {
      assert.equal(args.includes('--tag'), name.startsWith(DELTA), name);
      if (name.startsWith(DELTA)) assert.equal(args[args.indexOf('--tag') + 1], 'delta');
      assert.ok(args.includes('--ignore-scripts'));
    }
    assert.match(out, /2 packages published[\s\S]*3 deltas published/);
  });

  it('a run again publishes what is missing', () => {
    const { code, published } = run({ known: [DELTA, '@openartifactsai/protocol@98.2.0', '@openartifactsai/cli@98.2.0', delta('98.1.0')] });
    assert.equal(code, 0);
    assert.deepEqual(published, [delta('98.0.10'), delta('98.0.2')]);
  });

  it('a delta that fails is a warning, and the next ones go on', () => {
    const { code, out, published } = run({ known: [DELTA], failing: [delta('98.1.0')] });
    assert.equal(code, 0);
    assert.deepEqual(published.slice(2), [delta('98.1.0'), delta('98.0.10'), delta('98.0.2')]);
    assert.match(out, /::warning::npm publish: @openartifactsai\/cli-delta@98\.2\.0-from\.98\.1\.0 failed; updates from 98\.1\.0 download the whole package/);
    assert.match(out, /2 deltas published/);
  });

  it('a package that fails stops the release before any delta', () => {
    const { code, published } = run({ known: [DELTA], failing: ['@openartifactsai/cli@98.2.0'] });
    assert.notEqual(code, 0);
    assert.deepEqual(published, ['@openartifactsai/protocol@98.2.0', '@openartifactsai/cli@98.2.0']);
  });

  it('before a maintainer has claimed the package of the deltas, one warning says how', () => {
    const { code, out, published } = run();
    assert.equal(code, 0);
    assert.deepEqual(published, ['@openartifactsai/protocol@98.2.0', '@openartifactsai/cli@98.2.0']);
    assert.equal(out.match(/::warning::/g).length, 1);
    assert.match(out, /cli-delta is not on npm yet, .*--claim/);
  });

  it('a release without deltas says nothing of them', () => {
    const { code, out } = run({ from: [] });
    assert.equal(code, 0);
    assert.doesNotMatch(out, /delta/);
  });

  it('--claim makes its own delta, of two releases on npm, and never publishes a staged one', () => {
    const everything = ['@openartifactsai/protocol', '@openartifactsai/cli'];
    const dry = run({ args: ['--claim', '--dry-run'], known: everything, ci: false });
    assert.equal(dry.code, 0);
    assert.deepEqual(dry.calls, []);
    assert.match(dry.out, /npm claim: @openartifactsai\/cli-delta, the delta between the two newest releases on npm \(delta\) \(dry run\)/);
    // On npm already: left alone, until its name is given to finish its trust step.
    assert.doesNotMatch(run({ args: ['--claim', '--dry-run'], known: [...everything, DELTA], ci: false }).out, /cli-delta/);
    const again = run({ args: ['--claim', DELTA], known: [...everything, DELTA], ci: false });
    assert.deepEqual(again.calls.map((call) => call.args.slice(0, 3)), [['trust', 'github', DELTA]]);
  });

  it('--trust sets the workflow for the deltas’ package, once', () => {
    const { calls } = run({ args: ['--trust'], ci: false });
    assert.deepEqual(calls.map((call) => call.args[2]), ['@openartifactsai/protocol', '@openartifactsai/cli', DELTA]);
    assert.deepEqual(run({ args: ['--trust', DELTA], ci: false }).calls.map((call) => call.args[2]), [DELTA]);
  });
});

it('the deltas’ package is among the names a mirror is asked to copy, and not in the publishing order', () => {
  const names = execFileSync(process.execPath, [resolve(SCRIPTS, 'build-npm.mjs'), '--names'], { encoding: 'utf8' }).trim().split('\n');
  assert.ok(names.includes(DELTA) && names.includes('@openartifactsai/cli') && names.includes('@openartifactsai/media-providers'));
  const asked = execFileSync(process.execPath, [resolve(SCRIPTS, 'publish-npm.mjs'), '--sync-mirror', '--dry-run'], { encoding: 'utf8' });
  assert.match(asked, /%40openartifactsai%2Fcli-delta\/syncs \(dry run\)/);
});
