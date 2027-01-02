import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import { fontRulesFor, type AddedFace } from '../src/lib/font-files.ts';
import { matchSystemStyle, systemFromTokens } from '../src/lib/design-systems.ts';
import { fontVariables, typeRules } from '../src/lib/type-variables.ts';

test('keeps sizes and full font shorthands distinct in an installed stylesheet', () => {
  const styles = ['3.5', 'title', 'small', 'body'].map(name => ({ name, fontSize: 16 }));
  const { tokens } = normalizeTokens({ type: { groups: [{ name: 'Base', styles }] } });
  const css = ':root{--text-title:18px;--text-3\\.5:1rem;--text-body:bold 22px Roboto}';
  assert.deepEqual([...fontVariables(tokens, css)], [['small', '--text-small'], ['body', '--text-body']]);
  const result = systemFromTokens({ namespace: 'main', title: 'Main' }, tokens, '', css);
  assert.equal(matchSystemStyle([result], { font: 'var(--text-body)' })?.name, 'body');
  assert.equal(matchSystemStyle([result], { font: 'var(--text-title)' }), undefined);
});

test('nested selectors and quoted braces cannot manufacture size classes or variables', () => {
  const css = '@layer text{:where(html,:root){--text-id:calc(2 * var(--n)) !important; font-family:Test}' +
    '.text-big{font-size:5rem;letter-spacing:1px;font-weight:var(--tw-bold)}.text-note{font-size:10px}}' +
    '.text-note{color:purple}.text-small{font-size:8px;&:hover{color:red}}:host{--text-body:600 1em "A; }"}' +
    'h2{background:url(data:a;)}/*:root{--text-bad:10px}*/';
  const info = typeRules(css);
  assert.deepEqual([...info.sizes], ['text-id']);
  assert.deepEqual([...info.classes], ['.text-big']);
  assert.equal(info.roots.get('font-family'), 'Test');
});

test('the selected local family, style and weight retain the installed face name and a file fallback', () => {
  const base: AddedFace = { family: 'Stone', style: 'normal', weight: '400', src: '/_blob/base', format: 'woff2' };
  const faces = [base, { ...base, weight: '700' }, { ...base, weight: '700', style: 'italic' as const, local: 'Stone-BoldItalic' }];
  const rules = fontRulesFor(faces, (family, style, weight) => family === 'Stone' && style === 'italic' && weight === '700');
  assert.equal(rules.length, 1);
  assert.match(rules[0]!, /font-style:italic;font-weight:700;.*src:local\("Stone-BoldItalic"\),url\("\/_blob\/base"\)/);
});
