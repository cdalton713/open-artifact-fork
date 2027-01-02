import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { slideDimensions } from '@openartifactsai/slides-core';
import { fixPrompt, fixPromptOwner, notShownPrompt, quotedMarkup, resizePrompt, slideErrors, stylesheetPrompt, unreadablePrompt } from '../src/lib/fix-prompt.ts';
import { slideSizeName } from '../src/lib/slide-size-name.ts';

const slides = {
  a: { held: 'Unclosed <div>', diagnostics: [{ level: 'error' as const, line: 4, message: 'Unclosed <div>' }, { level: 'warning' as const, message: 'Wide' }] },
  b: { held: 'The file is too large', diagnostics: [] },
  c: { diagnostics: [] },
};

describe('the request to fix held slides', () => {
  it('takes each slide’s errors, or the reason it is held', () => {
    assert.deepEqual(slideErrors(slides, ['a', 'b', 'c', 'gone']), [
      { slide: 'a', messages: ['line 4: Unclosed <div>'] },
      { slide: 'b', messages: ['The file is too large'] },
    ]);
  });

  it('names the files and fences the errors', () => {
    const text = fixPrompt(slideErrors(slides, ['a']));
    assert.match(text, /^Fix the errors that hold project\/slides\/a\.html read-only\.\n\n/);
    assert.match(text, /line 4: Unclosed <div>/);
    assert.notEqual(text.indexOf('slide errors'), -1);
  });

  it('belongs to the slide and its errors as they were', () => {
    const owner = fixPromptOwner('a', slides.a);
    assert.equal(fixPromptOwner('a', { ...slides.a, diagnostics: [...slides.a.diagnostics] }), owner);
    assert.notEqual(fixPromptOwner('b', slides.a), owner);
    assert.notEqual(fixPromptOwner('a', { ...slides.a, diagnostics: [{ level: 'error', line: 5, message: 'Unclosed <div>' }] }), owner);
    assert.notEqual(fixPromptOwner('a', { ...slides.a, held: 'Other' }), owner);
  });
});

describe('what the requests say', () => {
  it('asks to keep the slide and says where lines count from', () => {
    const text = fixPrompt(slideErrors(slides, ['a']), 'Spring plan');
    assert.match(text, /Correct only what the errors below name\. Keep everything on the slide/);
    assert.match(text, /new slides right after it/);
    assert.match(text, /can be edited there again as soon as a valid version of its file is saved/);
    assert.match(text, /Line numbers count within the file/);
    assert.match(text, /The deck is titled:\n[^]*deck title[^]*Spring plan/);
    assert.doesNotMatch(fixPrompt(slideErrors(slides, ['a']), ' '), /titled/);
  });

  it('asks for simpler nesting when the editor failed on a file', () => {
    const text = unreadablePrompt(['a', 'b']);
    assert.match(text, /^Simplify project\/slides\/a\.html, project\/slides\/b\.html/);
    assert.match(text, /nested less deeply/);
  });

  it('asks to look for the stylesheet before writing one', () => {
    const text = stylesheetPrompt('Spring plan');
    assert.match(text, /project\/deck\.css/);
    assert.match(text, /the file is missing or the page could not read it/);
    assert.match(text, /reloading the page may be all it needs/);
    assert.match(text, /The page has changed none of these files/);
  });

  it('names the new size and the pixels it went from and to', () => {
    const text = resizePrompt(slideSizeName('210:297'), slideDimensions('16:9'), slideDimensions('210:297'));
    const { width, height } = slideDimensions('210:297');
    assert.ok(text.startsWith("Fit the slides to the deck's new size, A4 portrait:"));
    assert.ok(text.includes(`from 1920\u00d71080 px to ${width}\u00d7${height} px`));
    assert.match(text, /changed only `size` in project\/deck\.json/);
    assert.match(text, /do not change `size`/);
  });

  it('calls a paper size by its name and any other by its ratio', () => {
    assert.deepEqual((['297:210', '210:297', '11:8.5', '8.5:11', '4:3', '16:9', '21:9'] as const).map(slideSizeName), ['A4 landscape', 'A4 portrait', 'Letter landscape', 'Letter portrait', '4:3', '16:9', '21:9']);
  });
});

describe('the markup quoted in a request', () => {
  it('leaves out the data of an embedded picture, and keeps what follows it', () => {
    const picture = `<object><img src="data:image/png;base64,${'QUJD'.repeat(50_000)}"><canvas id="chart"></canvas></object>`;
    const text = notShownPrompt('a', 'Spring plan', [picture]);
    assert.ok(!text.includes('base64'));
    assert.ok(text.includes('<img src="data:"><canvas id="chart"></canvas></object>'));
    assert.match(text, /project\/slides\/a\.html/);
    assert.match(text, /`data-not-shown`[^]*empty <img>[^]*empty <script>[^]*`data-unloaded`/);
  });

  it('never ends inside a character', () => {
    const wellFormed = (text: string): boolean => !/\p{Surrogate}/u.test(text);
    const cut = quotedMarkup([`${'a'.repeat(598)}\u{1f600}\u{1f600}`]);
    assert.ok(wellFormed(cut));
    assert.ok(cut.endsWith('a\u2026'));
    const errors = fixPrompt([{ slide: 'a', messages: ['\u{1f600}'.repeat(1900), '\u{1f600}'.repeat(1900)] }]);
    assert.ok(wellFormed(errors));
  });
});
