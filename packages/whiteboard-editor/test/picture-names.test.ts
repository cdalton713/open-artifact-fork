import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAutomaticPictureName, isPastedFileName } from '../src/lib/picture-names.ts';

describe('alt text that is only a file name', () => {
  it('knows one name without spaces, whatever it says', () => {
    for (const name of ['IMG_2043.jpg', 'team-offsite.png', ' cat.HEIC ', '.png', 'film.webm']) assert.ok(isAutomaticPictureName(name), name);
    for (const name of ['cat', 'cat.txt', 'A red barn']) assert.ok(!isAutomaticPictureName(name), name);
  });

  it('knows the names screen captures, cameras and chat apps give', () => {
    for (const name of [
      'Screenshot 2026-12-24 at 10.11.12 AM.png',
      'Screenshot 2026-12-24 at 10.11.12\u202fAM.png',
      'Screen Shot from 2026-12-24.png',
      'Screen Recording 2026-12-24 at 10.11.12.mov',
      'WhatsApp Image 2026-12-01 at 09.10.11 (2).jpeg',
      'Untitled copy 3.png',
      'IMG_2043 (1).jpg',
      'DSCF0012 copy.tiff',
      'image [2].png',
    ]) assert.ok(isAutomaticPictureName(name), name);
  });

  it('keeps words a person wrote', () => {
    for (const name of ['team offsite.png', 'Photo of Ana.jpg', 'photo1 copy.png', 'imgs 2.png', 'Screen  shot 2.png', 'caf\u00e9 2.png', 'image 2 & 3.png']) assert.ok(!isAutomaticPictureName(name), name);
  });

  it('is judged more narrowly for a pasted picture', () => {
    for (const name of ['team-offsite.png', 'Screenshot 2026-12-24 at 10.11.12 AM.png', 'screen shot of the plan.png', 'image (12).png']) assert.ok(isPastedFileName(name), name);
    for (const name of ['WhatsApp Image 2026-12-01 at 09.10.11 (2).jpeg', 'Untitled copy 3.png', 'image (a).png', 'image 2.png', '.png']) assert.ok(!isPastedFileName(name), name);
    assert.ok(isPastedFileName(`screenshot ${'a'.repeat(80)}.png`));
    assert.ok(!isPastedFileName(`screenshot ${'a'.repeat(81)}.png`));
  });
});
