import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstFileBeside } from '../src/files/file-list.ts';

describe('the file shown for a path that is no file', () => {
  const paths = ['README.md', 'assets/Marks/tide.svg', 'assets/Marks/README.md', 'assets/Marks/old/a.svg', 'assets/Badges/daylight.svg'];

  it('is the first file of the folder the path sits in', () => {
    assert.equal(firstFileBeside(paths, 'assets/Marks/gone.svg'), 'assets/Marks/README.md');
    assert.equal(firstFileBeside(paths, 'assets/Badges/'), null, 'a folder path looks in the folder above it');
    assert.equal(firstFileBeside(paths, 'assets/Marks/old'), 'assets/Marks/README.md');
    assert.equal(firstFileBeside(paths, 'gone.md'), 'README.md');
  });

  it('is the first top-level file when the folder is gone too, and none when the folder holds only folders', () => {
    assert.equal(firstFileBeside(paths, 'assets/Empty/gone.svg'), 'README.md');
    assert.equal(firstFileBeside(paths, 'assets/gone.svg'), null);
  });
});
