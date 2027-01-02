import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { takeWriteLock } from '../src/write-lock.ts';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const lockPath = () => join(fs.mkdtempSync(join(tmpdir(), 'open-artifacts-write-lock-')), '.write.lock');
const busy = () => new Error('busy');
const refusal = () => Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM' });

/** The first `times` attempts to make a lock file are refused with EPERM, as Windows does while one is being removed. */
function refuse(times: number): void {
  const open = fs.openSync;
  let left = times;
  mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    if (args[1] === 'wx' && left-- > 0) throw refusal();
    return open(...args);
  });
}

const onPlatform = (value: string) => Object.defineProperty(process, 'platform', { ...platform, value });

afterEach(() => {
  mock.restoreAll();
  Object.defineProperty(process, 'platform', platform);
});

describe('the write lock when the file system refuses it', () => {
  it('waits and tries again on Windows, where a lock being removed answers EPERM', () => {
    const lock = lockPath();
    onPlatform('win32');
    refuse(2);
    const letGo = takeWriteLock(lock, busy);
    assert.ok(fs.existsSync(lock));
    letGo();
    assert.ok(!fs.existsSync(lock));
  });

  it('throws EPERM at once elsewhere', () => {
    onPlatform('linux');
    refuse(1);
    assert.throws(() => takeWriteLock(lockPath(), busy), { code: 'EPERM' });
  });

  it('gives the EPERM itself, not busy, when it lasts past the wait', () => {
    onPlatform('win32');
    refuse(Infinity);
    let now = 0;
    mock.method(Date, 'now', () => (now += 2_000));
    assert.throws(() => takeWriteLock(lockPath(), busy), { code: 'EPERM' });
  });
});
