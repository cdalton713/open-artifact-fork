import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sheetsEngine } from '@openartifactsai/wasm-sheets/node';
import { EngineClient, NEWEST_FORMAT_VERSION, type CellAt, type ChartDescription, type Op, type ReadXlsxFileRequest } from '../src/engine/index.ts';
import { xlsxRequest } from '../src/index.ts';

const SHEET = 'sht_baaaaaaaaa.0';
const VIEW = 'vew_baaaaaaaaa.0';
const at = (row: number, column: number): CellAt => ({ r: `row_baaaaaaaaa.${row}`, c: `col_baaaaaaaaa.${column}` });
const run = (base: string, first: number, count: number) => ({ base: `${base}_baaaaaaaaa`, first, count });

/** A workbook of one sheet with this in A1, and more done to it. */
const workbook = (sheetName: string, a1: string, ...more: Op[]): Op[] => [
  { kind: 'insertSheet', sheetId: SHEET, name: sheetName, after: null },
  { kind: 'insertRows', sheetId: SHEET, after: null, rows: run('row', 0, 8) },
  { kind: 'insertColumns', sheetId: SHEET, after: null, columns: run('col', 0, 6) },
  { kind: 'setCells', sheetId: SHEET, cells: [{ ...at(0, 0), input: { kind: 'text', value: a1 } }] },
  ...more,
];

/** The parts of the workbook's .xlsx file by path, with A1's own value made its default value when asked. */
function exported(ops: Op[], { a1IsItsDefault = false, chart }: { a1IsItsDefault?: boolean; chart?: ChartDescription } = {}): Map<string, string> {
  const client = new EngineClient(sheetsEngine().session());
  try {
    client.request({ kind: 'receiveServerRevision', revision: 1 });
    const load = client.request({ kind: 'linesOfLoad', ops });
    assert.ok('lines' in load, JSON.stringify(load));
    client.request({ kind: 'receiveLinesOfLoad', from: 0, revision: 1, v: NEWEST_FORMAT_VERSION, lines: load.lines, next: null });
    if (a1IsItsDefault) {
      const queued = client.request({
        kind: 'queueEdit',
        opId: 'op1',
        newIdCode: 'caaaaaaaaa',
        edit: {
          kind: 'setDefaultValuesAndLimits',
          cells: { sheetId: SHEET, rows: [run('row', 0, 1)], oneColumn: at(0, 0).c, otherColumn: at(0, 0).c },
          defaultValue: { kind: 'whatEachCellHolds' },
        },
      });
      assert.equal(queued.kind, 'editQueued', JSON.stringify(queued));
    }
    const request = xlsxRequest(chart ? [{ viewId: VIEW, description: chart }] : []) as unknown as ReadXlsxFileRequest;
    const file = client.request(request);
    if (file.kind !== 'xlsxFile') throw new Error(JSON.stringify(file));
    return new Map(file.parts.map(({ path, xml }) => [path, xml]));
  } finally {
    client.free();
  }
}

/** Every part is XML a strict reader takes: no character XML 1.0 forbids, and no break that an attribute would lose. */
function assertWellFormed(parts: Map<string, string>): void {
  for (const [path, xml] of parts) {
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/, `${path} holds a character XML does not take`);
    assert.doesNotMatch(xml, /<[^?<>][^<>]*=\s*"[^"<>]*[\t\n\r]/, `${path} has a tab or a line break written bare in an attribute`);
  }
}

const attribute = (parts: Map<string, string>, path: string, pattern: RegExp): string | undefined => pattern.exec(parts.get(path) ?? '')?.[1];

test('a default value of several lines keeps them in the .xlsx file, and one with control characters leaves it readable', () => {
  for (const [value, prompt] of [
    ['Line 1\nLine 2\tcol', 'Line 1&#10;Line 2&#9;col'],
    ['a\u0001b\u000bc\rd\ufffee', 'a_x0001_b_x000B_c_x000D_d_xFFFE_e'],
    ['part_x0041_', 'part_x005F_x0041_'],
  ] as const) {
    const parts = exported(workbook('Data', value), { a1IsItsDefault: true });
    assert.equal(attribute(parts, 'xl/worksheets/sheet1.xml', / prompt="([^"]*)"/), prompt);
    assertWellFormed(parts);
  }
});

test('sheet, range and format names that read as a character code are kept as they are in the .xlsx file', () => {
  const parts = exported(
    workbook(
      'Q1_x0041_',
      'x',
      { kind: 'setNamedRanges', namedRanges: [{ namedRangeId: 'nrg_baaaaaaaaa.0', namedRange: { name: 'rate_x0041_', cells: { kind: 'range', sheetId: SHEET, topLeft: at(0, 0), bottomRight: at(0, 0) } } }] },
      { kind: 'setCellFormats', sheetId: SHEET, formats: [{ rows: [run('row', 0, 1)], columns: [run('col', 0, 1)], format: { numberFormat: { pattern: '0"_x0041_"' } } }] },
    ),
  );
  assert.equal(attribute(parts, 'xl/workbook.xml', /<sheet name="([^"]*)"/), 'Q1_x005F_x0041_');
  assert.equal(attribute(parts, 'xl/workbook.xml', /<definedName name="([^"]*)"/), 'rate_x005F_x0041_');
  assert.equal(attribute(parts, 'xl/styles.xml', /formatCode="([^"]*)"/), '0&quot;_x005F_x0041_&quot;');
});

test('a sheet name Excel does not take for its control characters gets `_` in their place', () => {
  const parts = exported(workbook('Q1\nQ2\u0085', 'x'));
  assert.equal(attribute(parts, 'xl/workbook.xml', /<sheet name="([^"]*)"/), 'Q1_Q2_');
  assertWellFormed(parts);
});

test('links and charts, where Excel reads no character codes, are written without them', () => {
  const url = 'https://example.com/_x0041_?a=1&b=2';
  const linked = exported(
    workbook('Data', 'x', {
      kind: 'setCells',
      sheetId: SHEET,
      cells: [{ ...at(1, 0), input: { kind: 'richText', paragraphs: [{ list: { kind: 'none' }, runs: [{ text: 'go', marks: [], link: url }] }] } }],
    }),
  );
  assert.equal(attribute(linked, 'xl/worksheets/_rels/sheet1.xml.rels', /hyperlink" Target="([^"]*)"/), url.replace('&', '&amp;'));

  const cell = (row: number, column: number, value: string | number) => ({ ...at(row, column), input: typeof value === 'number' ? ({ kind: 'number', value } as const) : ({ kind: 'text', value } as const) });
  const charted = exported(
    workbook(
      'Q_x0041_',
      'x',
      { kind: 'setCells', sheetId: SHEET, cells: [cell(3, 0, 'cat'), cell(3, 1, 'n'), cell(4, 0, 'a_x0041_'), cell(4, 1, 1), cell(5, 0, 'b'), cell(5, 1, 2)] },
      {
        kind: 'setViews',
        views: [{
          viewId: VIEW,
          view: {
            name: 'Sales_x0041_\t1\n2\u00013\r4\ufffe5',
            elements: [{ kind: 'widget', elementId: 'vel_baaaaaaaaa.0', embed: { ref: 'node/chart', caption: '' }, inputs: [{ name: 'data', range: { sheetId: SHEET, topLeft: at(3, 0), bottomRight: at(5, 1) } }] }],
          },
        }],
      },
      { kind: 'setPlacements', sheetId: SHEET, placements: [{ placementId: 'plc_baaaaaaaaa.0', placement: { shows: { kind: 'view', viewId: VIEW }, topLeft: at(0, 3), widthInPixels: 200, heightInPixels: 100 } }] },
    ),
    { chart: { kind: 'bar', direction: 'vertical', stacking: 'none', data: { from: 'table', input: 'data', seriesAre: 'columns', labelsLeftOut: [] } } },
  );
  const name = 'Sales_x0041_&#9;1&#10;2345';
  assert.equal(attribute(charted, 'xl/drawings/drawing1.xml', /<xdr:cNvPr id="2" name="([^"]*)"/), name);
  assert.equal(attribute(charted, 'xl/charts/chart1.xml', /<a:t>([^<]*)<\/a:t>/), name);
  assert.equal(attribute(charted, 'xl/charts/chart1.xml', /<c:cat><c:strRef><c:f>([^<]*)</), "'Q_x0041_'!$A$5:$A$6");
  // The labels a chart keeps are Excel's own texts, with codes.
  assert.equal(attribute(charted, 'xl/charts/chart1.xml', /<c:cat>.*?<c:v>([^<]*)</), 'a_x005F_x0041_');
  assertWellFormed(charted);
});
