import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderTemplate } from '../src/render.ts';
import { parseTemplate } from '../src/template.ts';
import { separateWords } from '../src/word-spacing.ts';

function between(left: string, right: string, gap = '\n') {
  const html = renderToStaticMarkup(renderTemplate(parseTemplate('<div>' + left + gap + right + '</div>'), {}, {
    importComponent: () => null, globalComponent: () => null, head: null, stamp: false, streaming: false,
  }));
  return html.slice('<div>'.length + left.length, -'</div>'.length - right.length);
}

describe('inline text at a line break', () => {
  it('separates Korean words and one-letter links without inserting spaces in unspaced scripts', () => {
    assert.match(between('<strong>Open</strong>', '<i>\ud55c\uae00</i>'), /^\s+$/);
    assert.match(between('<a>\ud55c</a>', '<i>\uae00</i>'), /^\s+$/);
    assert.equal(between('<em>\ud55c</em>', '<em>\uae00</em>'), '');
    assert.equal(between('<em>\ud55c\uae00\u6f22\u5b57</em>', '<b>Open</b>'), '');
    assert.equal(between('<span>Compte\u00b7</span>', '<i>rendu</i>'), '');
    assert.equal(between('<i>\u0e44\u0e17\u0e22</i>', '<strong>\uae00\uc790</strong>'), '');
    assert.equal(between('<i>24</i>', '<strong>items</strong>'), '');
    assert.equal(separateWords('\u6f22' + 'a'.repeat(40), 'ok\u6f22', false), true);
    assert.equal(separateWords('\u6f22' + 'a'.repeat(39), 'ok', false), false);
    assert.equal(separateWords('a\u0301b\u0301\u00b7', 'more', false), false);
    assert.equal(separateWords('Bien!', 'oui', false), true);
  });

  it('does not treat explicit space, positioned children or style rules as words', () => {
    assert.equal(between('<span>\u897f</span>', '<span>\u5317</span>', ' '), ' ');
    assert.ok(between('<span>\u897f</span>', '<span>\u5317</span>', '&nbsp;'));
    assert.equal(between('<span>Once</span>', '<sup>more</sup>'), '');
    assert.equal(between('<span style="display:block">Once</span>', '<b>more</b>'), '');
    assert.equal(between('<style>p { white-space: pre-line }</style><i>Set</i>', '<i>out</i>'), '');
    assert.equal(between('<b>{{name}}</b>', '<b>text</b>'), '');
  });
});
