import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeFileAtomic } from '../src/paths.ts';

for (const step of ['write', 'rename']) {
  test(`a failed atomic ${step} keeps the original and removes only its own temporary file`, ({ mock }) => {
    const dir = tempDir();
    const file = join(dir, '2.json');
    fs.writeFileSync(file, 'original');
    fs.writeFileSync(join(dir, 'other.tmp'), 'unrelated');
    const failure = Object.assign(new Error(step), { code: step === 'write' ? 'ENOSPC' : 'EPERM' });
    const write = fs.writeFileSync;
    const intercepted = step === 'write'
      ? mock.method(fs, 'writeFileSync', (target: fs.PathOrFileDescriptor) => {
          write(target, 'partial');
          throw failure;
        })
      : mock.method(fs, 'renameSync', () => { throw failure; });
    syncBuiltinESMExports();
    try {
      assert.throws(() => writeFileAtomic(file, 'replacement'), (error) => error === failure);
    } finally {
      intercepted.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['2.json', 'other.tmp']);
    writeFileAtomic(file, Buffer.from('retry'));
    assert.equal(fs.readFileSync(file, 'utf8'), 'retry');
  });
}

test('an atomic write never replaces or removes an existing temporary file', ({ mock }) => {
  const file = join(tempDir(), '2.json');
  mock.method(Date, 'now', () => 1234);
  const taken = `${file}.${process.pid}.1234.tmp`;
  fs.writeFileSync(taken, 'other writer');
  assert.throws(() => writeFileAtomic(file, 'replacement'), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(taken, 'utf8'), 'other writer');
  assert.equal(fs.existsSync(file), false);
});
