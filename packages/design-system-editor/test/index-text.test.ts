import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { indexText } from '../src/sync/index-text.ts';

describe('index text', () => {
  it('writes replacement characters escaped and reads back the same', () => {
    const index = { title: 'Caf\ufffd', assetGroups: {} };
    const text = indexText(index);
    assert.equal(text, '{\n  "title": "Caf\\ufffd",\n  "assetGroups": {}\n}\n');
    assert.deepEqual(JSON.parse(text), index);
  });
});
