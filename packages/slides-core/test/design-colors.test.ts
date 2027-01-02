import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSourceDeck, designColors, readSourceSlide, undeclaredNames, withDesignColors, type TextNode } from '../src/index.ts';

const brand = new Map([['accent', '#ff0000'], ['ink', '#111111']]);
const partner = new Map([['accent', '#00ff00'], ['paper', '#fefefe']]);

test('declares the design colors a sheet uses and does not declare', () => {
  assert.equal(withDesignColors('.a{color:var(--accent)}', [brand, partner]), ':root{--accent:#ff0000}.a{color:var(--accent)}');
  assert.equal(
    withDesignColors('.a{color:var( --paper );background:var(--ink)}', [brand, partner]),
    ':root{--paper:#fefefe;--ink:#111111}.a{color:var( --paper );background:var(--ink)}',
  );
});

test('leaves a sheet alone when nothing is missing', () => {
  for (const css of [
    '',
    '.a{color:red}',
    ':root{--accent:blue}.a{color:var(--accent)}',
    '.a{color:var(--accent)}.b{--accent : blue}',
    '.a{color:var(--accent, blue)}',
    '/* var(--accent) */.a{color:red}',
    '.a::before{content:"var(--accent)"}',
    ".a::before{content:'it\\'s var(--accent)'}",
    '.a{background:url(var(--accent))}',
    '.a{color:var(--unknown)}',
  ]) assert.equal(withDesignColors(css, [brand]), css, css);
});

test('reads past text that only looks like a comment', () => {
  assert.deepEqual(undeclaredNames('.a{background:url(//cdn.example/*.png)}.b{color:var(--accent)}/* */'), ['accent']);
  assert.deepEqual(undeclaredNames('.a::before{content:"/*"}.b{color:var(--accent)}'), ['accent']);
  assert.deepEqual(undeclaredNames('.a{color:var(/* brand */--accent)}'), ['accent']);
  assert.deepEqual(undeclaredNames('.card--accent:hover{color:var(--accent)}'), ['accent']);
});

test("a system's colors are its first theme's, as colors slides accept", () => {
  const table = designColors({
    themes: [{ id: 'light' }, { id: 'dark' }],
    colors: [
      { name: 'accent', resolved: { light: 'rgb(255, 0, 0)', dark: '#00f' } },
      { name: 'glow', resolved: { dark: '#0000ff' } },
      { name: 'broken', resolved: { light: 'red;}body{display:none' } },
    ],
  });
  assert.deepEqual([...table], [['accent', 'rgb(255, 0, 0)'], ['glow', '#0000ff']]);
});

test('a source slide takes the declared color', () => {
  const deck = createSourceDeck(withDesignColors('.big{color:var(--accent)}', [brand]));
  const { slide } = readSourceSlide('<section id="s"><h1 class="big">Title</h1></section>', deck, { id: 's' });
  assert.equal((slide.children[0] as TextNode).style.color, '#ff0000');
});
