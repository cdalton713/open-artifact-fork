/**
 * Making a type and sharing it between two computers, from the command line (in-process, against each computer's
 * in-process daemon):
 *
 *  - `types new` scaffolds a `page` and a `data` type into the person's folder; both pass `types check` and run.
 *  - On A a page type that declares one network origin passes `types check --for-share`, and `types pack` writes the
 *    package. On B `types install <file>` shows what it asks for and installs nothing without a yes; with `--yes` it is
 *    installed, its sha256 and uid recorded. An artifact of it is told apart as another publisher's.
 *  - B's artifact, zipped, comes into A by `open-artifacts import` with A's own type of the same uid. On B, once the type
 *    is uninstalled, the same zip has no type to open with (`type_missing`) and nothing is left of it.
 *
 * The routes are in type-packages.test.ts and type-authoring.test.ts. What the types' pages do in Chrome, and Settings →
 * Types on the library page, are `e2e/type-packages.test.mjs` and `e2e/custom-types.test.mjs`.
 */

import { tempDir } from './helpers.ts';
import { artifactCall, cli, json, listedType, newComputer, turnOff, turnOn, type Computer } from './cli-computer.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { artifactIdOf } from '@openartifactsai/protocol';

const DECLARED = 'https://declared.invalid';
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('types new', () => {
  let c: Computer;

  before(async () => {
    c = await turnOn(newComputer());
  });
  after(() => turnOff(c));

  it('scaffolds both templates into the user folder, and both pass types check', async () => {
    const notes = json(await cli(c, ['types', 'new', 'trip-notes', '--name', 'Trip notes']));
    assert.equal(notes.scope, 'user');
    assert.equal(notes.dir, path.join(c.types, 'trip-notes'));
    assert.equal(notes.check.ok, true, JSON.stringify(notes.check.errors));
    assert.deepEqual(notes.check.warnings, []);
    const chores = json(await cli(c, ['types', 'new', 'chores', '--template', 'data']));
    assert.equal(readJson(path.join(chores.dir, 'artifact-type.json')).openArtifacts.store, 'db');
    const checked = json(await cli(c, ['types', 'check', 'chores']));
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.capabilities.backed, ['db']);
    const listed = (json(await cli(c, ['types', 'list'])) as Array<Record<string, unknown>>).filter((t) => t.source === 'local').map((t) => [t.id, t.runtime, t.runnable, t.version]);
    assert.deepEqual(listed.sort(), [
      ['chores', 'frame', true, '0.1.0'],
      ['trip-notes', 'frame', true, '0.1.0'],
    ]);
    const again = await cli(c, ['types', 'new', 'trip-notes']);
    assert.notEqual(again.code, 0, 'an existing folder is refused');
    const builtin = await cli(c, ['types', 'new', 'slides']);
    assert.notEqual(builtin.code, 0, 'a built-in id is refused');
  });
});

describe('a type shared between two computers', () => {
  let a: Computer;
  let b: Computer;
  let uid: string;
  let packageFile: string;
  let sha256: string;
  /** What one person sends the other: the type's package, then an artifact made with it. */
  const sent = tempDir('open-artifacts-sent-');
  const zip = path.join(sent, 'porto.zip');

  before(() => {
    a = newComputer();
    b = newComputer();
  });
  after(async () => {
    await turnOff(a);
    await turnOff(b);
  });

  it('A: types new, types check --for-share, types pack', async () => {
    await turnOn(a);
    const made = json(await cli(a, ['types', 'new', 'trip-kit', '--name', 'Trip kit']));
    const manifestFile = path.join(made.dir, 'artifact-type.json');
    const manifest = readJson(manifestFile);
    manifest.openArtifacts = { ...manifest.openArtifacts, network: [DECLARED] };
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    uid = manifest.uid;
    const checked = json(await cli(a, ['types', 'check', 'trip-kit', '--for-share']));
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    const packed = json(await cli(a, ['types', 'pack', 'trip-kit', '--out', sent]));
    assert.equal(packed.file, path.join(sent, 'trip-kit-0.1.0.zip'));
    assert.match(packed.sha256, /^[0-9a-f]{64}$/);
    packageFile = packed.file;
    sha256 = packed.sha256;
  });

  it('B: types install --yes; it lists as installed, with its sha256 recorded', async () => {
    await turnOn(b);
    // Without --yes and no terminal to ask at, nothing is installed.
    const asked = await cli(b, ['types', 'install', packageFile]);
    assert.notEqual(asked.code, 0);
    assert.match(asked.stderr, /no terminal to ask at/);
    assert.match(asked.stderr, /capabilities: artifact, downloads/);
    assert.match(asked.stderr, /network: +https:\/\/declared\.invalid/);
    assert.equal(fs.existsSync(path.join(b.installed, 'trip-kit')), false);

    const installed = json(await cli(b, ['types', 'install', packageFile, '--yes']));
    assert.equal(installed.id, 'trip-kit');
    assert.equal(installed.sha256, sha256);
    assert.equal(installed.dir, path.join(b.installed, 'trip-kit'));
    const index = readJson(path.join(b.home, 'types.json'));
    assert.equal(index.types['trip-kit'].sha256, sha256);
    assert.equal(index.types['trip-kit'].uid, uid);
    const listed = await listedType(b, 'trip-kit');
    assert.equal(listed.source, 'installed');
    assert.equal(listed.installedFrom, packageFile);
  });

  it("B: an artifact of it is another publisher's; its folder comes as a zip", async () => {
    await turnOn(b);
    const made = await artifactCall(b, { action: 'publish', type_url: 'open-artifacts://type/trip-kit', title: 'Porto', open: 'never' });
    assert.equal(made.source, 'installed');
    assert.match(made.third_party_notice, /written by the type's publisher/);
    await artifactCall(b, { action: 'publish', url: made.url, files: { 'content.json': JSON.stringify({ title: 'Porto', sections: [] }) } });
    const r = await fetch(`${b.daemon!.origin}/api/open-artifacts.artifact.archive?id=${artifactIdOf(made.url)}`, { headers: { Authorization: `Bearer ${b.daemon!.token}` } });
    assert.equal(r.status, 200);
    fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  });

  it('B: uninstall; the archive then has no type on B to open with (type_missing), and nothing is left', async () => {
    await turnOn(b);
    json(await cli(b, ['types', 'uninstall', 'trip-kit']));
    const again = await cli(b, ['types', 'uninstall', 'trip-kit']);
    assert.notEqual(again.code, 0, 'it is uninstalled already');
    assert.deepEqual(fs.readdirSync(b.installed), []);
    const left = fs.readdirSync(b.workspace).sort();
    const missing = await cli(b, ['import', zip]);
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /trip-kit/);
    assert.match(missing.stderr, new RegExp(uid));
    assert.deepEqual(fs.readdirSync(b.workspace).sort(), left);
  });

  it("A: imports B's artifact, with A's own type of the same uid", async () => {
    await turnOn(a);
    const imported = json(await cli(a, ['import', zip]));
    assert.equal(imported.type, 'trip-kit');
    assert.ok(imported.root.startsWith(a.workspace), imported.root);
    const marker = readJson(path.join(imported.root, '.artifact.json'));
    assert.equal(marker.typeUid, uid);
    assert.equal(marker.typeSource, 'trip-kit-0.1.0.zip', 'where B got the type, by the package name');
    assert.equal(readJson(path.join(imported.root, 'content.json')).title, 'Porto');
  });
});
