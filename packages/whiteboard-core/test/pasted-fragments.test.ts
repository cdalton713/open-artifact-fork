import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pastedCellRows, pastedGrid } from '../src/pasted-grid.ts';
import { looksLikeMarkdown } from '../src/pasted-markdown.ts';
import { starsEscapedWhereLoose } from '../src/markdown-stars.ts';
import { pastedFormattedText } from '../src/pasted-text.ts';

describe('emphasis in copied Markdown', () => {
  it('distinguishes equations and paths from emphasis', () => {
    assert.equal(starsEscapedWhereLoose('5*8*2 **oak**'), '5\\*8\\*2 **oak**');
    assert.equal(starsEscapedWhereLoose('/var/*/*.svg *leaf*'), '/var/\\*/\\*.svg *leaf*');
    assert.equal(starsEscapedWhereLoose('D:\\media\\*.png'), 'D:\\media\\\\\\*.png');
    assert.equal(starsEscapedWhereLoose('`2*3` \\*moon\\*'), '`2*3` \\*moon\\*');
    assert.equal(starsEscapedWhereLoose('x**2 + y**2'), 'x\\*\\*2 + y\\*\\*2');
  });

  it('recognizes strong text next to punctuation from different scripts', () => {
    assert.equal(looksLikeMarkdown('\u663c\u300c**\u7a7a**\u300d'), true);
    assert.equal(looksLikeMarkdown('\u2014**\u201cwind\u201d**\u3002'), true);
    assert.equal(looksLikeMarkdown('e\u0301**east**'), false);
    assert.equal(looksLikeMarkdown('v**2**z'), false);
  });

  it('retains stars and brackets in code and encodes web addresses outside it', () => {
    const label = '[tide](https://example.org/tide(high))';
    const result = pastedGrid('| Day | Forecast |\n|---|---|\n| ' + label + ' | `a*<br>b`<br>next |', '', false);
    assert.deepEqual(result?.rows, [['Day', 'Forecast'], ['tide', 'a*<br>b\nnext']]);
    assert.equal(result?.looks?.['1.0']?.marks?.[0]?.href, 'https://example.org/tide%28high%29');
    assert.equal(pastedFormattedText('**m** `a*b` **n**', ''), '**m** a\\*b **n**');
  });
});

function htmlTable(...rows: string[][]): string {
  return '<table>' + rows.map(row => '<tr>' + row.map(text => '<td>' + text + '</td>').join('') + '</tr>').join('') + '</table>';
}

describe('pasting a table into a selected cell', () => {
  it('retains multiline boundaries when labels appear in order', () => {
    const html = htmlTable(['Last<br>week', 'Total']);
    assert.deepEqual(pastedCellRows('Last\nweek\tTotal', html, false), [['Last\nweek', 'Total']]);
    assert.equal(pastedCellRows('Last\nTotal\tweek', html, false), undefined);
    assert.equal(pastedCellRows('Last\nweek\tExtra Total', html, false), undefined);
    assert.equal(pastedCellRows('Last\nweek\t', htmlTable(['Last<br>week', '']), false), undefined);
    assert.equal(pastedCellRows('Last\nweek\tOne\nTwo', htmlTable(['Last<br>week', 'One'], ['Two']), false), undefined);
    assert.deepEqual(pastedCellRows('North\nSea\nEast', htmlTable(['North<br>Sea'], ['East']), false), [['North\nSea'], ['East']]);
    assert.equal(pastedCellRows('North', htmlTable(['North']), false), undefined);
  });

  it('treats literal quotes as data when the table also shows them', () => {
    assert.deepEqual(pastedCellRows('"sea"\t2', htmlTable(['"sea"', '2']), false), [['"sea"', '2']]);
    assert.deepEqual(pastedCellRows('"sea"\t2', htmlTable(['sea', '2']), false), [['sea', '2']]);
    assert.deepEqual(pastedCellRows('"sea"\t2', htmlTable(['sea', '2']), true), [['"sea"', '2']]);
    assert.deepEqual(pastedCellRows('"sun\nrise"\t3', htmlTable(['sun<br>rise', '3']), false), [['sun\nrise', '3']]);
    assert.deepEqual(pastedCellRows('sun\nrise\t3', htmlTable(['sun<br>rise', '3']), true), [['sun\nrise', '3']]);
  });
});
