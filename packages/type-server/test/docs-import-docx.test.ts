/**
 * A Word file from an editor that styles by hand: quotes as one-cell tables ruled down the left, and a title that is
 * only large words.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { DocPerson } from '../src/docs/calls.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { exportDocFile, importIntoFolder } from '../src/docs/transfer.ts';
import { zipXlsxParts } from '../src/sheets/files.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** A .docx of this body and these styles, as the doc it makes: the doc's name and its text as markdown. */
async function read(body: string, styles = ''): Promise<{ name: string; markdown: string }> {
  const bytes = Buffer.from(
    zipXlsxParts([
      { path: 'word/document.xml', xml: `<w:document ${W}><w:body>${body}</w:body></w:document>` },
      { path: 'word/styles.xml', xml: `<w:styles ${W}>${styles}</w:styles>` },
    ]),
  );
  const folder = mkdtempSync(join(tmpdir(), 'open-artifacts-docx-look-'));
  try {
    const made = await importIntoFolder({ root: folder, owner: person }, { file: join(folder, 'mailed.docx'), bytes });
    const file = await exportDocFile(DocStore.open(docDirOf(folder)), person, { format: 'markdown' });
    return { name: made.created!.name, markdown: file.bytes.toString('utf8') };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const run = (text: string, size?: number, bold = false) =>
  `<w:r><w:rPr>${bold ? '<w:b w:val="true"/>' : ''}${size ? `<w:sz w:val="${size}"/>` : ''}</w:rPr><w:t>${text}</w:t></w:r>`;
const p = (content: string, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
const text = (words: string) => p(run(words, 22));
const line = (side: string, val = 'single') => `<w:${side} w:val="${val}"/>`;
const table = (cells: string[], { own = '', whole = '' } = {}) =>
  `<w:tbl><w:tblPr>${whole}</w:tblPr><w:tr>${cells.map(cell => `<w:tc><w:tcPr>${own ? `<w:tcBorders>${own}</w:tcBorders>` : ''}</w:tcPr>${cell}</w:tc>`).join('')}</w:tr></w:tbl>`;
/** Every line of the table on, and the cell turning all but the left one off. */
const EVERY_LINE = `<w:tblBorders>${['top', 'left', 'bottom', 'right'].map(side => line(side)).join('')}</w:tblBorders>`;
const LEFT_ONLY = line('top', 'nil') + line('left') + line('bottom', 'nil') + line('right', 'nil');
const PROSE = text('The body of the file is this long sentence, in the size most of it is set in.');

describe('a Word quote written as a table', () => {
  it('is a quote when its one cell has a line down the left side only', async () => {
    const cell = p(`${run('First line.', 22)}<w:r><w:br/></w:r>${run('Second line.', 22)}`) + text('Another paragraph.');
    const { markdown } = await read(text('Before.') + table([cell], { own: LEFT_ONLY, whole: EVERY_LINE }) + text('After.'));
    assert.match(markdown, /Before\.\n\n> First line\.\\\n> Second line\.\n>\n> Another paragraph\.\n\nAfter\./);
    assert.doesNotMatch(markdown, /\|/);
  });

  it("takes the table's own lines, by either name for the side", async () => {
    const whole = `<w:tblBorders>${line('start')}</w:tblBorders>`;
    const { markdown } = await read(table([text('Said.')], { whole }));
    assert.match(markdown, /^> Said\./m);
  });

  it('stays a table when it is ruled round, has a second cell, or takes the other lines from its style', async () => {
    const styles = `<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:tblPr>${EVERY_LINE}</w:tblPr></w:style>`;
    for (const made of [
      table([text('Boxed.')], { whole: EVERY_LINE }),
      table([text('One.'), text('Two.')], { own: LEFT_ONLY }),
      table([text('Styled.')], { own: line('left'), whole: '<w:tblStyle w:val="Grid"/>' }),
    ]) {
      const { markdown } = await read(made, styles);
      assert.match(markdown, /^\|/m);
      assert.doesNotMatch(markdown, /^>/m);
    }
  });
});

describe('a Word title written as large words', () => {
  const heading = `<w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/></w:style>`;
  const section = p(run('A section', 32, true), '<w:pStyle w:val="2"/>');

  it('is the title, and names the doc, when bold and larger than the body and the headings', async () => {
    const made = await read(p(run('The yearly report', 52, true)) + PROSE + section + PROSE, heading);
    assert.equal(made.name, 'The yearly report');
    assert.match(made.markdown, /^# The yearly report$/m);
    assert.match(made.markdown, /^## A section$/m);
  });

  it('is the title when centred and not bold, measured against the default size of the styles', async () => {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="32"/></w:rPr></w:rPrDefault></w:docDefaults>';
    const made = await read(p(run('Notice', 56), '<w:jc w:val="center"/>') + p(run('The body takes its size from the styles.')), styles);
    assert.match(made.markdown, /^# Notice$/m);
  });

  it('is left as words when it does not look like one', async () => {
    for (const [why, body] of [
      ['only a little larger', p(run('Lead', 26, true)) + PROSE],
      ['no larger than a heading', p(run('Lead', 36, true)) + PROSE + p(run('A section', 36, true), '<w:pStyle w:val="2"/>')],
      ['neither bold nor centred', p(run('Lead', 52)) + PROSE],
      ['not the first words', PROSE + p(run('Lead', 52, true)) + PROSE],
      ['after a table', table([text('Cell.')], { whole: EVERY_LINE }) + p(run('Lead', 52, true)) + PROSE],
      ['the size of everything else', p(run('Lead', 52, true)) + p(run('More of the same size, at some length.', 52, true))],
    ] as const) {
      const { markdown } = await read(body, heading);
      assert.doesNotMatch(markdown, /^# /m, why);
    }
  });
});
