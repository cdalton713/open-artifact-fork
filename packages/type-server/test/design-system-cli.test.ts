/**
 * A design system's commands on a folder, as an agent runs them (`check`, `generate`, `upload --group`, `list`), and
 * what its open page is served: assets by the path the index gives them, wherever their bytes are, and saved mail with
 * its own media type, in older versions too.
 */
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TypeServer } from '../src/index.ts';
import { cliJson, runCli, serveCli, useOwnState } from './cli-fixture.ts';

const FIXTURE = fileURLToPath(new URL('../../../e2e/fixtures/design-system/', import.meta.url));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const MAIL = 'application/vnd.ms-outlook';

interface Upload {
  url: string;
  record: { name: string; type: string; blob: string };
  indexPath: string[];
  shownAs: string;
}
interface Found {
  systems: { title: string; namespace: string; root: string }[];
}
interface Report {
  findings: { level: string; file: string; message: string }[];
}
interface Index {
  assetGroups: Record<string, { name: string; order?: string[]; files: Record<string, unknown> }>;
}

const indexFile = (root: string): string => join(root, 'project', 'design-system.json');
const indexOf = (root: string): Index => JSON.parse(readFileSync(indexFile(root), 'utf8')) as Index;

describe('design system commands', () => {
  let dir: string;
  /** A copy of the e2e suites' design system, at `name` under the test's folder. */
  const system = (name: string): string => {
    const root = join(dir, name);
    cpSync(FIXTURE, root, { recursive: true });
    return root;
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-design-system-cli-'));
    useOwnState(dir);
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('check refuses a namespace that is no JavaScript name, and a design-system.json that is no JSON', async () => {
    const root = system('refused');
    writeFileSync(indexFile(root), JSON.stringify({ ...indexOf(root), namespace: 'Smoke System' }));
    const named = await runCli('check', root, '--json');
    assert.equal(named.code, 1);
    const { findings } = JSON.parse(named.stdout) as Report;
    assert.ok(findings.some((f) => f.level === 'error' && /namespace/i.test(f.message)), named.stdout);
    writeFileSync(indexFile(root), '{ not json');
    const unread = await runCli('check', root);
    assert.equal(unread.code, 1, unread.stdout);
  });

  it('generate writes the generated files, then finds them up to date', async () => {
    const root = system('generated');
    const first = await runCli('generate', root);
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /^wrote {3}project\/tokens\.css$/m);
    assert.ok(existsSync(join(root, 'project', 'tokens.css')));
    const again = await runCli('generate', root);
    assert.equal(again.code, 0);
    assert.equal(again.stdout.trim(), 'Generated files are up to date.');
  });

  it('upload --group prints the record for an asset group, which the index then takes', async () => {
    const root = system('uploads');
    const file = join(dir, 'Mark.png');
    writeFileSync(file, PNG);
    const out = await cliJson<Upload>('upload', root, file, '--group', 'Logos');
    assert.equal(out.record.name, 'Mark.png');
    assert.match(out.url, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(out.record.type, 'image/png');
    assert.deepEqual(out.indexPath.slice(0, 3), ['assetGroups', 'Logos', 'files']);
    assert.equal(out.shownAs, 'assets/Logos/Mark.png');
    assert.ok(readdirSync(join(root, '_blobs')).some((name) => name.startsWith(out.record.blob)), 'nothing under _blobs/');
    // As `next` says, the agent writes the record into the index.
    const index = indexOf(root);
    index.assetGroups.Logos!.files[out.indexPath[3]!] = out.record;
    index.assetGroups.Logos!.order!.push(out.record.name);
    writeFileSync(indexFile(root), JSON.stringify(index, null, 2));
    const check = await runCli('check', root);
    assert.equal(check.code, 0, check.stdout);
    const noGroup = await runCli('upload', root, file);
    assert.equal(noGroup.code, 1);
    assert.match(noGroup.stderr, /MISSING_GROUP/);
    const slash = await runCli('upload', root, file, '--group', 'a/b');
    assert.equal(slash.code, 1, slash.stdout);
  });

  it('list finds the design systems under the folders given, and none where there are none', async () => {
    const root = system(join('shelf', 'Smoke System'));
    const { systems } = await cliJson<Found>('list', dirname(root));
    assert.deepEqual(systems.map(({ title, namespace, root }) => ({ title, namespace, root })), [{ title: 'Smoke System', namespace: 'SmokeSystem', root }]);
    mkdirSync(join(dir, 'bare'));
    assert.deepEqual((await cliJson<Found>('list', join(dir, 'bare'))).systems, []);
  });

  describe('with the design system open', () => {
    let server: TypeServer;
    let secret: string;
    before(async () => {
      ({ server, secret } = await serveCli(dir, ['design-system']));
    });
    after(() => server.stop());

    const open = async (root: string): Promise<string> => (await cliJson<{ url: string }>('open', root, '--json')).url;
    /** What `route` of the open page answers: its media type and bytes. */
    const served = async (url: string, route: string): Promise<{ type: string | null; bytes: Buffer }> => {
      const response = await fetch(new URL(route, url));
      assert.equal(response.status, 200, route);
      return { type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
    };
    const latest = async (url: string): Promise<number> => {
      const { versions } = (await (await fetch(new URL('_api/history', url))).json()) as { versions: { n: number }[] };
      return versions[0]!.n;
    };

    it('keeps saved mail bytes and type in the project and in older versions', async () => {
      const root = system('mail');
      const name = 'project/assets/Inbox/Brief.MSG';
      const bytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 1, 2, 3]);
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), bytes);
      const url = await open(root);
      assert.deepEqual(await served(url, name), { type: MAIL, bytes });
      const n = await latest(url);
      appendFileSync(join(root, name), Buffer.from([4]));
      assert.deepEqual(await served(url, `_api/history/file?n=${n}&path=${encodeURIComponent(name)}`), { type: MAIL, bytes });
    });

    it('recognizes an unnamed saved message in current and versioned reads', async () => {
      const root = system('unnamed-mail');
      const name = 'project/brief';
      const bytes = Buffer.alloc(1024);
      Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes);
      bytes.set([3, 0, 254, 255, 9, 0], 26);
      bytes[512 + 66] = 5;
      Buffer.from('0b0d020000000000c000000000000046', 'hex').copy(bytes, 512 + 80);
      writeFileSync(join(root, name), bytes);
      const url = await open(root);
      const n = await latest(url);
      for (const route of [name, `_api/file?path=${encodeURIComponent(name)}`, `_api/history/file?n=${n}&path=${encodeURIComponent(name)}`])
        assert.deepEqual(await served(url, route), { type: MAIL, bytes }, route);
      bytes[512 + 80] = 0;
      writeFileSync(join(root, name), bytes);
      assert.equal((await served(url, name)).type, 'application/octet-stream');
    });

    it('the host and CLI agree on encoded groups, and imported blobs resolve by their path in the project', async () => {
      const root = system('unicode');
      const url = await open(root);
      const file = join(dir, '标记 1.png');
      writeFileSync(file, PNG);
      const group = '品牌 A';
      const groupKey = '~e5~93~81~e7~89~8c~20A';
      const uploaded = await cliJson<Upload>('upload', root, file, '--group', group);
      assert.equal(uploaded.indexPath[1], groupKey);
      const action = await fetch(new URL('/__open-artifacts/actions/upload', url), {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ root, args: { group, file } }),
      });
      assert.equal(action.status, 200);
      const { upload } = (await action.json()) as { upload: Upload };
      assert.deepEqual(upload.indexPath, uploaded.indexPath);
      assert.deepEqual(upload.record, uploaded.record);

      const index = indexOf(root);
      index.assetGroups[groupKey] = { name: group, files: { [uploaded.indexPath[3]!]: uploaded.record } };
      writeFileSync(indexFile(root), JSON.stringify(index));
      renameSync(join(root, '_blobs'), join(root, 'project', '_blobs'));
      const logical = `project/assets/${encodeURIComponent(group)}/${encodeURIComponent(uploaded.record.name)}`;
      for (const route of [logical, uploaded.url]) assert.deepEqual((await served(url, route)).bytes, PNG, route);
      // A file at that path comes before the upload the index names.
      const replacement = Buffer.concat([PNG, Buffer.from('replaced')]);
      mkdirSync(join(root, 'project', 'assets', group), { recursive: true });
      writeFileSync(join(root, 'project', 'assets', group, uploaded.record.name), replacement);
      assert.deepEqual((await served(url, logical)).bytes, replacement);
    });
  });
});
