/** `media.ts`: which `/_media/` paths name an object, and under which key. The serving is in `page-room.test.ts`. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mediaKey } from '../src/media.ts';

describe('mediaKey', () => {
  it('puts the path under the artifact id, decoded', () => {
    assert.equal(mediaKey('art_1', 'journals/IMG_0166.jpg'), 'art_1/journals/IMG_0166.jpg');
    assert.equal(mediaKey('art_1', 'ashton/drive/funeral/a%20b.jpg'), 'art_1/ashton/drive/funeral/a b.jpg');
  });

  it('refuses paths that could leave the prefix or name nothing', () => {
    for (const path of ['', '/x.jpg', 'a//b', 'a/../b', '%2e%2e/x', '.x', 'a%2Fb', 'a%5Cb', 'a%00b', '%E0%A4%A']) {
      assert.equal(mediaKey('art_1', path), null, path);
    }
  });
});
