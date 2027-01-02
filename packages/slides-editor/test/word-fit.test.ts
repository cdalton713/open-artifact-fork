import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fitWords } from '../src/lib/word-fit.ts';

describe('choices that show as segments or as a menu', () => {
  const words = 'Top left\nCenter';

  it('stay segments while the words fit, within half a pixel', () => {
    assert.equal(fitWords(null, words, 180, 0), null);
    assert.equal(fitWords(null, words, 180, 0.5), null);
    assert.equal(fitWords(null, words, 180, null), null);
  });

  it('become a menu, and segments again at the width the words need', () => {
    const tight = fitWords(null, words, 120, 14);
    assert.deepEqual(tight, { words, needs: 134 });
    assert.equal(fitWords(tight, words, 133, null), tight);
    assert.equal(fitWords(tight, words, 134, null), null);
  });

  it('measure other words anew', () => {
    const tight = fitWords(null, words, 120, 14);
    assert.equal(fitWords(tight, 'Links\nMitte', 120, 0), null);
    assert.deepEqual(fitWords(tight, 'Links oben\nMitte', 120, 3), { words: 'Links oben\nMitte', needs: 123 });
  });
});
