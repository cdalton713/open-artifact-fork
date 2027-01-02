/**
 * The rules of default design systems both libraries share: a folder's chain, the system a folder inherits (passing
 * over one that no longer applies), the systems a folder may name, and the default put first in a list.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { folderChainIds, folderDesignSystemChoices, inheritedDesignSystem, withDefaultFirst, type DesignSystemFolder } from '../src/index.ts';

const tree = (...folders: DesignSystemFolder[]) => new Map(folders.map((folder) => [folder.id, folder]));

describe('default design systems', () => {
  const byId = tree(
    { id: 'top', parentId: null, designSystem: 'art_top' },
    { id: 'mid', parentId: 'top' },
    { id: 'low', parentId: 'mid', designSystem: 'art_low' },
    { id: 'leaf', parentId: 'low' },
    { id: 'loop', parentId: 'loop' },
  );

  it('walks a folder up to the top level, once even through a loop', () => {
    assert.deepEqual(folderChainIds(byId, 'leaf'), ['leaf', 'low', 'mid', 'top']);
    assert.deepEqual(folderChainIds(byId, 'loop'), ['loop']);
    assert.deepEqual(folderChainIds(byId, null), []);
    assert.deepEqual(folderChainIds(byId, 'gone'), []);
  });

  it('inherits the nearest one that applies, and says which folder named it', () => {
    const all = () => true;
    assert.deepEqual(inheritedDesignSystem(byId, 'leaf', all), { system: 'art_low', from: 'low' });
    assert.deepEqual(inheritedDesignSystem(byId, 'mid', all), { system: 'art_top', from: 'top' });
    assert.equal(inheritedDesignSystem(byId, 'loop', all), null);
    // One that no longer applies is passed over, as if the folder named none.
    assert.deepEqual(inheritedDesignSystem(byId, 'leaf', (system) => system !== 'art_low'), { system: 'art_top', from: 'top' });
    assert.equal(inheritedDesignSystem(byId, 'leaf', () => false), null);
    // `applies` gets the chain of the folder that named it, to check where the system is filed.
    const chains: string[][] = [];
    inheritedDesignSystem(byId, 'leaf', (_, chain) => (chains.push([...chain]), false));
    assert.deepEqual(chains, [['low', 'mid', 'top'], ['top']]);
  });

  it('offers a folder only design systems filed in it or above it', () => {
    const artifacts = [
      { id: 'a', type: 'design-system', folderId: 'top' },
      { id: 'b', type: 'design-system', folderId: 'leaf' },
      { id: 'c', type: 'design', folderId: 'top' },
      { id: 'd', type: 'design-system', folderId: null },
    ];
    assert.deepEqual(folderDesignSystemChoices(artifacts, folderChainIds(byId, 'low')).map((a) => a.id), ['a']);
    assert.deepEqual(folderDesignSystemChoices(artifacts, folderChainIds(byId, 'leaf')).map((a) => a.id), ['a', 'b']);
  });

  it('puts the default first and marks it, adding it when the list leaves it out', () => {
    const list = [{ url: 'u1' }, { url: 'u2' }, { url: 'u3' }];
    assert.deepEqual(withDefaultFirst(list, { url: 'u2', default: 'folder' }), [{ url: 'u2', default: 'folder' }, { url: 'u1' }, { url: 'u3' }]);
    assert.deepEqual(withDefaultFirst(list, null), list);
    assert.deepEqual(withDefaultFirst(list, { url: 'u9', default: 'site' }), list);
    assert.deepEqual(withDefaultFirst(list, { url: 'u9', default: 'site' }, () => ({ url: 'u9' }))[0], { url: 'u9', default: 'site' });
  });
});
