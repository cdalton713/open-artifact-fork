import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { DeckImportError } from '../src/import/import-model.ts';
import type { ImportSummaryNote } from '../src/import/import-model.ts';
import { importSummary } from '../src/import/import-summary.ts';
import { importFailure } from '../src/import/import-words.ts';

const lead = 'Couldn\u2019t import that file.';

describe('why a file was not imported', () => {
  it('says to try again when nothing is known', () => {
    assert.deepEqual(importFailure(new Error('odd'), true), { title: `${lead} Try again.` });
    assert.deepEqual(importFailure(undefined, true), { title: `${lead} Try again.` });
    assert.deepEqual(importFailure(new ArtifactError('unavailable', 'HTTP 503'), true), { title: `${lead} Try again.` });
  });

  it('gives the reason it knows, for longer when it is a long one', () => {
    assert.deepEqual(importFailure(new ArtifactError('not_writer', 'no'), true), {
      title: `${lead} Saving is blocked. Check that you have permission to edit.`, durationMs: 12_000,
    });
    assert.deepEqual(importFailure(new DOMException('full', 'QuotaExceededError'), true), {
      title: `${lead} No more uploads can be added here right now (storage may be full).`, durationMs: 12_000,
    });
    assert.equal(importFailure(new ArtifactError('unavailable', 'Failed to fetch'), false).title, `${lead} Check your connection and try again.`);
    assert.deepEqual(importFailure(new DeckImportError('reload'), true), {
      title: `${lead} Wait about 30 seconds for your changes to save, then reload the page and try again.`, durationMs: 12_000,
    });
  });

  it('has its own words for a file that can\u2019t be read', () => {
    assert.equal(importFailure(new DeckImportError('damaged'), true).title, 'Couldn\u2019t read that file. It may be damaged. Try another file.');
    assert.equal(importFailure(new DeckImportError('other-file'), false).title, 'That isn\u2019t the file these slides came from. Choose the same file.');
  });
});

describe('the import summary', () => {
  const summary = (notes: ImportSummaryNote[], more: Partial<Parameters<typeof importSummary>[0]> = {}): string[] =>
    importSummary({ notes, layoutsOmitted: false, uploadFailures: 0, soundLost: false, alreadyThere: [], ...more });

  it('puts losses first, then what the deck still holds, fonts, and the comments last', () => {
    assert.deepEqual(summary([
      { key: 'unused', slides: [] },
      { key: 'comments', slides: [2] },
      { key: 'crop', slides: [1] },
      { key: 'style', slides: [3, 1] },
      { key: 'substitution', from: 'Corbel', to: 'Lato', slides: [1, 2] },
      { key: 'comment', slide: 2, author: 'Ana', text: 'Check this' },
      { key: 'comment', slide: 2, author: '', text: 'And this' },
      { key: 'animation', slides: [2, 5, 7] },
    ], { uploadFailures: 1 }), [
      '1 image, video, or font couldn\u2019t be uploaded',
      'Small differences in lines, shadows, reflections, fills, or image color (slides 1 and 3)',
      'Some animations play differently (slides 2, 5, and 7)',
      'The deck\u2019s layouts may hold text or images that no slide shows',
      'Cropped-out parts of images are still in the deck, but not shown (slide 1)',
      'The font \u201cCorbel\u201d is replaced by Lato',
      'Comments weren\u2019t added to the slides (slide 2)',
      'Slide 2, Ana: \u201cCheck this\u201d',
      'Slide 2: \u201cAnd this\u201d',
    ]);
  });

  it('names up to eight slides, in order, and counts more', () => {
    const slides = [9, 10, 1, 2, 3, 4, 5, 6];
    assert.deepEqual(summary([{ key: 'links', slides }]), ['Some links were left out (slides 1, 2, 3, 4, 5, 6, 9, and 10)']);
    assert.deepEqual(summary([{ key: 'links', slides: [...slides, 11] }]), ['Some links were left out (9 slides)']);
    assert.deepEqual(slides, [9, 10, 1, 2, 3, 4, 5, 6]);
  });

  it('names eight fonts and counts the rest', () => {
    const fonts = (count: number): ImportSummaryNote[] =>
      Array.from({ length: count }, (_, i) => ({ key: 'substitution', from: `Font ${i}`, to: 'Inter', slides: [1] }));
    assert.equal(summary(fonts(8)).length, 8);
    assert.equal(summary(fonts(9)).at(-1), '1 font not named here is replaced');
    assert.equal(summary(fonts(12)).at(-1), '4 fonts not named here are replaced');
  });

  it('counts a font whose name is no plain name instead of repeating it', () => {
    const font = (from: string): ImportSummaryNote => ({ key: 'substitution', from, to: 'Inter', slides: [1] });
    assert.deepEqual(summary([font('Face<b>'), font('Source Han_Sans-2'), font('F'.repeat(41)), font('F'.repeat(40))]), [
      'The font \u201cSource Han_Sans-2\u201d is replaced by Inter',
      `The font \u201c${'F'.repeat(40)}\u201d is replaced by Inter`,
      '2 fonts not named here are replaced',
    ]);
  });

  it('says once that audio was left out when a sound could not be stored', () => {
    const others: ImportSummaryNote[] = [{ key: 'trim', slides: [3] }, { key: 'links', slides: [1] }];
    const links = 'Some links were left out (slide 1)';
    const trim = 'Trimmed-off parts of video or audio are still in the deck (slide 3)';
    assert.deepEqual(summary(others, { soundLost: true }), [links, trim, 'Some audio was left out']);
    assert.deepEqual(summary([{ key: 'audio', slides: [2] }, ...others], { soundLost: true }), ['Some audio was left out', links, trim]);
  });

  it('tells which slides were already there, how many files failed, and layouts there was no room for', () => {
    assert.deepEqual(summary([], { alreadyThere: [9, 10], uploadFailures: 3, layoutsOmitted: true }), [
      'Slides that were already in the deck weren\u2019t replaced (slides 9 and 10)',
      '3 images, videos, or fonts couldn\u2019t be uploaded',
      'New slides can\u2019t use the file\u2019s layouts',
    ]);
    assert.equal(summary([{ key: 'layouts', slides: [] }], { layoutsOmitted: true }).length, 1);
  });
});
