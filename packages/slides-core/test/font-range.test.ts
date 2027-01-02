import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { characterRange, checkDeckIndex, parseDeckIndex, serializeDeckIndex } from '../src/index.ts';

const file = (id: string, more: object) => ({ src: `/_blob/${id.repeat(32)}`, ...more });
const deck = (files: object[]) => JSON.stringify({ v: 2, title: 'Deck', order: [], sections: {}, faces: { sample: { family: 'Sample', files } }, designSystems: [] });

describe('the characters a font file is for', () => {
  it('stay with each file of one weight and style', () => {
    const files = [
      file('a', { weight: '400', unicodeRange: 'U+0000-00FF, U+20AC' }),
      file('b', { weight: '400', unicodeRange: 'u+4e00-9fff,U+30??' }),
      file('c', { weight: '700' }),
    ];
    const { index, error } = parseDeckIndex(deck(files));
    assert.equal(error, undefined);
    assert.deepEqual(index.faces.sample?.files, [files[0], { ...files[1], unicodeRange: 'u+4e00-9fff, U+30??' }, files[2]]);
    assert.deepEqual(parseDeckIndex(serializeDeckIndex(index)).index.faces, index.faces);
    assert.deepEqual(checkDeckIndex(index, new Set()), []);
  });

  it('are left out when CSS would not read them', () => {
    const { index } = parseDeckIndex(deck([file('a', { unicodeRange: 'U+41} body{color:red' }), file('b', { unicodeRange: 65 })]));
    assert.deepEqual(index.faces.sample?.files, [file('a', {}), file('b', {})]);
  });

  it('are a list of characters, spans and wildcards', () => {
    for (const good of ['U+41', 'U+0-10FFFF', 'U+4??', 'U+????', 'U+10????', 'U+26', 'U+0-7F, U+4E00-9FFF']) assert.equal(characterRange(good), good, good);
    assert.equal(characterRange('  U+41 ,U+42  '), 'U+41, U+42');
    for (const bad of ['', ' ', 'U+', '41', 'U+41,', 'U+7F-0', 'U+110000', 'U+0-110000', 'U+4?1', 'U+4??-5FF', 'U+1234567', 'U+41 U+42', 'U+4G', 'all', null, 65, ['U+41']]) {
      assert.equal(characterRange(bad), undefined, String(bad));
    }
  });
});
