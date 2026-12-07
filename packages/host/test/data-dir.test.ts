/**
 * The Node host's data folder: `OA_DATA_DIR`, else `~/.open-artifacts-host`, or `~/.open-artifact-host` (its name
 * before 0.23) while only that one exists, so a host set up then keeps its rooms and accounts.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { dataDirOf } from '../src/node/env.ts';

const user = realpathSync(mkdtempSync(join(tmpdir(), 'oa-host-data-')));
after(() => rmSync(user, { recursive: true, force: true }));

test('OA_DATA_DIR names it; else the new folder, or the old one while only that one is there', () => {
  assert.equal(dataDirOf({ OA_DATA_DIR: join(user, 'mine') }, user), join(user, 'mine'));
  assert.equal(dataDirOf({ OA_DATA_DIR: 'relative' }, user), resolve('relative'));
  assert.equal(dataDirOf({}, user), join(user, '.open-artifacts-host'), 'neither: the new one');
  mkdirSync(join(user, '.open-artifact-host'));
  assert.equal(dataDirOf({}, user), join(user, '.open-artifact-host'), 'a host set up before 0.23');
  mkdirSync(join(user, '.open-artifacts-host'));
  assert.equal(dataDirOf({}, user), join(user, '.open-artifacts-host'), 'both: the new one');
});
