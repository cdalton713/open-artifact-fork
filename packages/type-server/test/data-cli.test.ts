/**
 * A dashboard's commands on a folder, as an agent runs them: `check` on the e2e suites' dashboard and on a copy of it
 * broken in each way, what `write-db` refuses (nothing is written then), the versions `history` keeps, and a file
 * uploaded, read and deleted. The rules themselves are tested in packages/data-core.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cliJson, runCli, useOwnState } from './cli-fixture.ts';

const FIXTURE = fileURLToPath(new URL('../../../e2e/fixtures/data/', import.meta.url));

/** A document of the dashboard; each test knows the shape of those it changes. */
type Doc = Record<string, any>;
interface CheckReport {
  type: string;
  findings: { level: string; file: string; message: string }[];
}
interface Versions {
  versions: { n: number; files: { path: string }[] }[];
}

const docPath = (root: string, doc: string): string => join(root, 'db', `${doc}.json`);
const readDoc = (root: string, doc: string): Doc => JSON.parse(readFileSync(docPath(root, doc), 'utf8')) as Doc;
const writeDoc = (root: string, doc: string, value: unknown): void => {
  mkdirSync(dirname(docPath(root, doc)), { recursive: true });
  writeFileSync(docPath(root, doc), JSON.stringify(value));
};
/** Changes one document in place. */
const editDoc = (root: string, doc: string, edit: (value: Doc) => void): void => {
  const value = readDoc(root, doc);
  edit(value);
  writeDoc(root, doc, value);
};

/** `check --json`: the code it ended with, its type, and a line per finding. */
async function check(root: string): Promise<{ code: number; type: string; findings: string[] }> {
  const { code, stdout, stderr } = await runCli('check', root, '--json');
  assert.ok(stdout, stderr);
  const report = JSON.parse(stdout) as CheckReport;
  return { code, type: report.type, findings: report.findings.map((f) => `${f.level} ${f.file.replace(/^db\//, '').replace(/\.json$/, '')} ${f.message}`) };
}

describe('data commands', () => {
  let dir: string;
  let fixture: string;
  let copies = 0;
  /** A copy of the loaded dashboard. */
  const copy = (): string => {
    const root = join(dir, `copy-${++copies}`);
    cpSync(fixture, root, { recursive: true });
    return root;
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-data-cli-'));
    useOwnState(dir);
    writeFileSync(join(dir, 'connectors.json'), JSON.stringify({ mcpServers: { sales: { command: 'true' } } }));
    // As e2e/fixtures/data/load.mjs writes it: the uploads first, then the documents that name them.
    fixture = join(dir, 'dashboard');
    let batch = readFileSync(join(FIXTURE, 'dashboard.json'), 'utf8');
    for (const [key, file] of [['$signups', 'signups.csv'], ['$regions', 'regions.json']] as const) {
      const { code, stdout, stderr } = await runCli('upload', fixture, join(FIXTURE, file));
      assert.equal(code, 0, stderr);
      batch = batch.replaceAll(`"${key}"`, JSON.stringify(stdout.split('\t')[0]));
    }
    // A page file is named beside dashboard.json; this process works in another folder.
    batch = batch.replace(/\{ *"\$file": *"([^"]+)" *\}/g, (_, file: string) => JSON.stringify({ $file: join(FIXTURE, file) }));
    const writes = join(dir, 'dashboard-writes.json');
    writeFileSync(writes, batch);
    await cliJson('write-db', fixture, writes);
  });
  after(() => rm(dir, { recursive: true, force: true }));

  const UNUSED = 'warning datasets/unused nothing on the page names it; Sources labels it "Unused".';

  it('check passes the dashboard, warning only of the dataset nothing names', async () => {
    assert.deepEqual(await check(fixture), { code: 0, type: 'data', findings: [UNUSED] });
  });

  it('check passes a page written with the token names of the dashboards on claude.ai', async () => {
    const root = copy();
    editDoc(root, 'files/app.css', (css) => {
      css.text += '\n.claude { padding: var(--cds-pad-lg); gap: var(--cds-gap-md); border-radius: var(--cds-radius); font-family: var(--font-anthropic-serif); color: var(--cds-chart-status-critical); }';
    });
    assert.deepEqual(await check(root), { code: 0, type: 'data', findings: [UNUSED] });
  });

  it('check says when a live query names a connector the owner has not set up', async () => {
    const connectors = process.env.OPEN_ARTIFACTS_CONNECTORS;
    process.env.OPEN_ARTIFACTS_CONNECTORS = join(dir, 'none.json');
    try {
      const { code, findings } = await check(fixture);
      assert.equal(code, 0);
      const warnings = findings.filter((line) => line.includes('there is no connectors.json'));
      assert.deepEqual(warnings.map((line) => line.split(' ')[1]), ['datasets/broken', 'datasets/orders', 'datasets/tickets']);
    } finally {
      process.env.OPEN_ARTIFACTS_CONNECTORS = connectors;
    }
  });

  const broken: Record<string, [edit: (root: string) => void, expected: string]> = {
    'a file without updated': [(root) => editDoc(root, 'datasets/signups', (d) => delete d.updated), 'error datasets/signups needs updated'],
    'an old rows dataset': [(root) => writeDoc(root, 'datasets/old', { title: 'Old', source: { kind: 'rows', rows: [] } }), 'error datasets/old is an old rows dataset'],
    'a url that is no upload': [
      (root) => editDoc(root, 'datasets/signups', (d) => (d.source.url = 'https://example.com/a.csv')),
      'error datasets/signups source.url "https://example.com/a.csv" isn’t an attached file',
    ],
    'a filter with no rule': [(root) => editDoc(root, 'datasets/orders', (d) => delete d.source.rules), 'error datasets/orders {{region}} is written into the query’s text with no rule'],
    'a rule with a word it does not know': [(root) => editDoc(root, 'datasets/orders', (d) => (d.source.rules.region.bogus = 1)), 'error datasets/orders source.rules are refused'],
    'a look with no set': [(root) => writeDoc(root, 'dash/look', { corners: '8px' }), 'error dash/look has no set the dashboard can use'],
    'a file named without its format': [
      (root) =>
        editDoc(root, 'datasets/signups', (d) => {
          d.source.name = 'signups';
          delete d.source.format;
        }),
      'warning datasets/signups source.format is left out',
    ],
    'a mark of no dataset': [
      (root) => editDoc(root, 'files/index.html', (d) => (d.text += '\n<b data-source="nosuch" data-field="x">1</b>')),
      'error files/index.html <b>: data-source="nosuch" names no dataset or dash.calc',
    ],
    'a dataset read but not marked': [(root) => editDoc(root, 'files/app.js', (d) => (d.text += '\ndash.data("unused");')), 'error datasets/unused files/app.js reads it, but no element is marked'],
    'a token that does not exist': [
      (root) => editDoc(root, 'files/app.css', (d) => (d.text += '\n.x { color: var(--dash-nope); }')),
      'error files/index.html var(--dash-nope) is no token of the dashboard',
    ],
    'a claude.ai token with nothing behind it here': [
      (root) => editDoc(root, 'files/app.css', (d) => (d.text += '\n.x { color: var(--cds-text-accent); }')),
      'error files/index.html var(--cds-text-accent) is no token of the dashboard: of the claude.ai names',
    ],
    'no dash/meta': [(root) => rmSync(docPath(root, 'dash/meta')), 'error dash/meta is missing'],
    'saved rows kept outside data/': [
      (root) => writeDoc(root, 'datasets/notes', { title: 'Notes', source: { kind: 'store', path: 'notes/all' } }),
      'error datasets/notes source.path "notes/all" isn’t under data/',
    ],
    'saved rows in a person’s own reports': [
      (root) => writeDoc(root, 'datasets/notes', { title: 'Notes', source: { kind: 'store', path: 'data/users/me/check' } }),
      'error datasets/notes source.path "data/users/me/check" is one of the page’s own reports',
    ],
    'a page that failed in the owner’s browser': [
      (root) => writeDoc(root, 'data/users/owner/check', { v: 1, status: 'failed', at: Date.now(), page: [{ kind: 'error', name: 'TypeError', message: 'x', file: 'app.js', count: 1 }] }),
      "error data/users/owner/check the page's code threw: TypeError in app.js",
    ],
  };
  for (const [name, [edit, expected]] of Object.entries(broken))
    it(`check names ${name}`, async () => {
      const root = copy();
      edit(root);
      const { code, findings } = await check(root);
      assert.equal(code, expected.startsWith('error') ? 1 : 0, findings.join('\n'));
      assert.ok(findings.some((line) => line.startsWith(expected)), `${expected}\nnot in:\n${findings.join('\n')}`);
    });

  it('check passes saved rows read and marked by the page before any row exists, and a form that saves them', async () => {
    const root = copy();
    writeDoc(root, 'datasets/notes', { title: 'Notes', source: { kind: 'store', path: 'data/users/me/notes/items' } });
    editDoc(root, 'files/index.html', (page) => {
      page.text += '\n<form id="note-form"><input name="text"><button>Save</button></form>\n<ul id="notes" data-source="notes"></ul>';
    });
    editDoc(root, 'files/app.js', (app) => {
      app.text += '\ndash.onData(() => { const notes = dash.data("notes"); document.getElementById("notes").textContent = String(notes.rows.length); });';
    });
    const { code, findings } = await check(root);
    assert.equal(code, 0, findings.join('\n'));
    assert.deepEqual(findings.filter((line) => line.includes('notes') || line.includes('form')), []);
  });

  const refused: Record<string, [writes: unknown[], code: string]> = {
    'a person’s own document': [[{ op: 'set', path: 'data/users/owner/check', data: {} }], 'READ_ONLY_PATH'],
    'a dataset id the page ignores': [[{ op: 'set', path: 'dash/params', data: { region: 'North' } }, { op: 'set', path: 'datasets/a.b', data: { title: 'x' } }], 'REFUSED'],
    'a page file without its text': [[{ op: 'set', path: 'files/extra.js', data: { body: '' } }], 'REFUSED'],
    'a page file over 256 KB': [[{ op: 'set', path: 'files/extra.js', data: { text: 'x'.repeat(300 * 1024) } }], 'TOO_LARGE'],
  };
  for (const [name, [writes, code]] of Object.entries(refused))
    it(`write-db refuses ${name} and writes nothing`, async () => {
      const root = copy();
      const params = readFileSync(docPath(root, 'dash/params'), 'utf8');
      const out = await runCli('write-db', root, JSON.stringify(writes));
      assert.equal(out.code, 1, out.stdout);
      const answer = JSON.parse(out.stdout) as { error: string; message: string };
      assert.equal(answer.error, code);
      assert.match(answer.message, /Nothing was written\.$/);
      assert.equal(readFileSync(docPath(root, 'dash/params'), 'utf8'), params);
      for (const doc of ['files/extra.js', 'data/users/owner/check', 'datasets/a.b']) assert.equal(existsSync(docPath(root, doc)), false, doc);
    });

  it('write-db starts a dashboard in an empty folder from its dash/meta, and update removes a key with __delete__', async () => {
    const root = join(dir, 'new');
    const first = await cliJson<{ writes: { created: boolean }[] }>('write-db', root, JSON.stringify([{ op: 'set', path: 'dash/meta', data: { title: 'New' } }]));
    assert.equal(first.writes[0]!.created, true);
    const none = await runCli('write-db', join(dir, 'none'), JSON.stringify([{ op: 'set', path: 'notes/a', data: {} }]));
    assert.equal(none.code, 1);
    assert.match(none.stderr, /not a db-backed artifact/);
    await cliJson('write-db', root, JSON.stringify([{ op: 'update', path: 'dash/meta', data: { title: { __delete__: true }, lang: 'en' } }]));
    assert.deepEqual(readDoc(root, 'dash/meta'), { lang: 'en' });
  });

  it('history keeps no version for a change to dash/settings alone, and one for dash/meta', async () => {
    const root = copy();
    const history = (): Promise<Versions> => cliJson<Versions>('history', root, '--json');
    const first = await history();
    const paths = first.versions.flatMap((version) => version.files.map((file) => file.path));
    assert.ok(existsSync(docPath(root, 'dash/settings')), 'the dashboard has dash/settings');
    assert.ok(!paths.some((path) => path.includes('dash/settings')), paths.join(', '));
    await cliJson('write-db', root, JSON.stringify([{ op: 'set', path: 'dash/settings', data: { updates: 'day' } }]));
    assert.deepEqual((await history()).versions.map((version) => version.n), first.versions.map((version) => version.n));
    await cliJson('write-db', root, JSON.stringify([{ op: 'update', path: 'dash/meta', data: { title: 'Renamed' } }]));
    const { versions } = await history();
    assert.equal(versions.length, first.versions.length + 1);
    assert.deepEqual(versions[0]!.files.map((file) => file.path), ['db/dash/meta']);
  });

  it('upload stores a file under a name, read-db --text prints a page file, delete-asset refuses an upload in use', async () => {
    const root = copy();
    const source = join(dir, 'rows');
    writeFileSync(source, 'a,b\n1,2\n');
    const up = await runCli('upload', root, source, '--name', 'rows.csv');
    assert.equal(up.code, 0, up.stderr);
    const [url, type, size, name] = up.stdout.trim().split('\t');
    assert.match(url!, /^\/_blob\/[0-9a-f]{32}$/);
    assert.deepEqual([type, size, name], ['text/csv', '8', 'rows.csv']);
    const missing = await runCli('upload', root, `${source}.gone`);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /No such file/);

    const text = await runCli('read-db', root, 'files/index.html', '--text');
    assert.equal(text.code, 0, text.stderr);
    assert.equal(text.stdout, readDoc(root, 'files/index.html').text);
    assert.equal((await runCli('read-db', root, 'dash/meta', '--text')).code, 1);

    const inUse = await runCli('delete-asset', root, readDoc(root, 'datasets/signups').source.url as string);
    assert.equal(inUse.code, 1);
    assert.equal((JSON.parse(inUse.stdout) as { error: string }).error, 'IN_USE');
    assert.equal((await cliJson('delete-asset', root, url!)).deleted, url);
  });
});
