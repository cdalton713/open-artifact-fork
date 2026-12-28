import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sheetsEngine } from '@openartifactsai/wasm-sheets/node';
import {
  EngineClient,
  UtilityClient,
  type CellAt,
  type CellOfAnotherProgram,
  type Edit,
  type Input,
  type OpOf,
  type QueueEditRequest,
  type RecordedEdit,
  type SheetId,
  type SyncState,
} from '../src/engine/index.ts';

/** A synced workbook of one sheet, its edits saved as soon as they are sent. */
class Workbook {
  readonly client = new EngineClient(sheetsEngine().session());
  readonly sheetId: SheetId;
  readonly rowBase: string;
  private readonly columnBase: string;
  private revision = 0;
  private edits = 0;

  constructor() {
    this.client.request({ kind: 'answerBeforeCalculating' });
    this.client.request({ kind: 'receiveServerRevision', revision: 0 });
    const ops = this.edit({ kind: 'addSheet', afterSheet: null, nameStem: 'Sheet' }).flatMap((edit) => edit.ops);
    const rows = ops.find((op): op is OpOf<'insertRows'> => op.kind === 'insertRows');
    const columns = ops.find((op): op is OpOf<'insertColumns'> => op.kind === 'insertColumns');
    assert.ok(rows && columns);
    this.sheetId = rows.sheetId;
    this.rowBase = rows.rows.base;
    this.columnBase = columns.columns.base;
  }

  row(index: number): string {
    return `${this.rowBase}.${index}`;
  }

  column(index: number): string {
    return `${this.columnBase}.${index}`;
  }

  at(row: number, column: number): CellAt {
    return { r: this.row(row), c: this.column(column) };
  }

  /** Queues an edit, answering what it asks to show first, and saves what it sends. */
  edit(edit: Edit, more: Partial<QueueEditRequest> = {}): RecordedEdit[] {
    this.edits += 1;
    const request: QueueEditRequest = {
      kind: 'queueEdit',
      opId: `op${this.edits}`,
      newIdCode: `baaaaaaaa${String.fromCharCode(97 + this.edits)}`,
      edit,
      ...more,
    };
    let answer = this.client.request(request);
    if (answer.kind === 'toBeShownFirst') {
      answer = this.client.request({ ...request, shownToThePerson: answer.textThatNoCellShows });
    }
    assert.equal(answer.kind, 'editQueued', JSON.stringify(answer));
    assert.ok('syncState' in answer);
    return this.save(answer.syncState);
  }

  inputs(cells: CellAt[]): Input[] {
    const answer = this.client.request({ kind: 'readCells', sheetId: this.sheetId, cells });
    assert.equal(answer.kind, 'cellsContents');
    if (answer.kind !== 'cellsContents') return [];
    return cells.map((at) => answer.cells.find((cell) => cell.r === at.r && cell.c === at.c)?.input ?? { kind: 'text', value: '' });
  }

  free(): void {
    this.client.free();
  }

  private save(state: SyncState): RecordedEdit[] {
    const sent: RecordedEdit[] = [];
    while (state.nextStep?.kind === 'sendEdit') {
      const { opId, recordedEdit } = state.nextStep;
      sent.push(recordedEdit);
      this.revision += 1;
      const saved = this.client.request({ kind: 'receiveSendOutcome', opId, outcome: { kind: 'saved', revision: this.revision } });
      assert.equal(saved.kind, 'syncState', JSON.stringify(saved));
      if (saved.kind !== 'syncState') break;
      state = saved;
    }
    return sent;
  }
}

const plain = (shown: string): CellOfAnotherProgram => ({ shown, shownWithLooks: null, value: null, formulaByOffsets: null, look: null });

test('a paste of another program keeps the rich text of its cells', () => {
  const book = new Workbook();
  const link = 'https://example.com/a/path/that/is/long/enough/to/be/shown/first';
  book.edit({
    kind: 'pasteCellsOfAnotherProgram',
    selected: { sheetId: book.sheetId, rows: [{ base: book.rowBase, first: 0, count: 1 }], oneColumn: book.column(0), otherColumn: book.column(0) },
    rows: [
      [
        {
          ...plain('hello world'),
          shownWithLooks: {
            paragraphs: [
              { list: { kind: 'none' }, runs: [{ text: 'hello ', marks: ['bold'], link: null }, { text: 'world', marks: [], link: null }] },
            ],
          },
        },
        {
          ...plain('site'),
          shownWithLooks: { paragraphs: [{ list: { kind: 'bullet', level: 0 }, runs: [{ text: 'site', marks: [], link }] }] },
        },
        // A link that is not a web address is dropped, and the cell is kept as text.
        {
          ...plain('mail'),
          shownWithLooks: { paragraphs: [{ list: { kind: 'none' }, runs: [{ text: 'mail', marks: [], link: 'mailto:a@b.c' }] }] },
        },
        // A number wins over its rich text.
        { ...plain('12'), shownWithLooks: { paragraphs: [{ list: { kind: 'none' }, runs: [{ text: '1', marks: ['italic'], link: null }, { text: '2', marks: [], link: null }] }] } },
      ],
    ],
    looks: [],
  });
  const [hello, site, mail, twelve] = book.inputs([book.at(0, 0), book.at(0, 1), book.at(0, 2), book.at(0, 3)]);
  assert.deepEqual(hello, {
    kind: 'richText',
    paragraphs: [{ list: { kind: 'none' }, runs: [{ text: 'hello ', marks: ['bold'], link: null }, { text: 'world', marks: [], link: null }] }],
  });
  assert.deepEqual(site, { kind: 'richText', paragraphs: [{ list: { kind: 'bullet', level: 0 }, runs: [{ text: 'site', marks: [], link }] }] });
  assert.deepEqual(mail, { kind: 'text', value: 'mail' });
  assert.deepEqual(twelve, { kind: 'number', value: 12 });
  book.free();
});

test('a link pasted with rich text is shown first, as a formula is', () => {
  const book = new Workbook();
  const link = 'https://example.com/a/path/that/is/long/enough/to/be/shown/first';
  const answer = book.client.request({
    kind: 'queueEdit',
    opId: 'paste',
    newIdCode: 'baaaaaaazz',
    shownToThePerson: [],
    edit: {
      kind: 'pasteCellsOfAnotherProgram',
      selected: { sheetId: book.sheetId, rows: [{ base: book.rowBase, first: 0, count: 1 }], oneColumn: book.column(0), otherColumn: book.column(0) },
      rows: [[{ ...plain('site'), shownWithLooks: { paragraphs: [{ list: { kind: 'none' }, runs: [{ text: 'site', marks: [], link }] }] } }]],
      looks: [],
    },
  });
  assert.equal(answer.kind, 'toBeShownFirst', JSON.stringify(answer));
  if (answer.kind === 'toBeShownFirst') assert.deepEqual(answer.textThatNoCellShows, [{ ...book.at(0, 0), written: link }]);
  book.free();
});

test('rows inserted under a filter take the values it asks for', () => {
  const book = new Workbook();
  const sent = book.edit({
    kind: 'insertRows',
    sheetId: book.sheetId,
    afterRow: book.row(2),
    count: 2,
    valuesFromFilter: {
      allOf: [
        { anyOf: [{ c: book.column(0), asked: { kind: 'isOneOf', values: [{ kind: 'text', value: 'Open' }] } }] },
        { anyOf: [{ c: book.column(1), asked: { kind: 'meets', condition: { kind: 'textIs', text: ' 12 ' } } }] },
        // Not one value, so nothing is written.
        { anyOf: [{ c: book.column(2), asked: { kind: 'isOneOf', values: [{ kind: 'text', value: 'a' }, { kind: 'text', value: 'b' }] } }] },
      ],
    },
  });
  const inserted = sent.flatMap((edit) => edit.ops).find((op): op is OpOf<'insertRows'> => op.kind === 'insertRows');
  assert.ok(inserted);
  const rows = Array.from({ length: inserted.rows.count }, (_, i) => `${inserted.rows.base}.${inserted.rows.first + i}`);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const cells = [0, 1, 2].map((c) => ({ r, c: book.column(c) }));
    assert.deepEqual(book.inputs(cells), [
      { kind: 'text', value: 'Open' },
      { kind: 'number', value: 12 },
      { kind: 'text', value: '' },
    ]);
  }
  book.free();
});

test('a percent column with figures alone reads them at face value', () => {
  const answer = new UtilityClient(sheetsEngine()).request({
    kind: 'readTextsUnderAColumnReading',
    reading: { kind: 'percent', decimalSign: 'point', decimalPlaces: 1, numberAloneIs: 'noPercentage' },
    texts: ['12', '1,234', '1,234.5', '5%', ''],
    locale: 'en-US',
  });
  assert.equal(answer.kind, 'textsUnderAColumnReading', JSON.stringify(answer));
  if (answer.kind !== 'textsUnderAColumnReading') return;
  assert.deepEqual(answer.read, [
    { kind: 'fits', input: { kind: 'number', value: 12 }, numberFormat: { pattern: 'General' } },
    { kind: 'fits', input: { kind: 'number', value: 1234 }, numberFormat: { pattern: '#,##0' } },
    { kind: 'fits', input: { kind: 'number', value: 1234.5 }, numberFormat: { pattern: '#,##0.00' } },
    { kind: 'fits', input: { kind: 'number', value: 0.05 }, numberFormat: null },
    { kind: 'blank' },
  ]);
  assert.deepEqual(answer.numberFormat, { pattern: '0.0%' });
});

test('a formula written in a locale reads back as its en-US text', () => {
  const utilities = new UtilityClient(sheetsEngine());
  const formulas = ['=SUM(Growth)', '=IF(A1>1.5,"a,b;c",{1,2;3,4})', "='Q1, Q2'!A1*2.5", '=COUNTIF(Customers[Id],0.5)', '=ROWS(Customers[[#All],[Id]:[Name]])'];
  for (const locale of ['de-DE', 'fr-FR', 'en-GB', 'zh-CN'])
    for (const text of formulas) {
      const written = utilities.request({ kind: 'readFormulaTextInLocale', text, locale });
      assert.equal(written.kind, 'formulaTextInLocale', JSON.stringify(written));
      if (written.kind !== 'formulaTextInLocale') return;
      assert.deepEqual(utilities.request({ kind: 'readFormulaTextFromLocale', text: written.text, locale }), { kind: 'formulaTextFromLocale', text }, `${locale}: ${written.text}`);
    }
});
