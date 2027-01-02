import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTemplate } from '@openartifactsai/dc';
import { detachMarkup } from '../src/lib/detach.ts';
import { fillStyleHoles } from '../src/lib/style-holes.ts';

describe('values in the holes of a style sheet', () => {
  const fill = (css: string, value: unknown): string => fillStyleHoles(css, { v: value });

  it('writes a bare value and a number', () => {
    assert.equal(fill('a{color:{{v}}}', '#f00'), 'a{color:#f00}');
    assert.equal(fill('a{z-index:{{ v }}}', 4), 'a{z-index:4}');
    assert.equal(fill('a{background:{{v}}}', 'url("a(1).png") no-repeat'), 'a{background:url("a(1).png") no-repeat}');
    assert.equal(fill('a{font-family:{{v}}}', "'Two\nLines', serif"), "a{font-family:'Two Lines', serif}");
  });

  it('escapes a value inside a string', () => {
    assert.equal(fill('a{content:"{{v}}"}', 'a"b'), 'a{content:"a\\"b"}');
    assert.equal(fill("a{content:'({{v}})'}", '{x}\n'), "a{content:'(\\{x\\}\\a )'}");
  });

  it('leaves a hole it cannot write safely', () => {
    for (const value of ['red}</style>', 'red; margin:0', 'a\\b', 'x /* y', 'url(a(b).png)', 'rgb(1,2,3', '"open']) {
      assert.equal(fill('a{color:{{v}}}', value), 'a{color:{{v}}}', value);
    }
    assert.equal(fill('a{color:{{v}}}', ['x']), 'a{color:{{v}}}');
    assert.equal(fill('a{color:{{w}}}', 'x'), 'a{color:{{w}}}');
    assert.equal(fill('a{color:{{v.deep}}}', 'x'), 'a{color:{{v.deep}}}');
    assert.equal(fill('/* {{v}} */ a{color:{{v}}}', 'red'), '/* {{v}} */ a{color:red}');
  });

  it('keeps the whole sheet when a value would close it', () => {
    assert.equal(fill('a{color:{{v}}} b{content:"{{v}}"}', '</style>'), 'a{color:{{v}}} b{content:"{{v}}"}');
  });

  it('fills the sheets a detached component brings', () => {
    const instance = parseTemplate('<dc-import name="Tag"></dc-import>').elements[0]!;
    const source = '<!DOCTYPE html><html><body><x-dc><helmet><link rel="stylesheet" href="a.css"><style>.t{color:{{accent}}}</style></helmet><span class="t">Hi</span></x-dc></body></html>';
    const result = detachMarkup(source, instance, { accent: '#f00' });
    assert.ok(result.ok);
    assert.equal(result.helmet, '<link rel="stylesheet" href="a.css"><style>.t{color:#f00}</style>');
  });
});
