/**
 * The deltas between two runtimes, in memory: the content digest, the format and what it refuses, making one and
 * applying it. Installing by one is in runtime-delta-update.test.ts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { contentDigest, deltaVersion, fileDigest, sha256 } from '../src/runtime-content.ts';
import { contentOf, makeDelta, packer, proveDelta, treeOf } from '../src/runtime-delta-build.ts';
import { BaseMismatch, applyDelta, checkDelta, readDelta, readsDeltas, shippedWhole, type DeltaManifest } from '../src/runtime-delta.ts';
import { readTarball } from '../src/runtime-download.ts';
import { copyOf, deltaPackage, noise, pair } from './runtime-delta-fixtures.ts';
import { tarball } from './runtime-fixtures.ts';

const PAIR = { from: '98.1.0', to: '98.2.0' };
const { older, newer, delta } = await pair(PAIR.from, PAIR.to);
const content = String(newer.says.content);

/** Applies a delta to the older release in memory; what it wrote. */
async function applied(made = delta, options: { content?: string; base?: Map<string, { data: Buffer }> } = {}): Promise<Map<string, { executable: boolean; data: Buffer }>> {
  const out = new Map<string, { executable: boolean; data: Buffer }>();
  await applyDelta(made, {
    content: options.content ?? content,
    read: async (path) => (options.base ?? older.tree).get(path)?.data ?? null,
    write: async (path, executable, data) => void out.set(path, { executable, data }),
  });
  return out;
}

/** The delta with its `delta.json` changed. */
function spoiled(change: (manifest: DeltaManifest) => unknown): { manifest: unknown; bin: Buffer } {
  const manifest = copyOf(delta.manifest);
  return { manifest: change(manifest) ?? manifest, bin: delta.bin };
}

const fileOf = (manifest: DeltaManifest, path: string): DeltaManifest['files'][number] => manifest.files.find((file) => file.path === path)!;

test('the content digest: one definition, by path, without its own field', () => {
  const pkg = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
  const files = (own: Buffer): Parameters<typeof contentDigest>[0] => [
    { path: 'scripts/a.mjs', executable: true, digest: fileDigest('scripts/a.mjs', Buffer.from('a')) },
    { path: 'package.json', executable: false, digest: fileDigest('package.json', own) },
  ];
  const made = contentDigest(files(pkg({ name: 'x', version: '1.0.0', openArtifacts: { protocols: { min: 1, max: 1 }, deltas: { '0.9.0': 10 } } })));
  // Daemons already installed compute it: another definition would end their deltas. It changes only with a new field.
  assert.equal(made, '0b541d45c46b863dbd3723b3e3ac77d1a5940cb81545ea366fa67d9d97fa1e16');
  // The order of keys, the spaces and the digest itself do not count; what the package says does.
  const same = Buffer.from('{\n "openArtifacts": {"content": "x", "deltas": {"0.9.0": 10}, "protocols": {"max": 1, "min": 1}},\n "version": "1.0.0", "name": "x"}');
  assert.equal(contentDigest([...files(same)].reverse()), made);
  assert.notEqual(contentDigest(files(pkg({ name: 'x', version: '1.0.0', openArtifacts: { protocols: { min: 1, max: 1 }, deltas: { '0.9.0': 11 } } }))), made);
  assert.notEqual(contentDigest([...files(same)].map((file) => ({ ...file, executable: false }))), made);
  // Only the one at the root is the package's own.
  assert.equal(fileDigest('vendor/package.json', same), sha256(same));
  // A key that is not an ordinary one counts too.
  assert.notEqual(fileDigest('package.json', Buffer.from('{"__proto__":{"a":1}}')), fileDigest('package.json', Buffer.from('{}')));
});

test('a delta makes the new version out of the old one, and is small', async () => {
  const made = await applied();
  assert.deepEqual([...made.keys()].sort(), [...newer.tree.keys()].sort());
  for (const [path, file] of newer.tree) {
    assert.ok(made.get(path)!.data.equals(file.data), path);
    assert.equal(made.get(path)!.executable, path.startsWith('scripts/'), path);
  }
  const { files } = delta.manifest;
  const entry = (path: string): (typeof files)[number] => fileOf(delta.manifest, path);
  // Not changed, or only moved: no data. Changed, also under another hash in its name: read with the old one.
  assert.deepEqual(entry('vendor/shell/assets/fonts.woff2').base?.path, 'vendor/shell/assets/fonts.woff2');
  assert.equal(entry('vendor/shell/assets/fonts.woff2').data, undefined);
  assert.equal(entry('vendor/type-server/kept.mjs').base?.path, 'vendor/type-server/old/kept.mjs');
  assert.equal(entry('vendor/type-server/kept.mjs').data, undefined);
  assert.equal(entry('vendor/shell/assets/index-Zz_9-xY0.js').base?.path, 'vendor/shell/assets/index-AbCd1234.js');
  assert.ok(entry('vendor/shell/assets/index-Zz_9-xY0.js').data!.length < 200);
  // What carriers of one version have of their own always comes whole.
  for (const file of files) assert.equal(!!file.data && !file.base, shippedWhole(file.path) || file.path === 'vendor/new.txt', file.path);
  assert.ok(shippedWhole('package.json') && shippedWhole('SKILL.md') && shippedWhole('vendor/shell/pwa/icon-192.png') && !shippedWhole('vendor/shell/index.html'));
  assert.ok(deltaPackage(delta).tarball.length * 20 < newer.tarball.length);
  assert.equal(deltaVersion('0.44.2', '0.44.1'), '0.44.2-from.0.44.1');
});

test('the package of a delta is read and checked', async () => {
  const read = readDelta(deltaPackage(delta).tarball, PAIR);
  assert.deepEqual(read.manifest, delta.manifest);
  await proveDelta(read, older.tree, content);
  assert.throws(() => readDelta(deltaPackage(delta).tarball, { ...PAIR, from: '98.0.0' }), /not from 98\.0\.0 to 98\.2\.0/);
  assert.throws(() => readDelta(tarball([{ name: 'package/delta.json', data: '{}' }]), PAIR), /no delta\.bin|of a kind/);
  assert.throws(() => readDelta(tarball([{ name: 'package/delta.json', data: 'no' }, { name: 'package/delta.bin' }]), PAIR), /not JSON/);
  assert.throws(() => readDelta(deltaPackage(delta, { extra: [{ name: 'package/link', type: '2', link: '/etc/passwd' }] }).tarball, PAIR), /symbolic link/);
});

test('a delta.json that is not sound is refused before anything is read or written', () => {
  const cases: Array<[string, (manifest: DeltaManifest) => unknown, RegExp]> = [
    ['another schema', (m) => ({ ...m, schema: 2 }), /of a kind/],
    ['no object', () => [], /of a kind/],
    ['no files', (m) => ({ ...m, files: [] }), /no files/],
    ['too many files', (m) => ({ ...m, files: Array.from({ length: 20_001 }, () => m.files[0]) }), /too many/],
    ['an entry that is none', (m) => ({ ...m, files: [null] }), /path that is none/],
    ['up', (m) => void (m.files[0]!.path = '../evil.txt'), /leaves its folder/],
    ['up, later', (m) => void (m.files[0]!.path = 'vendor/../../evil.txt'), /leaves its folder/],
    ['absolute', (m) => void (m.files[0]!.path = '/tmp/evil.txt'), /absolute path/],
    ['a drive', (m) => void (m.files[0]!.path = 'C:/evil.txt'), /absolute path/],
    ['backslashes', (m) => void (m.files[0]!.path = 'vendor\\..\\..\\evil.txt'), /unsafe path/],
    ['a NUL', (m) => void (m.files[0]!.path = 'vendor/evil\0.txt'), /unsafe path/],
    ['a path written another way', (m) => void (m.files[0]!.path = './vendor//x.txt'), /unsafe path/],
    ['no path', (m) => void (m.files[0]!.path = ''), /path that is none/],
    ['a long path', (m) => void (m.files[0]!.path = 'a/'.repeat(600) + 'a'), /path that is none/],
    ['the install record', (m) => void (m.files[0]!.path = '.install.json'), /no runtime package holds/],
    ['node_modules', (m) => void (m.files[0]!.path = 'node_modules/x/index.js'), /no runtime package holds/],
    ['twice', (m) => void m.files.push(m.files[0]!), /twice/],
    ['twice where case does not count', (m) => void m.files.push({ ...m.files[0]!, path: m.files[0]!.path.toUpperCase() }), /twice/],
    ['the old file outside', (m) => void (fileOf(m, 'vendor/shell/assets/fonts.woff2').base!.path = '../../secret'), /leaves its folder/],
    ['the old file absolute', (m) => void (fileOf(m, 'vendor/shell/assets/fonts.woff2').base!.path = '/etc/passwd'), /absolute path/],
    ['no digest', (m) => void (m.files[0]!.sha256 = 'x'), /nothing sound/],
    ['a mode that is none', (m) => void (m.files[0]!.mode = -1), /nothing sound/],
    ['a size that is none', (m) => void (m.files[0]!.size = 1.5), /nothing sound/],
    ['a file too large', (m) => void (m.files[0]!.size = 2 ** 40), /nothing sound/],
    ['too much in all', (m) => void m.files.slice(0, 5).forEach((file) => (file.size = 250 << 20)), /too much/],
    ['data past the end', (m) => void (m.files.find((file) => file.data)!.data!.length = 2 ** 30), /no data/],
    ['data before the start', (m) => void (m.files.find((file) => file.data)!.data!.at = -1), /no data/],
    ['from nowhere', (m) => void delete fileOf(m, 'vendor/new.txt').data, /where vendor\/new\.txt comes from/],
    ['a copy of another file', (m) => void (fileOf(m, 'vendor/shell/assets/fonts.woff2').base!.sha256 = sha256('x')), /comes from/],
  ];
  for (const [what, change, message] of cases) {
    const { manifest, bin } = spoiled(change);
    assert.throws(() => checkDelta(manifest, bin, PAIR), (error: { code?: string; message?: string }) => error.code === 'bad_archive' && message.test(error.message ?? ''), what);
  }
});

test('a sound delta that does not make the published version writes nothing', async () => {
  const cases: Array<[string, (manifest: DeltaManifest) => unknown]> = [
    ['one file more', (m) => void m.files.push({ ...fileOf(m, 'vendor/new.txt'), path: 'vendor/evil.mjs' })],
    ['one file fewer', (m) => void m.files.splice(m.files.indexOf(fileOf(m, 'vendor/new.txt')), 1)],
    ['another name', (m) => void (fileOf(m, 'vendor/new.txt').path = 'vendor/New2.txt')],
    ['made executable', (m) => void (fileOf(m, 'vendor/new.txt').mode = 0o755)],
    ['another content', (m) => void Object.assign(fileOf(m, 'vendor/new.txt'), { base: { path: 'vendor/runtime.json', sha256: older.tree.get('vendor/runtime.json')!.sha256 }, sha256: older.tree.get('vendor/runtime.json')!.sha256, size: older.tree.get('vendor/runtime.json')!.data.length, data: undefined })],
  ];
  for (const [what, change] of cases) {
    const { manifest, bin } = spoiled(change);
    let wrote = 0;
    const made = checkDelta(JSON.parse(JSON.stringify(manifest)), bin, PAIR);
    await assert.rejects(applyDelta(made, { content, read: async (path) => older.tree.get(path)?.data ?? null, write: async () => void wrote++ }), (error: { code?: string }) => error.code === 'integrity_failed', what);
    assert.equal(wrote, 0, what);
  }
  await assert.rejects(applied(delta, { content: sha256('another version') }), /as the registry describes it/);
});

test('a package.json that says another digest of itself is refused, the one field the digest leaves out', async () => {
  const tree = new Map(newer.tree);
  const pkg = JSON.parse(tree.get('package.json')!.data.toString()) as { openArtifacts: { content: string } };
  pkg.openArtifacts.content = sha256('a lie');
  const data = Buffer.from(JSON.stringify(pkg));
  tree.set('package.json', { mode: 0o644, data, sha256: sha256(data) });
  assert.equal(contentOf(tree), content);
  const lying = await makeDelta({ ...PAIR, base: older.tree, target: tree });
  await assert.rejects(applied(lying), /as the registry describes it/);
  // Nor may it come from a folder here: whole, or not at all.
  const { manifest, bin } = spoiled((m) => void (fileOf(m, 'package.json').base = { path: 'package.json', sha256: older.tree.get('package.json')!.sha256 }));
  await assert.rejects(applied(checkDelta(manifest, bin, PAIR)), /no whole package\.json/);
});

test('data that is not the file it stands for is refused: another frame, a cut one, one that unpacks to more', async () => {
  const target = fileOf(delta.manifest, 'vendor/open-artifacts.mjs');
  const withFrame = (frame: Buffer): { manifest: unknown; bin: Buffer } => {
    const manifest = copyOf(delta.manifest);
    fileOf(manifest, target.path).data = { at: delta.bin.length, length: frame.length };
    return { manifest, bin: Buffer.concat([delta.bin, frame]) };
  };
  const old = older.tree.get(target.path)!.data;
  const frames: Array<[string, Buffer]> = [
    ['another file', zlib.zstdCompressSync(noise('evil', target.size), { dictionary: old })],
    ['no frame', noise('nothing', 100)],
    ['a cut frame', delta.bin.subarray(target.data!.at, target.data!.at + target.data!.length - 5)],
    ['a bomb', zlib.zstdCompressSync(Buffer.alloc(64 << 20))],
  ];
  for (const [what, frame] of frames) {
    const { manifest, bin } = withFrame(frame);
    await assert.rejects(applied(checkDelta(manifest, bin, PAIR)), (error: { code?: string }) => error.code === 'bad_archive' || error.code === 'integrity_failed', what);
  }
});

test('an old file that is missing or another one is a mismatch of the folder, not of the delta', async () => {
  const without = new Map(older.tree);
  without.delete('vendor/shell/assets/fonts.woff2');
  await assert.rejects(applied(delta, { base: without }), (error: unknown) => error instanceof BaseMismatch && /no vendor\/shell\/assets\/fonts\.woff2/.test(error.message));
  const other = new Map<string, { data: Buffer }>(older.tree);
  other.set('vendor/open-artifacts.mjs', { data: Buffer.from('changed by hand') });
  await assert.rejects(applied(delta, { base: other }), (error: unknown) => error instanceof BaseMismatch && /not the one of 98\.1\.0/.test(error.message));
});

test('a Node whose zstd passes a dictionary over, or that has none, does not read deltas', () => {
  assert.equal(readsDeltas(), true);
  assert.equal(readsDeltas({}), false);
  assert.equal(readsDeltas({ zstdDecompressSync: (data: Parameters<typeof zlib.zstdDecompressSync>[0]) => zlib.zstdDecompressSync(data) } as typeof zlib), false);
});

test('the packer packs a pair of files once, and no more at a time than it may', async () => {
  const pack = packer(2);
  const files = Array.from({ length: 6 }, (_, n) => noise(`file ${n}`, 30_000)).map((data) => ({ mode: 0o644, data, sha256: sha256(data) }));
  const [first, again, ...rest] = await Promise.all([pack(files[0]!), pack(files[0]!), ...files.slice(1).map((file) => pack(file, files[0]))]);
  assert.equal(first, again);
  for (const [n, packed] of rest.entries()) assert.ok(zlib.zstdDecompressSync(packed, { dictionary: files[0]!.data }).equals(files[n + 1]!.data));
});

test('a file that only a folder without case would take for another is no delta', async () => {
  const entries = readTarball(newer.tarball);
  const clash = treeOf([...entries, { ...entries.find((entry) => entry.path === 'vendor/new.txt')!, path: 'vendor/NEW.txt' }]);
  await assert.rejects(makeDelta({ ...PAIR, base: older.tree, target: clash }), /twice/);
});
