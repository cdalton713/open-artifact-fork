import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyCanvas, type Canvas } from '@openartifactsai/design-core';
import { BLANK_TAIL_NOTICE, blankTail, blankTailNotice, clippedNote, coveringCount, coveringNote, exportBlocker, exportNotesTitle, fontsLeftOutNote, fontSubstitutionNote, missingBoardsNote, overflowsFrame, unsavedAnswer } from '../src/lib/export-notices.ts';

describe('blank space below an artboard’s content', () => {
  it(`is worth a notice from ${BLANK_TAIL_NOTICE} px`, () => {
    assert.equal(blankTail(1080, 300), 780);
    assert.equal(blankTail(1080, 1080 - BLANK_TAIL_NOTICE), BLANK_TAIL_NOTICE);
    assert.equal(blankTail(1080, 1080 - BLANK_TAIL_NOTICE + 1), null);
    assert.equal(blankTail(1080, 0), null, 'nothing measured');
  });

  it('names one artboard with the blank space rounded to 10 px', () => {
    assert.equal(blankTailNotice([]), null);
    assert.equal(blankTailNotice([{ name: 'Home', tail: 784 }]), '“Home”’s frame is about 780 px taller than its content, so the file ends with that much blank space.');
  });

  it('names up to three artboards and counts more, with the largest blank space', () => {
    assert.equal(
      blankTailNotice([
        { name: 'Home', tail: 450 },
        { name: 'About', tail: 916 },
      ]),
      '“Home”, “About” have frames taller than their content (by up to about 920 px), so each ends with blank space in the file.',
    );
    assert.equal(
      blankTailNotice([
        { name: 'A', tail: 400 },
        { name: 'B', tail: 500 },
        { name: 'C', tail: 600 },
      ]),
      '“A”, “B”, “C” have frames taller than their content (by up to about 600 px), so each ends with blank space in the file.',
    );
    assert.equal(
      blankTailNotice(['A', 'B', 'C', 'D'].map((name, i) => ({ name, tail: 400 + i * 101 }))),
      '4 artboards have frames taller than their content (by up to about 700 px), so each ends with blank space in the file.',
    );
  });
});

describe('the Export notes toast', () => {
  it('is the one note, or the first and a count of the rest', () => {
    assert.equal(exportNotesTitle([]), null);
    assert.equal(exportNotesTitle(['Some fonts could not be embedded.']), 'Export notes: Some fonts could not be embedded.');
    assert.equal(exportNotesTitle(['A.', 'B.', 'C.']), 'Export notes: A. (+2 more)');
  });

  it('says how many of the rest are about fonts', () => {
    assert.equal(exportNotesTitle(['A.', 'B.'], 1), 'Export notes: A. (+1 more, about fonts)');
    assert.equal(exportNotesTitle(['A.', 'B.', 'C.'], 2), 'Export notes: A. (+2 more, 2 about fonts)');
    assert.equal(exportNotesTitle(['A.', 'B.', 'C.'], 5), 'Export notes: A. (+2 more, 2 about fonts)', 'never more than the rest');
    assert.equal(exportNotesTitle(['A.'], 1), 'Export notes: A.');
  });
});

describe('notes about fonts', () => {
  it('names up to four fonts a picture could not use, then counts the rest', () => {
    assert.equal(fontSubstitutionNote(['Inter']), 'Couldn\u2019t fully use Inter, so some text may appear in a substitute font.');
    assert.equal(fontSubstitutionNote(['A', 'B', 'C', 'D']), 'Couldn\u2019t fully use A, B, C, and D, so some text may appear in a substitute font.');
    assert.equal(fontSubstitutionNote(['A', 'B', 'C', 'D', 'E']), 'Couldn\u2019t fully use A, B, C, and 2 other fonts, so some text may appear in a substitute font.');
    assert.match(fontSubstitutionNote([]), /^Some text in this export may be in a substitute font/);
  });

  it('says which web fonts a file left out and that their text keeps its look only online', () => {
    assert.equal(fontsLeftOutNote(['Lora']), 'The font Lora couldn\u2019t be included in the file. Its text keeps that typeface only while online.');
    assert.equal(fontsLeftOutNote(['Lora', 'Inter']), 'The fonts Lora and Inter couldn\u2019t be included in the file. Their text keeps those typefaces only while online.');
    assert.match(fontsLeftOutNote([]), /^Some web fonts couldn\u2019t be included/);
  });
});

describe('artboards an export of every page left out', () => {
  const lost = (...pages: string[]) => pages.map((page) => ({ page, pageName: page }));

  it('says nothing when none is', () => assert.equal(missingBoardsNote([]), null));

  it('names the one page', () => {
    assert.equal(missingBoardsNote(lost('A')), '1 artboard on “A” isn’t in the file. Try exporting that page by itself.');
    assert.equal(missingBoardsNote(lost('A', 'A')), '2 artboards on “A” aren’t in the file. Try exporting that page by itself.');
  });

  it('names two or three pages, and counts more', () => {
    assert.equal(missingBoardsNote(lost('A', 'B', 'B')), '3 artboards on “A”, “B” aren’t in the file. Try exporting those pages one at a time.');
    assert.equal(missingBoardsNote(lost('A', 'B', 'C', 'D')), '4 artboards on 4 pages aren’t in the file, among them pages “A”, “B”, “C”. Try exporting those pages one at a time.');
  });
});

describe('content that runs past its frame', () => {
  it('counts from more than 4 px over', () => {
    assert.deepEqual([672, 565, 564, 560].map((height) => overflowsFrame(height, 560)), [true, true, false, false]);
  });

  it('names up to three artboards and counts more, for PNGs and PDF', () => {
    assert.equal(clippedNote([], 'png'), null);
    assert.equal(clippedNote(['Home'], 'png'), '“Home” runs past its frame, so the PNG stops at the frame.');
    assert.equal(clippedNote(['A', 'B'], 'png'), '“A”, “B” run past their frames, so each PNG stops at its frame.');
    assert.equal(clippedNote(['A', 'B', 'C', 'D'], 'png'), '4 artboards run past their frames, so each PNG stops at its frame.');
    assert.equal(clippedNote(['Home'], 'pdf'), '“Home” runs past its frame, so the PDF keeps one page.');
    assert.equal(clippedNote(['A', 'B', 'C'], 'pdf'), '“A”, “B”, “C” run past their frames, so the PDF keeps one page each.');
    assert.equal(clippedNote(['A', 'B', 'C', 'D'], 'pdf'), '4 artboards run past their frames, so the PDF keeps one page each.');
  });
});

describe('what lies on top of the exported artboards', () => {
  const note = (x: number, y: number, more: object = {}) => ({ kind: 'sticky', x, y, w: 50, h: 50, text: 'n', ...more }) as Canvas['notes'][string];

  it('counts notes and frameless pieces touching an exported artboard of their page, not section areas', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      pages: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }],
      boards: {
        'a.dc.html': { x: 0, y: 0, w: 100, h: 100, page: 'one' },
        'piece.dc.html': { x: 10, y: 10, w: 20, h: 20, page: 'one', frameless: true },
        'other.dc.html': { x: 0, y: 0, w: 100, h: 100, page: 'two' },
      },
      notes: {
        over: note(50, 50, { page: 'one' }),
        beside: note(100, 0, { page: 'one' }),
        elsewhere: note(50, 50, { page: 'two' }),
        area: note(0, 0, { page: 'one', kind: 'section', w: 500, h: 500 }),
      },
      order: ['a.dc.html', 'piece.dc.html', 'other.dc.html'],
    };
    assert.equal(coveringCount(canvas, ['a.dc.html']), 2);
    assert.equal(coveringCount(canvas, ['a.dc.html', 'piece.dc.html']), 1, 'a piece in the file is not left out');
    assert.equal(coveringCount(canvas, []), 0);
  });

  it('says nothing for none', () => {
    assert.equal(coveringNote(0), null);
    assert.equal(coveringNote(1), '1 item lying on top of an artboard isn’t in the file.');
    assert.equal(coveringNote(3), '3 items lying on top of an artboard aren’t in the file.');
  });
});

describe('what stops an export of every page from starting', () => {
  it('asks for the crop first, then whatever else is being edited', () => {
    assert.equal(exportBlocker({ cropping: false, editing: false }), null);
    assert.equal(exportBlocker({ cropping: true, editing: true }), 'Finish or cancel the crop, then try again.');
    assert.equal(exportBlocker({ cropping: false, editing: true }), 'Finish what you’re editing on the canvas, then try again.');
  });
});

describe('a made file the host did not save', () => {
  it('is offered again when asking could work', () => {
    for (const refusal of ['cancelled', 'not_saved', 'rate_limited'] as const) {
      assert.deepEqual(unsavedAnswer(refusal, 'x.pdf', 1), { kind: 'offer', message: 'x.pdf is ready to save.' });
    }
  });

  it('is explained when it could not', () => {
    const say = (...of: Parameters<typeof unsavedAnswer>) => {
      const answer = unsavedAnswer(...of);
      assert.equal(answer.kind, 'say');
      return (answer as { message: string }).message;
    };
    assert.equal(say('withheld', 'x.pdf', 1), 'Downloads aren’t available to you for this artifact.');
    assert.equal(say('rejected_extension', 'a.figma.html', 1), 'Files ending in .html can’t be downloaded here.');
    assert.equal(say('extension_not_enabled', 'a.zip', 1), 'Files ending in .zip can’t be downloaded here yet.');
    assert.equal(say('too_large', 'a.zip', 12 * 1_048_576 + 1), 'a.zip (12.1 MB) is too large to download here.');
  });

  it('is left with the person when there is nothing to ask', () => {
    assert.equal(unsavedAnswer('no_host_save', 'a.zip', 1).kind, 'handover');
    assert.equal(unsavedAnswer('host_unavailable', 'a.zip', 1).kind, 'handover');
  });
});
