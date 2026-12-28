/**
 * A doc's commands on a folder, as an agent runs them: a Word file made into a doc of its own, and the zip of a doc
 * that has been worked on. What the calls do is tested one by one in docs-server.test.ts and docs-transfer.test.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readZip } from '@openartifactsai/server-sdk/zip';
import type { TypeServer } from '../src/index.ts';
import { zipXlsxParts } from '../src/sheets/files.ts';
import { cliJson, runCli, serveCli, useOwnState } from './cli-fixture.ts';

describe('docs commands', () => {
  let dir: string;
  let server: TypeServer;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-docs-cli-'));
    useOwnState(dir);
    ({ server } = await serveCli(dir, ['docs']));
  });
  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('import makes a quote of a one-cell table ruled down the left, and the title of large first words', async () => {
    const word = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const run = (text: string, size: number, bold = ''): string => `<w:p><w:r><w:rPr>${bold}<w:sz w:val="${size}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const side = (name: string, val: string): string => `<w:${name} w:val="${val}"/>`;
    const quote = `<w:tbl><w:tr><w:tc><w:tcPr><w:tcBorders>${side('top', 'nil')}${side('left', 'single')}${side('bottom', 'nil')}${side('right', 'nil')}</w:tcBorders></w:tcPr>${run('Quoted from the report.', 22)}</w:tc></w:tr></w:tbl>`;
    const body = run('The yearly report', 52, '<w:b/>') + run('The rest of the file is set in the smaller size that its body uses.', 22) + quote;
    const file = join(dir, 'mailed.docx');
    await writeFile(file, zipXlsxParts([{ path: 'word/document.xml', xml: `<w:document ${word}><w:body>${body}</w:body></w:document>` }]));
    const root = join(dir, 'report');
    const made = await cliJson<{ created: { name: string } }>('import', root, file);
    assert.equal(made.created.name, 'The yearly report');
    const { code, stdout: markdown, stderr } = await runCli('export', root);
    assert.equal(code, 0, stderr);
    assert.match(markdown, /^# The yearly report$/m);
    assert.match(markdown, /^> Quoted from the report\.$/m);
    assert.doesNotMatch(markdown, /^\|/m);
  });

  it('archive zips the folder beside it, with who worked on the doc, its sessions and its deleted tabs', async () => {
    const root = join(dir, 'plan');
    await cliJson('create', root, JSON.stringify({ name: 'Plan', doc: { markdown: '# Plan\n\nIntro words.' } }));
    const added = await cliJson<{ acks: { minted: string }[] }>('batch', root, JSON.stringify({ batch: [{ verb: 'create', object: 'file', payload: { birthName: 'Notes' } }] }));
    const notes = added.acks[0]!.minted;
    await cliJson('delete', root, JSON.stringify({ ref: { object: 'file', id: notes } }));
    // An open page: the doc keeps the name of the person in it.
    const { url } = await cliJson<{ url: string }>('open', root, '--json');
    const session = await fetch(new URL('_api/doc/session', url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 'page' }) });
    assert.equal(session.status, 200, await session.text());

    const { file } = await cliJson<{ file: string }>('archive', root, '--json');
    assert.equal(dirname(file), dir);
    const names = [...readZip(readFileSync(file), 1 << 20).keys()];
    for (const name of ['doc/doc.json', 'doc/.sessions.json', 'doc/.people.json', `doc/tabs/.deleted/${notes}.json`]) assert.ok(names.includes(`plan/${name}`), `${name} is not in ${names.join(', ')}`);
  });
});
