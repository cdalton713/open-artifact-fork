import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { followColorScheme, readColorMode } from '../src/platform/color-scheme.ts';
import { CHART_PALETTES, DEFAULT_DARK_LOOK, DEFAULT_LIGHT_LOOK } from '../src/page/look.ts';
import { PAGE_BASE_CSS, PAGE_DARK_TOKENS } from '../src/page/tokens.ts';

const root = (attributes: Record<string, string>) => ({ getAttribute: (name: string): string | null => attributes[name] ?? null });

describe('page colour mode', () => {
  it('lets a pinned mode win over the host theme', () => {
    assert.equal(readColorMode(root({ 'data-mode-pin': 'light', 'data-theme': 'dark' })), 'light');
    assert.equal(readColorMode(root({ 'data-mode-pin': 'dark' })), 'dark');
  });

  it('falls back to the theme, and to the system without either', () => {
    assert.equal(readColorMode(root({ 'data-mode-pin': 'auto', 'data-theme': 'dark' })), 'dark');
    assert.equal(readColorMode(root({ 'data-theme': 'sepia' })), null);
    assert.equal(readColorMode(root({})), null);
  });

  it('writes data-mode on the root and watches both attributes', () => {
    const attributes: Record<string, string> = { 'data-theme': 'dark' };
    let watched: string[] = [];
    let apply = (): void => undefined;
    class Observer {
      constructor(callback: () => void) {
        apply = callback;
      }
      observe(_target: unknown, options: { attributeFilter: string[] }): void {
        watched = options.attributeFilter;
      }
      disconnect(): void {}
    }
    const element = {
      ...root(attributes),
      setAttribute: (name: string, value: string) => void (attributes[name] = value),
      removeAttribute: (name: string) => void delete attributes[name],
    };
    followColorScheme({ documentElement: element, defaultView: { MutationObserver: Observer } } as never);
    assert.equal(attributes['data-mode'], 'dark');
    assert.deepEqual(watched, ['data-mode-pin', 'data-theme']);
    attributes['data-mode-pin'] = 'light';
    apply();
    assert.equal(attributes['data-mode'], 'light');
    delete attributes['data-mode-pin'];
    delete attributes['data-theme'];
    apply();
    assert.equal(attributes['data-mode'], undefined);
  });
});

describe('page colours', () => {
  it('keeps the light chart colours of the named looks readable', () => {
    assert.deepEqual(CHART_PALETTES.Clay?.light.slice(2, 5), ['#7f6428', '#788c5d', '#5d8dbd']);
    assert.deepEqual(CHART_PALETTES.Ocean?.light.slice(2, 5), ['#0c99ae', '#00344c', '#578a66']);
    assert.deepEqual(CHART_PALETTES.Meadow?.light.slice(1, 3), ['#489c5a', '#6c7e00']);
  });

  it('uses the stronger secondary text and dark success colours', () => {
    assert.equal(DEFAULT_LIGHT_LOOK.muted, '#646464');
    assert.equal(DEFAULT_DARK_LOOK.muted, '#9f9f9f');
    assert.equal(PAGE_DARK_TOKENS['--color-ok'], '#25b020');
    assert.equal(PAGE_DARK_TOKENS['--dash-text-success'], '#25b020');
  });

  it('fades only a mark left stale, not one that is reloading', () => {
    assert.ok(!PAGE_BASE_CSS.includes('data-dash-source-state="refreshing"'));
    assert.ok(PAGE_BASE_CSS.includes('data-dash-source-state="stale"]){opacity:.8}'));
  });
});

describe('find highlight and panel wording', () => {
  const read = (file: string): string => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

  it('paints the current match apart from the others, underlined', () => {
    const css = read('styles.css');
    const rule = (name: string): string => new RegExp(`::highlight\\(${name}\\) \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    assert.match(rule('open-artifacts-find'), /rgb\(255 213 0\)/);
    assert.match(rule('open-artifacts-find-current'), /rgb\(196 86 0\).*underline.*max\(2px, 0\.08em\)/);
    assert.match(css, /svg text \*::highlight\(open-artifacts-find-current\) \{ background-color: rgb\(255 150 50\)/);
  });

  it('names the white look and the monospace font in full', () => {
    const panel = read('design/StylePanel.tsx');
    assert.ok(panel.includes("uiText('White (light mode)')"));
    assert.ok(panel.includes("uiText('Monospace')"));
    assert.ok(panel.includes("uiText('Light only')"));
  });
});
