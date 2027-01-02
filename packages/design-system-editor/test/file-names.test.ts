import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fileNames } from '../src/files/file-names.ts';

it('names one or two files, and past two the first and how many more', () => {
  assert.equal(fileNames(['assets/logo.svg'], 'en'), 'logo.svg');
  assert.equal(fileNames(['assets/logo.svg', 'README.md'], 'en'), 'logo.svg and README.md');
  assert.equal(fileNames(['assets/logo.svg', 'README.md', 'tokens.json'], 'en'), 'logo.svg and 2 more');
});
