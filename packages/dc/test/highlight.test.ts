import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HIGHLIGHT_SPLIT, elementAtPath, highlightFor, highlightStyle, isHighlightColor, isTextEditable, isTextHighlighted, parseTemplate, quoteScriptString } from '../src/index.ts';
import { shiftHeld } from '../src/runtime/ipad.ts';
import { fillStylesheet } from '../src/index.ts';

const first = (template: string) => elementAtPath(parseTemplate(template), [0])!;

describe('highlight colors', () => {
  it('puts a light paint under dark ink and a dark one under light ink', () => {
    assert.ok(Math.abs(HIGHLIGHT_SPLIT - 0.3177254701926049) < 1e-9, String(HIGHLIGHT_SPLIT));
    assert.equal(highlightFor('rgb(0, 0, 0)'), '#ffec99');
    assert.equal(highlightFor('#ffffff'), '#6b5900');
    assert.equal(highlightFor('var(--ink)'), '#ffec99');
  });
  it('keeps see-through ink visible', () => {
    assert.deepEqual(highlightStyle('rgba(0, 0, 0, 0)'), { color: '#141413', 'background-color': '#ffec99', '-webkit-text-fill-color': 'currentcolor' });
  });
  it('knows its own colors however they are written', () => {
    assert.ok(isHighlightColor('rgb(255, 236, 153)'));
    assert.ok(isHighlightColor('#6B5900'));
    assert.ok(!isHighlightColor('rgba(255, 236, 153, 0.5)'));
  });
  it('tells whether all of an element is highlighted', () => {
    assert.ok(isTextHighlighted(first('<p> <span style="background-color:#ffec99">one</span> <mark>two</mark> </p>')));
    assert.ok(!isTextHighlighted(first('<p><span style="background:#ffec99">one</span> two</p>')));
    assert.ok(!isTextHighlighted(first('<p></p>')));
  });
  it('counts highlighted words as the words of an element that has an icon', () => {
    assert.ok(isTextEditable(first('<div><i class="icon"></i><span style="background:#ffec99">new</span></div>')));
    assert.ok(!isTextEditable(first('<div><i class="icon"></i><span style="background:#ffec99"></span></div>')));
  });
});

describe('quoteScriptString control characters', () => {
  it('escapes them and keeps tabs', () => {
    assert.equal(quoteScriptString('a\u000bb\tc\r\n', "'"), "'a\\x0bb\tc\\r\\n'");
    assert.equal(quoteScriptString('a\r\nb', '`'), '`a\\r\nb`');
  });
});

describe('iPad Shift', () => {
  const enter = { key: 'Enter', shiftKey: true };
  it('is ignored for Enter in an empty element or over a selection', () => {
    assert.equal(shiftHeld(enter, true, { empty: true, collapsed: true }), false);
    assert.equal(shiftHeld(enter, true, { empty: false, collapsed: false }), false);
    assert.equal(shiftHeld(enter, true, { empty: false, collapsed: true }), true);
  });
  it('is ignored for Tab, and kept elsewhere', () => {
    assert.equal(shiftHeld({ key: 'Tab', shiftKey: true }, true, { empty: false, collapsed: true }), false);
    assert.equal(shiftHeld(enter, false, { empty: true, collapsed: true }), true);
  });
});

describe('stylesheet placeholders', () => {
  const fill = (css: string, values: Record<string, unknown>) => fillStylesheet(css, (name) => values[name]);
  it('fills a value', () => {
    assert.equal(fill('a{color: {{accent}}}', { accent: '#f00' }), 'a{color: #f00}');
    assert.equal(fill('a{width:{{ n }}px}', { n: 4 }), 'a{width:4px}');
  });
  it('leaves a value that would add rules', () => {
    assert.equal(fill('a{color: {{accent}}}', { accent: 'red;} body{display:none' }), 'a{color: {{accent}}}');
    for (const accent of ['a/*', '*b', 'b/', 'url(x(y)', '(', "'"]) assert.equal(fill('a{color: {{accent}}}', { accent }), 'a{color: {{accent}}}', accent);
  });
  it('refuses each way out of a declaration', () => {
    const untouched = 'a{color: {{v}}}';
    const refused = ['a\\b', 'a{', 'a}', 'x /* y', '*/ b{}', '*x', 'x/', 'url(a"b)', "url(a'b)", 'url( a(b)', 'URL(a[b)', 'url(url(a))', 'a\n}'];
    for (const v of refused) assert.equal(fill(untouched, { v }), untouched, v);
  });
  it('keeps what stays inside its declaration', () => {
    for (const v of ['url(data:image/png;base64,AA)', 'url("a(1).png")', 'url( "a[1]" )', 'a * 2', 'x / y']) assert.equal(fill('a{b: {{v}}}', { v }), `a{b: ${v}}`, v);
    assert.equal(fill('a{b: {{v}}}', { v: 'one\ntwo' }), 'a{b: one two}');
  });
  it('escapes a value inside a string or an unquoted url', () => {
    assert.equal(fill('a::after{content: "{{t}}"}', { t: 'a"b' }), 'a::after{content: "a\\22 b"}');
    assert.equal(fill('a{background: url(/x/{{t}}.png)}', { t: 'a)b' }), 'a{background: url(/x/a\\29 b.png)}');
  });
  it('keeps comments, missing values and other types as written', () => {
    assert.equal(fill('/* {{a}} */b{c:{{d}};e:{{f}}}', { a: 'x', f: true }), '/* {{a}} */b{c:{{d}};e:{{f}}}');
  });
});
