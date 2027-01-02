import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bundledLicenceTexts, licencePage, pageFontNotice, pageFontTerms, presentationFontNotice } from '../src/services/export/font-notices.ts';

describe('the notice that stays with carried fonts', () => {
  it('names each family with its copyright and license, a blank line apart', () => {
    const text = presentationFontNotice([{ family: 'Inter', terms: 'Copyright A\n\nLicense A' }, { family: 'Lora', terms: 'License B' }])!;
    assert.match(text, /ppt\/fonts\//);
    assert.ok(text.endsWith('\n\nInter\n\nCopyright A\n\nLicense A\n\nLora\n\nLicense B'));
    assert.equal(presentationFontNotice([]), undefined);
  });

  it('is a comment in a page that nothing inside can end', () => {
    const comment = pageFontNotice([{ family: 'Odd --> name', terms: 'a --!> b <!-- c' }]);
    assert.ok(comment.startsWith('<!--\n') && comment.endsWith('\n-->'));
    const inside = comment.slice(4, -3);
    for (const sign of ['-->', '--!>', '<!--']) assert.ok(!inside.includes(sign), sign);
    assert.equal(pageFontNotice([]), '');
  });

  it('has the terms of Google Fonts families, and the address of those it does not know', async () => {
    const texts = await bundledLicenceTexts();
    assert.match(texts.family('Inter')!, /^Copyright .*Inter[^]*SIL OPEN FONT LICENSE/);
    assert.match(texts.licence('OFL-1.1')!, /SIL OPEN FONT LICENSE/);
    const [inter, unknown] = await pageFontTerms(['Inter', 'Not A Font', 'Inter']);
    assert.match(inter!.terms, /SIL OPEN FONT LICENSE/);
    assert.deepEqual(unknown, { family: 'Not A Font', terms: 'https://fonts.google.com/specimen/Not+A+Font/license' });
    assert.equal(licencePage('Noto Sans SC'), 'https://fonts.google.com/specimen/Noto+Sans+SC/license');
  });

  it('does not read the terms for a page without fonts', async () => {
    assert.deepEqual(await pageFontTerms([], () => assert.fail('read')), []);
  });
});
