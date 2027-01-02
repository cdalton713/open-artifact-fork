/**
 * `open-artifacts types --help` prints the `types` commands. It used to fall into `types --workspace <dir>`'s branch
 * (any `--…` lists) and print the types as JSON.
 */

import { TEST_HOME } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function run(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const result = await runTestCli(args);
  return { code: result.code, out: result.stdout, err: result.stderr };
}

test('types --help, -h and help print the types commands, not the list', async () => {
  for (const flag of ['--help', '-h', 'help']) {
    const shown = await run(['types', flag]);
    assert.equal(shown.code, 0, shown.err);
    assert.doesNotMatch(shown.out, /^\s*[[{]/, `types ${flag} printed JSON`);
    for (const command of ['types [list]', 'types new <id>', 'types check', 'types pack', 'types install', 'types publish <id>']) {
      assert.ok(shown.out.includes(`open-artifacts ${command}`), `types ${flag} names ${command}:\n${shown.out}`);
    }
    assert.doesNotMatch(shown.out, /open-artifacts (remote|harness|daemon) /, 'only the types lines');
  }
  // `types --workspace <dir>` still lists.
  const listed = await run(['types', '--workspace', TEST_HOME]);
  assert.equal(listed.code, 0, listed.err);
  assert.ok(Array.isArray(JSON.parse(listed.out)));
});

test('the usage names types publish and publish --with-type', async () => {
  const shown = await run(['--help']);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /open-artifacts types publish <id>/);
  assert.match(shown.out, /open-artifacts publish <id\|folder> \[--remote <name>\] \[--with-type\]/);
});
