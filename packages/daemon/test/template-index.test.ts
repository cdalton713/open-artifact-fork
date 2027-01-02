import './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { files } from '../src/paths.ts';
import { promptTypes, quickstartCandidates } from '../src/template-discovery.ts';
import { installedEntry } from '../src/type-packages.ts';
import type { TypeInfo } from '../src/types.ts';

const index = files.typesIndex();
const kits = Array.from({ length: 100 }, (_, i) => ({ id: `kit-${i}`, title: `Kit ${i}`, scope: 'installed', base: ['docs'] }) as TypeInfo);

function writeIndex(name: string): void {
  const types = Object.fromEntries(kits.map(({ id }) => [id, { uid: id, marketplace: { slug: `original-${id}`, name } }]));
  writeFileSync(index, JSON.stringify({ version: 1, types }));
}

test('installedEntry reads its index once for a hit and ignores inherited keys', ({ mock }) => {
  writeIndex('team');
  const reads = mock.method(files, 'typesIndex');
  assert.equal(installedEntry('kit-0')?.marketplace?.name, 'team');
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(installedEntry('constructor'), null);
});

for (const [name, list] of Object.entries({
  quickstart: (types: TypeInfo[]) => quickstartCandidates(types, () => new Map()),
  prompt: (types: TypeInfo[]) => promptTypes(types, new Set(), () => new Map()),
})) {
  test(`${name}: read types.json once per list with installed templates and see changes on the next call`, ({ mock }) => {
    writeIndex('team');
    const reads = mock.method(files, 'typesIndex');
    const own = list([{ ...kits[0]!, scope: 'user' }, { ...kits[1]!, scope: 'builtin', base: [] }]);
    assert.equal(reads.mock.callCount(), 0);
    assert.deepEqual(own.map((t) => t.source), ['local', 'builtin']);
    assert.equal(own[0]!.entry, null);

    const all = list(kits);
    assert.equal(reads.mock.callCount(), 1);
    assert.deepEqual(all.map((t) => t.entry), kits.map((kit) => `original-${kit.id}@team`));

    writeIndex('changed');
    assert.equal(list(kits)[0]!.entry, 'original-kit-0@changed');
    assert.equal(reads.mock.callCount(), 2);
  });
}
