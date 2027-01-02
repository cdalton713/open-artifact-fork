import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BUILT_IN_THEMES,
  BUILT_IN_THEME_MAP,
  PAGE_BACKGROUNDS,
  WEB_FONTS,
  WEB_FONT_CATEGORIES,
  colorShades,
  isDocFont,
  isWebFont,
  mixHex,
  resolveDocTheme,
  sanitizeDocTheme,
  themeCssVars,
  themePrintCss,
  webFontBySlug,
  webFontCssUrl,
} from '../src/index.ts';

describe('document themes and web fonts', () => {
  it('provides all 10 built-in themes and 7 page background presets', () => {
    assert.equal(BUILT_IN_THEMES.length, 10);
    assert.equal(BUILT_IN_THEME_MAP.size, 10);
    assert.deepEqual(
      BUILT_IN_THEMES.map(t => t.name),
      ['Original', 'Modern', 'Warm', 'Classic', 'Editorial', 'Academic', 'Business', 'Technical', 'Bold', 'Soft'],
    );
    assert.equal(PAGE_BACKGROUNDS.length, 7);
    assert.deepEqual(
      PAGE_BACKGROUNDS.map(p => p.name),
      ['White', 'Ivory', 'Sand', 'Blush', 'Lilac', 'Mist', 'Sage'],
    );
  });

  it('sanitizes theme objects strictly and rejects malformed values', () => {
    assert.equal(sanitizeDocTheme(null), null);
    assert.equal(sanitizeDocTheme('modern'), null);
    const cleaned = sanitizeDocTheme({
      id: 'editorial',
      name: '  Editorial  ',
      colors: { accent: '#2B59C3', background: '#invalid' },
      styles: {
        h1: { font: 'playfair-display', size: 500, weight: 700 },
        body: { font: 'not-a-real-font', line: 0.2, after: 99 },
      },
    });
    assert.ok(cleaned);
    assert.equal(cleaned.id, 'editorial');
    assert.equal(cleaned.name, 'Editorial');
    assert.equal(cleaned.colors?.accent, '#2b59c3');
    assert.equal(cleaned.colors?.background, undefined);
    assert.equal(cleaned.styles?.h1?.font, 'playfair-display');
    assert.equal(cleaned.styles?.body?.font, undefined);
  });

  it('resolves CSS variables and print CSS for light and dark themes', () => {
    const modern = BUILT_IN_THEME_MAP.get('modern')!;
    const resolvedLight = resolveDocTheme({ id: 'modern', colors: { accent: '#1d4ed8', background: '#f6f3ec' } }, false);
    assert.equal(resolvedLight.name, modern.name);
    assert.equal(resolvedLight.colors.accent, '#1d4ed8');
    assert.equal(resolvedLight.colors.background, '#f6f3ec');

    const vars = themeCssVars({ id: 'modern', colors: { accent: '#1d4ed8', background: '#f6f3ec' } }, false, font => `font(${font})`);
    assert.equal(vars['--doc-accent'], '#1d4ed8');
    assert.equal(vars['--doc-page'], '#f6f3ec');
    assert.ok(vars['--doc-theme-h1-font']?.startsWith('font('));

    const print = themePrintCss({ id: 'editorial', colors: { accent: '#8b2635', background: '#faf6ef' } }, font => font);
    assert.match(print, /#8b2635/i);
    assert.match(print, /#faf6ef/i);
    const css = themePrintCss({ styles: { body: { before: 0.5 }, h5: { size: 24, caps: true }, caption: { italic: true } } }, font => font);
    assert.match(css, /section > p .*margin-top: 0.5em/);
    assert.match(css, /section h5 .*font-size: 24px; text-transform: uppercase/);
    assert.match(css, /figcaption.*font-style: italic/);
  });

  it('keeps preset fonts and both palettes when a custom theme is saved and reopened', () => {
    const saved = sanitizeDocTheme({ id: 'mine', preset: 'warm', styles: { h1: { size: 39 } } });
    for (const dark of [true, false]) {
      const before = resolveDocTheme({ id: 'warm' }, dark);
      const after = resolveDocTheme(saved, dark);
      assert.deepEqual(after.colors, before.colors);
      assert.deepEqual(after.styles.h1, { ...before.styles.h1, size: 39 });
    }
  });

  it('computes hex color mixes and light/base/dark shades', () => {
    assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
    const shades = colorShades('#2563eb');
    assert.equal(shades.base, '#2563eb');
    assert.notEqual(shades.light, shades.base);
    assert.notEqual(shades.dark, shades.base);
  });

  it('catalogs Google Web Fonts across all 5 categories and validates slugs', () => {
    assert.deepEqual(WEB_FONT_CATEGORIES, ['serif', 'sans', 'display', 'handwriting', 'mono']);
    for (const cat of WEB_FONT_CATEGORIES) {
      assert.ok(WEB_FONTS.some(f => f.category === cat), `missing web font category ${cat}`);
    }
    assert.equal(isWebFont('inter'), true);
    assert.equal(isWebFont('playfair-display'), true);
    assert.equal(isWebFont('nonexistent-font'), false);
    assert.equal(isDocFont('inter'), true);
    assert.equal(isDocFont('georgia'), true);
    const inter = webFontBySlug('inter');
    assert.ok(inter);
    assert.match(webFontCssUrl('inter')!, /^https:\/\/fonts\.googleapis\.com\/css2\?family=Inter/);
  });
});
